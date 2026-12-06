import type { Context, Telegraf } from "telegraf";
import { bold, code, fmt } from "telegraf/format";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { config } from "../config";
import { execute, get, query } from "../database";
import { adminOrHigher } from "../middleware/index";
import { JunoService } from "../services/junoService";
import {
	RATE_LIMIT_MULTIPLIERS,
	RateLimitService,
	type RateLimitWindow,
} from "../services/rateLimitService";
import { ensureUserExists, getUserById } from "../services/userService";
import type { User } from "../types";
import { noKeyboard, rateLimitResetKeyboard } from "../utils/keyboards";
import { StructuredLogger } from "../utils/logger";
import { AmountPrecision } from "../utils/precision";
import { isAdminOrOwner } from "../utils/roles";
import { normalizeTxHash } from "../utils/txHash";
import { formatUserIdDisplay, resolveUserId } from "../utils/userResolver";

const windows: RateLimitWindow[] = ["15m", "1h", "24h"];
const windowText = (window: RateLimitWindow): string =>
	window === "15m" ? "15-minute" : window === "1h" ? "1-hour" : "24-hour";

function parseWindow(value?: string): RateLimitWindow | null {
	return windows.includes(value as RateLimitWindow)
		? (value as RateLimitWindow)
		: null;
}

function statusText(userId: number): string {
	const status = RateLimitService.getStatus(userId);
	if (!status) return "No message rate limit is configured for this user.";
	return windows
		.map((window) => {
			const remaining = status.limits[window] - status.usage[window];
			const resets = new Date(status.resetsAt[window] * 1000)
				.toISOString()
				.slice(11, 16);
			const rollover =
				status.rollover[window] > 0
					? ` (incl. ${status.rollover[window]} rollover)`
					: "";
			return `${window}: ${remaining} remaining${rollover} \u00b7 resets ${resets} UTC`;
		})
		.join("\n");
}

function userDisplay(userId: number): string {
	const user = get<User>("SELECT username FROM users WHERE id = ?", [userId]);
	return user?.username ? `@${user.username}` : `(${userId})`;
}

/** UTC "HH:MM" at which the next window period starts. */
function windowResetsAt(
	window: RateLimitWindow,
	now = Math.floor(Date.now() / 1000),
): string {
	const seconds = RateLimitService.windowSeconds(window);
	const periodStart = Math.floor(now / seconds) * seconds;
	return new Date((periodStart + seconds) * 1000).toISOString().slice(11, 16);
}

interface RateLimitRow {
	user_id: number;
	username: string | null;
}

function fetchRateLimits(): RateLimitRow[] {
	return query<RateLimitRow>(
		`SELECT rl.user_id, u.username
		 FROM user_rate_limits rl
		 LEFT JOIN users u ON u.id = rl.user_id
		 ORDER BY u.username COLLATE NOCASE`,
	);
}

function buildRateLimitKeyboard(rows: RateLimitRow[]): InlineKeyboardMarkup {
	return {
		inline_keyboard: rows.flatMap((row) => {
			const name = row.username ? `@${row.username}` : String(row.user_id);
			return [
				[
					{
						text: `Reset usage ${name}`,
						callback_data: `rlreset_${row.user_id}`,
					},
					{
						text: `Clear config ${name}`,
						callback_data: `rlclear_${row.user_id}`,
					},
				],
			];
		}),
	};
}

function formatRateLimitList(
	rows: RateLimitRow[],
	now: number,
): ReturnType<typeof fmt> {
	const lines = rows.map((row) => {
		const status = RateLimitService.getStatus(row.user_id, now);
		if (!status) return null;
		const remaining = windows
			.map(
				(window) =>
					`${window}: ${status.limits[window] - status.usage[window]} remaining`,
			)
			.join(" \u00b7 ");
		const name = row.username ? `@${row.username}` : `(${row.user_id})`;
		return `${name}: ${remaining}`;
	});
	const valid = lines.filter((line): line is string => line !== null);
	const resets = windows
		.map((window) => `${window} ${windowResetsAt(window, now)} UTC`)
		.join(" \u00b7 ");
	return fmt`${bold(`Active rate limits (${valid.length} user${valid.length === 1 ? "" : "s"})`)}

${valid.join("\n")}

Resets: ${resets}`;
}

/** Register rate-limit status, administration, and JUNO reset commands. */
export function registerRateLimitCommands(bot: Telegraf<Context>): void {
	bot.command("ratelimits", async (ctx) => {
		await ctx.reply(
			fmt`${bold("Message Rate Limits")}

Each configured user has a character budget for 15 minutes, 1 hour, and 24 hours. The 1-hour limit is 2x the 15-minute base; the 24-hour limit is 4x the hourly limit.

Unused capacity rolls into only the next matching window and never compounds. Emoji count as 2 characters, stickers as 5, and a shared image or file as 25.

If a message would exceed any active window, it is deleted and the user is muted until the limiting window resets. Use ${code("/ratelimit")} to view usage. Paid resets are available with ${code("/ratelimitreset 15m|1h|24h")}.`,
		);
	});

	bot.command("ratelimit", async (ctx) => {
		const requester = ctx.from?.id;
		if (!requester) return;
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		const target = args[0] ? resolveUserId(args[0]) : requester;
		if (!target)
			return ctx.reply("User not found. Use a valid @username or user ID.");
		const user = get<User>("SELECT * FROM users WHERE id = ?", [requester]);
		if (target !== requester && !["admin", "owner"].includes(user?.role || ""))
			return ctx.reply(
				"Only admins and owners can view another user's rate limit.",
			);
		return ctx.reply(
			fmt`${bold(`Rate limit for ${userDisplay(target)}`)}\n\n${statusText(target)}`,
		);
	});

	bot.command("setratelimit", adminOrHigher, async (ctx) => {
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		const target = resolveUserId(args[0] || "");
		const limits = args.slice(1).map((value) => Number(value));
		if (
			!target ||
			limits.length !== 1 ||
			limits.some((value) => !Number.isSafeInteger(value) || value < 1)
		)
			return ctx.reply(
				"Usage: /setratelimit <user> <15m_chars> (1h=2x, 24h=8x)",
			);
		const targetUser = get<User>("SELECT * FROM users WHERE id = ?", [target]);
		if (!targetUser) return ctx.reply("User not found in database.");
		if (["admin", "owner"].includes(targetUser.role))
			return ctx.reply("Admins and owners are immune to rate limits.");
		RateLimitService.setLimits(target, limits[0]);
		StructuredLogger.logSecurityEvent("Rate limit applied", {
			tag: "admin",
			subtag: "setratelimit",
			grantedBy: ctx.from.id,
			actorUsername: ctx.from.username,
			targetUserId: target,
			baseLimit: limits[0],
			operation: "set_rate_limit",
		});
		return ctx.reply(
			`Rate limit applied to ${formatUserIdDisplay(target)}.\n\n` +
				`15-minute limit: ${limits[0]} characters\n` +
				`1-hour limit: ${limits[0] * RATE_LIMIT_MULTIPLIERS["1h"]} characters\n` +
				`24-hour limit: ${limits[0] * RATE_LIMIT_MULTIPLIERS["24h"]} characters`,
		);
	});

	bot.command("clearratelimit", adminOrHigher, async (ctx) => {
		const target = resolveUserId(ctx.message?.text.split(/\s+/)[1] || "");
		if (!target) return ctx.reply("Usage: /clearratelimit <user>");
		if (config.groupChatId) {
			await RateLimitService.forceReleaseMute(
				bot,
				config.groupChatId,
				target,
			).catch(() => false);
		}
		RateLimitService.clearLimits(target);
		StructuredLogger.logSecurityEvent("Rate limit config cleared", {
			tag: "admin",
			subtag: "clearratelimit",
			grantedBy: ctx.from.id,
			actorUsername: ctx.from.username,
			targetUserId: target,
			operation: "clear_rate_limit",
		});
		return ctx.reply(`Rate limit cleared for ${formatUserIdDisplay(target)}.`);
	});

	bot.command("resetratelimit", adminOrHigher, async (ctx) => {
		const target = resolveUserId(ctx.message?.text.split(/\s+/)[1] || "");
		if (!target) return ctx.reply("Usage: /resetratelimit <user>");
		if (!RateLimitService.getStatus(target))
			return ctx.reply("That user has no configured rate limit.");
		if (config.groupChatId) {
			await RateLimitService.forceReleaseMute(
				bot,
				config.groupChatId,
				target,
			).catch(() => false);
		}
		RateLimitService.clearUsage(target);
		StructuredLogger.logSecurityEvent("Rate limit usage and mute reset", {
			tag: "admin",
			subtag: "resetratelimit",
			grantedBy: ctx.from.id,
			actorUsername: ctx.from.username,
			targetUserId: target,
			operation: "reset_rate_limit",
		});
		return ctx.reply(
			`Accumulated rate-limit usage and mute cleared for ${formatUserIdDisplay(target)}.`,
		);
	});

	bot.command("listratelimits", adminOrHigher, async (ctx) => {
		const rows = fetchRateLimits();
		if (rows.length === 0)
			return ctx.reply("No users currently have a rate limit configured.");
		const now = Math.floor(Date.now() / 1000);
		await ctx.reply(formatRateLimitList(rows, now), {
			reply_markup: buildRateLimitKeyboard(rows),
		});
	});

	bot.action(/^rlreset_(\d+)$/, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId || !isAdminOrOwner(adminId))
			return ctx.answerCbQuery("Admin permissions required.");
		const target = Number(ctx.match[1]);
		if (!RateLimitService.getStatus(target))
			return ctx.answerCbQuery("That user has no configured rate limit.");
		if (config.groupChatId) {
			await RateLimitService.forceReleaseMute(
				bot,
				config.groupChatId,
				target,
			).catch(() => false);
		}
		RateLimitService.clearUsage(target);
		StructuredLogger.logSecurityEvent("Rate limit usage and mute reset", {
			tag: "admin",
			subtag: "resetratelimit",
			grantedBy: adminId,
			actorUsername: ctx.from?.username,
			targetUserId: target,
			operation: "reset_rate_limit",
			source: "button",
		});
		const rows = fetchRateLimits();
		const now = Math.floor(Date.now() / 1000);
		const text =
			rows.length > 0
				? fmt`Usage and mute reset for ${formatUserIdDisplay(target)}.

${formatRateLimitList(rows, now)}`
				: `Usage and mute reset for ${formatUserIdDisplay(target)}. No rate limits remain.`;
		await ctx
			.editMessageText(text, {
				reply_markup:
					rows.length > 0 ? buildRateLimitKeyboard(rows) : undefined,
			})
			.catch(() => ctx.reply(text));
		return ctx.answerCbQuery("Rate-limit usage reset.");
	});

	bot.action(/^rlclear_(\d+)$/, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId || !isAdminOrOwner(adminId))
			return ctx.answerCbQuery("Admin permissions required.");
		const target = Number(ctx.match[1]);
		if (config.groupChatId) {
			await RateLimitService.forceReleaseMute(
				bot,
				config.groupChatId,
				target,
			).catch(() => false);
		}
		RateLimitService.clearLimits(target);
		StructuredLogger.logSecurityEvent("Rate limit config cleared", {
			tag: "admin",
			subtag: "clearratelimit",
			grantedBy: adminId,
			actorUsername: ctx.from?.username,
			targetUserId: target,
			operation: "clear_rate_limit",
			source: "button",
		});
		const rows = fetchRateLimits();
		const now = Math.floor(Date.now() / 1000);
		const text =
			rows.length > 0
				? fmt`Rate limit cleared for ${formatUserIdDisplay(target)}.

${formatRateLimitList(rows, now)}`
				: `Rate limit cleared for ${formatUserIdDisplay(target)}. No rate limits remain.`;
		await ctx
			.editMessageText(text, {
				reply_markup:
					rows.length > 0 ? buildRateLimitKeyboard(rows) : undefined,
			})
			.catch(() => ctx.reply(text));
		return ctx.answerCbQuery("Rate limit cleared.");
	});

	bot.command("ratelimitreset", async (ctx) => {
		const payer = ctx.from?.id;
		if (!payer) return;
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		if (args.length === 0 && ctx.chat?.type === "private") {
			return ctx.reply("Select the usage window to reset:", {
				reply_markup: rateLimitResetKeyboard,
			});
		}
		let target = payer;
		let window = parseWindow(args[0]);
		if (!window) {
			target = resolveUserId(args[0] || "") || 0;
			window = parseWindow(args[1]);
		}
		if (!target || !window)
			return ctx.reply("Usage: /ratelimitreset [user] <15m|1h|24h>");
		if (!RateLimitService.getStatus(target))
			return ctx.reply("That user has no configured rate limit.");
		const fee = config.rateLimitResetFees[window];
		ensureUserExists(payer, ctx.from.username || `user_${payer}`);
		ensureUserExists(target, getUserById(target)?.username || `user_${target}`);
		const message = await ctx.reply(
			fmt`${bold(`Reset ${windowText(window)} rate-limit usage`)}\n\nSend exactly ${fee.toFixed(6)} JUNO to:\n${code(JunoService.getPaymentAddress())}\n\nThen reply to this message with the transaction hash, or send the hash in a DM.`,
		);
		execute(
			`INSERT INTO rate_limit_reset_payments (payer_user_id, target_user_id, window, amount_micro, instruction_chat_id, instruction_message_id) VALUES (?, ?, ?, ?, ?, ?)`,
			[
				payer,
				target,
				window,
				RateLimitService.feeMicro(window),
				ctx.chat?.id || null,
				message.message_id,
			],
		);
	});

	bot.action(/^ratelimit_reset_(15m|1h|24h)$/, async (ctx) => {
		const payer = ctx.from?.id;
		const window = parseWindow(ctx.match[1]);
		if (!payer || !window) return;
		await ctx.answerCbQuery();
		if (!RateLimitService.getStatus(payer)) {
			await ctx.editMessageText("You have no configured rate limit.", {
				reply_markup: noKeyboard,
			});
			return;
		}
		const fee = config.rateLimitResetFees[window];
		ensureUserExists(payer, ctx.from.username || `user_${payer}`);
		const instructionMessageId = ctx.callbackQuery?.message?.message_id ?? null;
		await ctx.editMessageText(
			fmt`${bold(`Reset ${windowText(window)} rate-limit usage`)}\n\nSend exactly ${fee.toFixed(6)} JUNO to:\n${code(JunoService.getPaymentAddress())}\n\nThen reply to this message with the transaction hash, or send the hash in a DM.`,
			{ reply_markup: noKeyboard },
		);
		execute(
			"INSERT INTO rate_limit_reset_payments (payer_user_id, target_user_id, window, amount_micro, instruction_chat_id, instruction_message_id) VALUES (?, ?, ?, ?, ?, ?)",
			[
				payer,
				payer,
				window,
				RateLimitService.feeMicro(window),
				ctx.chat?.id || null,
				instructionMessageId,
			],
		);
	});

	bot.command("verifyratelimitreset", async (ctx) => {
		const payer = ctx.from?.id;
		if (!payer) return;
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		const pending = query<{
			id: number;
			target_user_id: number;
			window: RateLimitWindow;
			amount_micro: number;
		}>(
			"SELECT id, target_user_id, window, amount_micro FROM rate_limit_reset_payments WHERE payer_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
			[payer],
		)[0];
		const txHash = normalizeTxHash(args[0]);
		if (!pending || !txHash)
			return ctx.reply(
				"Usage: /verifyratelimitreset <txhash> after /ratelimitreset.",
			);
		if (RateLimitService.isPaymentHashUsed(txHash))
			return ctx.reply(
				"This transaction hash has already been used for a payment.",
			);
		const verified = await JunoService.verifyPayment(
			txHash,
			AmountPrecision.fromDbMicro(pending.amount_micro),
		);
		if (!verified)
			return ctx.reply(
				"Payment could not be verified. Check the transaction hash and exact amount.",
			);
		try {
			execute(
				"UPDATE rate_limit_reset_payments SET status = 'verified', payment_tx = ?, verified_at = ? WHERE id = ? AND status = 'pending'",
				[txHash, Math.floor(Date.now() / 1000), pending.id],
			);
			RateLimitService.resetWindow(pending.target_user_id, pending.window);
			if (config.groupChatId)
				await RateLimitService.releaseMuteIfAllowed(
					bot,
					config.groupChatId,
					pending.target_user_id,
				).catch(() => false);
			return ctx.reply(
				`Payment verified. The ${pending.window} rate-limit usage was cleared for ${formatUserIdDisplay(pending.target_user_id)}.`,
			);
		} catch {
			return ctx.reply(
				"This transaction hash has already been used or the reset could not be recorded.",
			);
		}
	});

	bot.on("text", async (ctx, next) => {
		const payer = ctx.from?.id;
		const text =
			ctx.message && "text" in ctx.message ? ctx.message.text.trim() : "";
		const reply =
			ctx.message && "reply_to_message" in ctx.message
				? ctx.message.reply_to_message
				: undefined;
		if (!payer || !text || text.startsWith("/")) return next();
		const isInstructionReply = Boolean(
			reply &&
				query<{ id: number }>(
					"SELECT id FROM rate_limit_reset_payments WHERE payer_user_id = ? AND status = 'pending' AND instruction_message_id = ?",
					[payer, reply.message_id],
				)[0],
		);
		const isPendingDm =
			ctx.chat?.type === "private" &&
			Boolean(
				query<{ id: number }>(
					"SELECT id FROM rate_limit_reset_payments WHERE payer_user_id = ? AND status = 'pending' LIMIT 1",
					[payer],
				)[0],
			);
		if (!isInstructionReply && !isPendingDm) return next();
		const pending = query<{
			id: number;
			target_user_id: number;
			window: RateLimitWindow;
			amount_micro: number;
		}>(
			"SELECT id, target_user_id, window, amount_micro FROM rate_limit_reset_payments WHERE payer_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
			[payer],
		)[0];
		if (!pending) return next();
		const txHash = normalizeTxHash(text);
		if (RateLimitService.isPaymentHashUsed(txHash)) {
			await ctx.reply(
				"This transaction hash has already been used for a payment.",
			);
			return;
		}
		const verified = await JunoService.verifyPayment(
			txHash,
			AmountPrecision.fromDbMicro(pending.amount_micro),
		);
		if (!verified)
			return ctx
				.reply(
					"Payment could not be verified. Please send the transaction hash for the exact amount.",
				)
				.then(() => undefined);
		try {
			execute(
				"UPDATE rate_limit_reset_payments SET status = 'verified', payment_tx = ?, verified_at = ? WHERE id = ? AND status = 'pending'",
				[txHash, Math.floor(Date.now() / 1000), pending.id],
			);
			RateLimitService.resetWindow(pending.target_user_id, pending.window);
			if (config.groupChatId)
				await RateLimitService.releaseMuteIfAllowed(
					bot,
					config.groupChatId,
					pending.target_user_id,
				).catch(() => false);
			await ctx.reply(
				`Payment verified. The ${pending.window} rate-limit usage was cleared for ${formatUserIdDisplay(pending.target_user_id)}.`,
			);
		} catch {
			await ctx.reply(
				"This transaction hash has already been used or the reset could not be recorded.",
			);
		}
	});
}

/**
 * Moderation command handlers for the CAC Admin Bot.
 * Provides admin commands for jailing/unjailing users, issuing warnings,
 * clearing violations, and viewing bot statistics.
 *
 * @module commands/moderation
 */

import type { Context, Telegraf } from "telegraf";
import { bold, code, fmt } from "telegraf/format";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { config } from "../config";
import { execute, get } from "../database";
import { adminOrHigher, ownerOnly } from "../middleware/index";
import {
	type ActiveMuteSummary,
	hasStoredBinding,
	listActiveMutes,
	releaseMember,
} from "../services/chatMuteService";
import { DEFAULT_JAIL_BAIL_AMOUNT, JailService } from "../services/jailService";
import { RateLimitService } from "../services/rateLimitService";
import { cancelOpenCooldown } from "../services/rejoinCooldownService";
import { autoDeleteInGroup } from "../utils/autoDelete";
import { jailDurationKeyboard } from "../utils/keyboards";
import { logger, StructuredLogger } from "../utils/logger";
import { AmountPrecision } from "../utils/precision";
import { isAdminOrOwner, isImmuneToModeration } from "../utils/roles";
import {
	formatUserIdDisplay,
	getRemainingArgs,
	resolveTargetUser,
} from "../utils/userResolver";

function muteKindsLabel(mute: ActiveMuteSummary): string {
	if (mute.kinds) return mute.kinds;
	return "jail (legacy)";
}

function buildMuteKeyboard(mutes: ActiveMuteSummary[]): InlineKeyboardMarkup {
	return {
		inline_keyboard: mutes.map((mute) => [
			{
				text: `Unmute ${mute.username ? `@${mute.username}` : mute.userId}`,
				callback_data: `unmute_${mute.userId}`,
			},
		]),
	};
}

function formatMuteList(mutes: ActiveMuteSummary[]): string {
	const now = Math.floor(Date.now() / 1000);
	return mutes
		.map((mute) => {
			const minutes = Math.max(1, Math.ceil((mute.muteUntil - now) / 60));
			const name = mute.username ? `@${mute.username}` : `user ${mute.userId}`;
			return `• ${name} (${mute.userId})\n  ${muteKindsLabel(mute)} · ${minutes} min remaining`;
		})
		.join("\n\n");
}

/**
 * Clear every mute kind for a user and restore their chat permissions.
 * Only touches Telegram when the bot owns mute state, so a manual restriction
 * applied by a human moderator is never widened. Database state is cleared even
 * when the Telegram restore fails.
 */
export async function releaseUserMutes(
	ctx: Context,
	userId: number,
	adminId: number,
): Promise<{
	chatId: number | null;
	restored: boolean;
	hadBotMute: boolean;
}> {
	const now = Math.floor(Date.now() / 1000);
	const chatId =
		ctx.chat?.type === "private" ? config.groupChatId : ctx.chat?.id;
	const hadBotMute =
		hasStoredBinding(userId) ||
		Boolean(
			get<{ id: number }>(
				"SELECT id FROM users WHERE id = ? AND muted_until > ?",
				[userId, now],
			),
		) ||
		Boolean(
			get<{ id: number }>(
				"SELECT id FROM jailings WHERE user_id = ? AND paid = 0 AND muted_until > ?",
				[userId, now],
			),
		);

	if (!hadBotMute) {
		return { chatId: chatId || null, restored: false, hadBotMute };
	}

	let restored = false;
	if (chatId) {
		try {
			await releaseMember({ telegram: ctx.telegram, chatId, userId });
			restored = true;
		} catch (error) {
			logger.error("Failed to restore user permissions while unmuting", {
				userId,
				chatId,
				error,
			});
		}
	}

	// Clear database state even if Telegram rejected the restore, so the filter
	// stops enforcing a mute the admin has explicitly lifted.
	execute("DELETE FROM user_rate_limit_mutes WHERE user_id = ?", [userId]);
	RateLimitService.clearUsage(userId);
	execute("UPDATE users SET muted_until = NULL, updated_at = ? WHERE id = ?", [
		now,
		userId,
	]);
	execute(
		"UPDATE jailings SET paid = 1, paid_at = ? WHERE user_id = ? AND paid = 0",
		[now, userId],
	);
	// Clears the frozen cooldown remainder and its cooldown jailing too.
	cancelOpenCooldown(userId, now);

	JailService.logJailEvent(
		userId,
		"unjailed",
		adminId,
		undefined,
		0,
		undefined,
		undefined,
		{ source: "unmute" },
	);

	return { chatId: chatId || null, restored, hadBotMute };
}

/**
 * Registers all moderation commands with the bot.
 *
 * Commands registered:
 * - /jail (alias: /silence) - Restrict a user (admin only)
 * - /unjail (alias: /unsilence) - Release a user from jail (admin only)
 * - /warn - Issue a warning to a user (admin only)
 * - /clearviolations - Clear all violations for a user (owner only)
 * - /stats - View comprehensive bot statistics (owner only)
 *
 * @param bot - Telegraf bot instance
 *
 * @example
 * ```typescript
 * import { Telegraf } from 'telegraf';
 * import { registerModerationCommands } from './commands/moderation';
 *
 * const bot = new Telegraf(process.env.BOT_TOKEN);
 * registerModerationCommands(bot);
 * ```
 */
export function registerModerationCommands(bot: Telegraf<Context>): void {
	/**
	 * Command: /jail (alias: /silence)
	 * Jail a user by restricting their permissions in the group.
	 *
	 * Permission: Admin or owner
	 * Syntax (reply): /jail <minutes>
	 * Syntax (direct): /jail <@username|userId> <minutes>
	 *
	 * @example
	 * User: /jail @alice 30
	 * Bot: User @alice has been jailed for 30 minutes.
	 *      Bail amount: 69.420 JUNO
	 *
	 * @example
	 * User: (reply to message) /jail 60
	 * Bot: User 123456 has been jailed for 60 minutes.
	 *      Bail amount: 69.420 JUNO
	 */
	const jailHandler = async (ctx: Context) => {
		const adminId = ctx.from?.id;
		if (!adminId) return;

		const args =
			ctx.message && "text" in ctx.message
				? ctx.message.text.split(" ").slice(1)
				: [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			if (args.length === 0) {
				await ctx.reply(
					fmt`${bold("Jail User")}

Select a duration, then reply with the user to jail.`,
					{ reply_markup: jailDurationKeyboard },
				);
				return;
			}
			await ctx.reply(
				fmt`⚠️ ${bold("Usage:")}
• Reply to a user: ${code('/jail <minutes> ["reason"]')}
• Direct: ${code('/jail <@username|userId> <minutes> ["reason"]')}
• Alias: ${code("/silence")}`,
			);
			return;
		}

		// Get remaining args after user identifier (the minutes)
		const remainingArgs = getRemainingArgs(args, target);

		if (remainingArgs.length < 1) {
			await ctx.reply("⚠️ Please specify duration in minutes.");
			return;
		}

		const minutesStr = remainingArgs[0];
		const minutes = parseInt(minutesStr, 10);
		const userId = target.userId;

		// Extract quoted reason after the duration (e.g. /jail @alice 30 "spamming")
		const reasonMatch = remainingArgs
			.slice(1)
			.join(" ")
			.match(/"([^"]*)"/);
		const reason = reasonMatch ? reasonMatch[1].trim() : undefined;

		// Check if target user is immune to moderation
		if (isImmuneToModeration(userId)) {
			const userDisplay = formatUserIdDisplay(userId);
			await ctx.reply(
				fmt`⛔ Cannot jail ${userDisplay} - admins and owners are immune to moderation actions.`,
			);
			return;
		}

		if (Number.isNaN(minutes) || minutes < 1) {
			await ctx.reply("⚠️ Invalid duration. Minutes must be a positive number.");
			return;
		}

		// Check if bot has admin permissions in this chat
		if (ctx.chat?.type === "group" || ctx.chat?.type === "supergroup") {
			try {
				const botInfo = await ctx.telegram.getMe();
				const botMember = await ctx.telegram.getChatMember(
					ctx.chat.id,
					botInfo.id,
				);
				const canDelete =
					botMember.status === "administrator" &&
					"can_delete_messages" in botMember &&
					botMember.can_delete_messages;

				if (!canDelete) {
					await ctx.reply(
						fmt`⚠️ Warning: Bot is not an administrator or lacks "Delete Messages" permission.
User will be marked as jailed, but messages cannot be deleted automatically.
Please make the bot an admin with delete permissions.`,
					);
				}
			} catch (error) {
				logger.error("Failed to check bot permissions", {
					chatId: ctx.chat.id,
					error,
				});
			}
		}

		const { mutedUntil, bailAmount } = JailService.jailUser({
			userId,
			durationMinutes: minutes,
			adminId,
			bailAmount: DEFAULT_JAIL_BAIL_AMOUNT,
			metadata: reason ? { reason } : undefined,
		});

		// Actually restrict the user in Telegram (if in a group)
		if (ctx.chat?.type === "group" || ctx.chat?.type === "supergroup") {
			try {
				await JailService.applyTelegramMute(userId, ctx.chat.id, mutedUntil);
				StructuredLogger.logSecurityEvent("User restricted in Telegram", {
					userId: adminId,
					username: ctx.from?.username,
					operation: "jail",
					targetUserId: userId,
					duration: minutes,
					amount: bailAmount.toString(),
				});
			} catch (error) {
				logger.error("Failed to restrict user in Telegram", {
					userId,
					chatId: ctx.chat.id,
					error,
				});
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";
				await ctx.reply(
					fmt`⚠️ Database updated but failed to restrict user in Telegram.
Error: ${errorMsg}
The bot may lack admin permissions or the user may have left.`,
				);
			}
		}

		const userDisplay = formatUserIdDisplay(userId);
		await ctx.reply(
			fmt`🔒 User ${userDisplay} has been jailed for ${minutes} minutes.
		Bail amount: ${bailAmount.toFixed(3)} JUNO
${reason ? `Reason: ${reason}` : ""}`,
		);
		logger.info("User jailed", {
			adminId,
			userId,
			minutes,
			bailAmount,
			reason,
		});
	};

	bot.command("jail", adminOrHigher, jailHandler);
	bot.command("silence", adminOrHigher, jailHandler); // Alias for jail

	/**
	 * Command: /unjail (alias: /unsilence)
	 * Release a user from jail and restore their permissions.
	 *
	 * Permission: Admin or owner
	 * Syntax: /unjail <@username|userId>
	 *
	 * @example
	 * User: /unjail @alice
	 * Bot: User @alice has been released from jail.
	 *
	 * @example
	 * User: /unjail 123456
	 * Bot: User 123456 has been released from jail.
	 */
	const unjailHandler = async (ctx: Context) => {
		const adminId = ctx.from?.id;
		if (!adminId) return;

		const args =
			ctx.message && "text" in ctx.message
				? ctx.message.text.split(" ").slice(1)
				: [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			const msg = await ctx.reply(
				"Usage: /unjail <@username|userId> or reply to a user's message with /unjail",
			);
			autoDeleteInGroup(ctx, msg.message_id);
			return;
		}

		const userId = target.userId;

		// Update database
		execute(
			"UPDATE users SET muted_until = NULL, updated_at = ? WHERE id = ?",
			[Math.floor(Date.now() / 1000), userId],
		);

		// Log the unjail event
		JailService.logJailEvent(userId, "unjailed", adminId);

		// Restore user permissions in Telegram (if in a group)
		if (ctx.chat?.type === "group" || ctx.chat?.type === "supergroup") {
			try {
				await releaseMember({
					telegram: ctx.telegram,
					chatId: ctx.chat.id,
					userId,
				});
				StructuredLogger.logSecurityEvent(
					"User permissions restored in Telegram",
					{
						userId: adminId,
						username: ctx.from?.username,
						operation: "unjail",
						targetUserId: userId,
					},
				);
			} catch (error) {
				logger.error("Failed to restore user permissions in Telegram", {
					userId,
					chatId: ctx.chat.id,
					error,
				});
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";
				const msg = await ctx.reply(
					fmt`⚠️ Database updated but failed to restore user permissions in Telegram.
Error: ${errorMsg}
The bot may lack admin permissions or the user may have left.`,
				);
				autoDeleteInGroup(ctx, msg.message_id);
			}
		}

		const userDisplay = formatUserIdDisplay(userId);
		const msg = await ctx.reply(
			fmt`🔓 User ${userDisplay} has been released from jail.`,
		);
		autoDeleteInGroup(ctx, msg.message_id);
		logger.info("User unjailed", { adminId, userId });
	};

	bot.command("unjail", adminOrHigher, unjailHandler);
	bot.command("unsilence", adminOrHigher, unjailHandler); // Alias for unjail

	/**
	 * Command: /viewmutes (alias: /mutes)
	 * List every active mute or jail with a one-click Unmute button.
	 *
	 * Permission: Admin or owner
	 */
	const viewMutesHandler = async (ctx: Context) => {
		try {
			const mutes = listActiveMutes();
			if (mutes.length === 0) {
				return ctx.reply("No users are currently muted or jailed.");
			}
			const shown = mutes.slice(0, 25);
			const overflow =
				mutes.length > shown.length
					? `\n\n…and ${mutes.length - shown.length} more. Use /unmute <user> for the rest.`
					: "";
			await ctx.reply(
				`Active mutes and jails (${mutes.length}):\n\n${formatMuteList(shown)}${overflow}`,
				{
					reply_markup: buildMuteKeyboard(shown),
				},
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				userId: ctx.from?.id,
				operation: "view_mutes",
			});
			await ctx.reply("An error occurred while fetching active mutes.");
		}
	};

	bot.command("viewmutes", adminOrHigher, viewMutesHandler);
	bot.command("mutes", adminOrHigher, viewMutesHandler);

	/**
	 * Command: /unmute
	 * Clear every mute kind (rate limit, flood, jail, cooldown, restriction,
	 * reaction spam, duel) and restore the member's chat permissions.
	 *
	 * Permission: Admin or owner
	 */
	bot.command("unmute", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId) return;
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		const target = resolveTargetUser(ctx, args);
		if (!target) {
			return ctx.reply(
				"Usage: /unmute <@username|userId> or reply to a user's message",
			);
		}

		const result = await releaseUserMutes(ctx, target.userId, adminId);
		if (!result.hadBotMute) {
			return ctx.reply(
				`No bot-managed mute or jail found for ${formatUserIdDisplay(target.userId)}.`,
			);
		}
		StructuredLogger.logSecurityEvent("User unmuted", {
			adminId,
			userId: target.userId,
			operation: "unmute",
			telegramRestored: result.restored,
		});
		const note = !result.chatId
			? "\n\nNo group chat is configured; Telegram permissions were not touched."
			: result.restored
				? ""
				: "\n\nDatabase cleared, but Telegram permissions could not be restored (the user may have left or the bot lacks rights).";
		await ctx.reply(
			`All mutes and jail state cleared for ${formatUserIdDisplay(target.userId)}.${note}`,
		);
	});

	bot.action(/^unmute_(\d+)$/, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId || !isAdminOrOwner(adminId)) {
			return ctx.answerCbQuery("Admin permissions required.");
		}
		const targetId = Number(ctx.match[1]);
		const result = await releaseUserMutes(ctx, targetId, adminId);
		StructuredLogger.logSecurityEvent("User unmuted", {
			adminId,
			userId: targetId,
			operation: "unmute",
			source: "button",
			telegramRestored: result.restored,
		});

		const mutes = listActiveMutes();
		const restoreNote = !result.hadBotMute
			? "\n\nNo bot-managed mute was found."
			: !result.chatId
				? "\n\nNo group chat is configured; Telegram permissions were not touched."
				: result.restored
					? ""
					: "\n\nDatabase cleared, but Telegram permissions could not be restored.";
		const text =
			mutes.length > 0
				? `User ${formatUserIdDisplay(targetId)} unmuted.${restoreNote}\n\nActive mutes and jails (${mutes.length}):\n\n${formatMuteList(mutes)}`
				: `User ${formatUserIdDisplay(targetId)} unmuted.${restoreNote} No active mutes remain.`;
		await ctx
			.editMessageText(text, {
				reply_markup: mutes.length > 0 ? buildMuteKeyboard(mutes) : undefined,
			})
			.catch(() => ctx.reply(text));
		await ctx.answerCbQuery("Unmuted.");
	});

	/**
	 * Command: /warn
	 * Issue a formal warning to a user.
	 *
	 * Permission: Admin or owner (enforced by adminOrHigher middleware)
	 *
	 * Syntax:
	 * - Direct: /warn <@username|userId> <reason>
	 * - Reply: Reply to user's message with /warn <reason>
	 *
	 * Note: When using reply-based invocation, the reason must not start with
	 * a number that could be mistaken for a user ID.
	 *
	 * @example
	 * User: /warn @alice Spamming in chat
	 * Bot: User 123456 has been warned.
	 *      Reason: Spamming in chat
	 *
	 * @example
	 * User: (replying to alice) /warn Repeated rule violations
	 * Bot: User 123456 has been warned.
	 *      Reason: Repeated rule violations
	 */
	bot.command("warn", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId) return;

		const args = ctx.message?.text.split(" ").slice(1) || [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			const msg = await ctx.reply(
				"Usage: /warn <@username|userId> <reason> or reply to a user's message with /warn <reason>",
			);
			autoDeleteInGroup(ctx, msg.message_id);
			return;
		}

		const remainingArgs = getRemainingArgs(args, target);
		const reason = remainingArgs.join(" ");

		if (!reason) {
			const msg = await ctx.reply("Please provide a reason for the warning.");
			autoDeleteInGroup(ctx, msg.message_id);
			return;
		}

		const userId = target.userId;

		// Check if target user is immune to moderation
		if (isImmuneToModeration(userId)) {
			const msg = await ctx.reply(
				fmt`⛔ Cannot warn user ${userId} - admins and owners are immune to moderation actions.`,
			);
			autoDeleteInGroup(ctx, msg.message_id);
			return;
		}

		// Create warning violation
		execute(
			"INSERT INTO violations (user_id, restriction, message, bail_amount) VALUES (?, ?, ?, ?)",
			[userId, "warning", reason, 0],
		);

		execute(
			"UPDATE users SET warning_count = warning_count + 1, updated_at = ? WHERE id = ?",
			[Math.floor(Date.now() / 1000), userId],
		);

		const msg = await ctx.reply(
			fmt`⚠️ User ${userId} has been warned.
Reason: ${reason}`,
		);
		autoDeleteInGroup(ctx, msg.message_id);

		// Try to notify the user
		try {
			await bot.telegram.sendMessage(
				userId,
				fmt`⚠️ You have received a warning from an admin.
Reason: ${reason}
Please follow the group rules.`,
			);
		} catch (error) {
			logger.debug("Could not send warning to user", { userId, error });
		}

		logger.info("User warned", { adminId, userId, reason });
	});

	/**
	 * Command: /clearviolations
	 * Clear all violations and reset warning count for a user.
	 *
	 * Permission: Owner only (enforced by ownerOnly middleware)
	 * Syntax: /clearviolations <@username|userId>
	 *
	 * @example
	 * User: /clearviolations 123456
	 * Bot: All violations cleared for user 123456.
	 */
	bot.command("clearviolations", ownerOnly, async (ctx) => {
		const ownerId = ctx.from?.id;
		if (!ownerId) return;

		const args = ctx.message?.text.split(" ").slice(1) || [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			const msg = await ctx.reply(
				"Usage: /clearviolations <@username|userId> or reply to a user's message",
			);
			autoDeleteInGroup(ctx, msg.message_id);
			return;
		}

		const userId = target.userId;

		execute("DELETE FROM violations WHERE user_id = ?", [userId]);
		execute("UPDATE users SET warning_count = 0, updated_at = ? WHERE id = ?", [
			Math.floor(Date.now() / 1000),
			userId,
		]);

		const msg = await ctx.reply(
			fmt`All violations cleared for @${target.username}.`,
		);
		autoDeleteInGroup(ctx, msg.message_id);
		logger.info("Violations cleared", { ownerId, userId });
	});

	/**
	 * Command: /stats
	 * View comprehensive bot statistics including users, violations, jails, and fines.
	 *
	 * Permission: Owner only (enforced by ownerOnly middleware)
	 * Syntax: /stats
	 *
	 * Displays:
	 * - Total users, whitelisted
	 * - Total violations, unpaid/paid fines
	 * - Active jails, total jail events, bails paid
	 * - Active restrictions
	 *
	 * @example
	 * User: /stats
	 * Bot: Bot Statistics
	 *
	 *      Users
	 *      Total: 150
	 *      Whitelisted: 20
	 *
	 *      Violations
	 *      Total: 75
	 */
	bot.command("stats", ownerOnly, async (ctx) => {
		const ownerId = ctx.from?.id;
		if (!ownerId) return;

		const now = Math.floor(Date.now() / 1000);

		const stats = {
			totalUsers:
				get<{ count: number }>("SELECT COUNT(*) as count FROM users")?.count ||
				0,
			whitelisted:
				get<{ count: number }>(
					"SELECT COUNT(*) as count FROM users WHERE whitelist = 1",
				)?.count || 0,
			totalViolations:
				get<{ count: number }>("SELECT COUNT(*) as count FROM violations")
					?.count || 0,
			activeRestrictions:
				get<{ count: number }>(
					"SELECT COUNT(*) as count FROM user_restrictions WHERE restricted_until IS NULL OR restricted_until > ?",
					[now],
				)?.count || 0,
			activeJails:
				get<{ count: number }>(
					"SELECT COUNT(*) as count FROM users WHERE muted_until IS NOT NULL AND muted_until > ?",
					[now],
				)?.count || 0,
			totalJailEvents:
				get<{ count: number }>("SELECT COUNT(*) as count FROM jail_events")
					?.count || 0,
			totalBailsPaid:
				get<{ count: number }>(
					"SELECT COUNT(*) as count FROM jail_events WHERE event_type = ?",
					["bail_paid"],
				)?.count || 0,
			totalBailAmount: AmountPrecision.fromDbMicro(
				get<{ total: number }>(
					"SELECT SUM(bail_amount) as total FROM jail_events WHERE event_type = ?",
					["bail_paid"],
				)?.total || 0,
			),
		};

		const msg = await ctx.reply(
			fmt`📊 ${bold("Bot Statistics")}

${bold("Users")}
Total: ${stats.totalUsers}
Whitelisted: ${stats.whitelisted}

${bold("Violations")}
Total: ${stats.totalViolations}

${bold("Jails")}
Currently Jailed: ${stats.activeJails}
Total Jail Events: ${stats.totalJailEvents}
Bails Paid: ${stats.totalBailsPaid}
Total Bail Revenue: ${stats.totalBailAmount.toFixed(2)} JUNO

Active Restrictions: ${stats.activeRestrictions}`,
		);
		autoDeleteInGroup(ctx, msg.message_id);
	});
}

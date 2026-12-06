/**
 * User restriction management handlers for the CAC Admin Bot.
 * Provides commands for adding, removing, and listing user-specific restrictions
 * such as sticker limitations, URL blocking, and regex-based message filtering.
 *
 * @module handlers/restrictions
 */

import type { Context, Telegraf } from "telegraf";
import { bold, code, type FmtString, fmt } from "telegraf/format";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { execute, get } from "../database";
import { adminOrHigher } from "../middleware";
import {
	addUserRestriction,
	ensureUserExists,
	getUserRestrictions,
	removeAllUserRestrictions,
	removeUserRestriction,
	userExists,
} from "../services/userService";
import type { UserRestriction } from "../types";
import { restrictionTypeKeyboard } from "../utils/keyboards";
import { StructuredLogger } from "../utils/logger";
import { normalizeRandomDeleteChance } from "../utils/randomDelete";
import { restrictionLabel } from "../utils/restrictionLabels";
import { isAdminOrOwner, isImmuneToModeration } from "../utils/roles";
import {
	formatUserIdDisplay,
	getRemainingArgs,
	resolveTargetUser,
	resolveUserId,
} from "../utils/userResolver";

function buildRestrictionKeyboard(
	restrictions: UserRestriction[],
): InlineKeyboardMarkup {
	return {
		inline_keyboard: restrictions.map((restriction) => [
			{
				text: `Remove #${restriction.id} ${restrictionLabel(restriction.restriction)}`,
				callback_data: `rmrestr_${restriction.id}`,
			},
		]),
	};
}

function formatRestrictionList(
	userId: number,
	username: string | undefined,
	restrictions: UserRestriction[],
): FmtString {
	const message = restrictions
		.map((r) => {
			const expiresText = r.restrictedUntil
				? new Date(r.restrictedUntil * 1000).toLocaleString()
				: "Never (Permanent)";
			const daysCount = Math.round((r.autoJailDuration || 2880) / 1440);
			return `Type: ${restrictionLabel(r.restriction)}
Action: ${r.restrictedAction || "N/A"}
Severity: ${r.severity || "delete"}
Threshold: ${r.violationThreshold || 5} violations in 60 min
Auto-jail: ${r.autoJailDuration || 2880} min (${daysCount} days)
Expires: ${expiresText}`;
		})
		.join("\n\n━━━━━━━━━━━━━━\n\n");
	return fmt`${bold(`Restrictions for @${username || userId} (${userId}):`)}

${message}`;
}

/**
 * Registers all restriction management command handlers with the bot.
 * Provides commands for admins to manage user-specific restrictions.
 *
 * Commands registered:
 * - /addrestriction - Add a restriction to a user
 * - /removerestriction - Remove a restriction from a user
 * - /clearrestrictions - Remove all restrictions from a user
 * - /listrestrictions - List all restrictions for a user
 *
 * @param bot - The Telegraf bot instance
 *
 * @example
 * ```typescript
 * const bot = new Telegraf(token);
 * registerRestrictionHandlers(bot);
 * ```
 */
export const registerRestrictionHandlers = (bot: Telegraf<Context>) => {
	/**
	 * Command handler for /addrestriction.
	 * Adds a specific restriction to a user with configurable severity and auto-jail settings.
	 *
	 * Permission: Admin or higher
	 *
	 * **Two invocation modes:**
	 *
	 * 1. **Interactive mode** (no arguments):
	 *    Shows a keyboard to select restriction type, then prompts for:
	 *    - Target user (via text reply)
	 *    - Severity level (delete/mute/jail)
	 *    - Auto-jail settings (default/strict/lenient/disabled)
	 *
	 * 2. **Command-line mode** (with arguments):
	 *    Full control via command arguments:
	 *    `/addrestriction <@username|userId> <type> [action] [until] [severity] [threshold] [jailDuration]`
	 *
	 * **Restriction Types:**
	 * no_stickers, no_urls, no_media, no_photos, no_videos, no_documents,
	 * no_gifs, no_specific_gif, no_voice, no_forwarding, regex_block, random_delete
	 *
	 * **Severity Levels:**
	 * - delete: Just delete the violating message (default)
	 * - mute: 30-minute mute on each violation
	 * - jail: Immediate 1-hour jail with 5 JUNO fine
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * // Interactive mode - just run the command
	 * /addrestriction
	 *
	 * @example
	 * // Command-line mode - full specification
	 * /addrestriction @alice no_photos
	 * /addrestriction 123456 no_stickers - - mute
	 * /addrestriction @bob regex_block "spam" - jail
	 * /addrestriction @bob random_delete 25% - delete
	 *
	 * @example
	 * // Reply-based - reply to user's message
	 * /addrestriction no_urls - - delete 3
	 */
	bot.command("addrestriction", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		const args = ctx.message?.text.split(" ").slice(1) || [];

		// If no arguments, show interactive keyboard
		if (args.length === 0) {
			return ctx.reply(
				fmt`${bold("Add User Restriction")}

Select a restriction type to apply:

${bold("Restriction Types:")}
• ${bold("No Stickers")} - Block all stickers or specific packs
• ${bold("No URLs")} - Block URL links or specific domains
• ${bold("No Media (All)")} - Block photos, videos, documents, audio
• ${bold("No Photos")} - Block only photo messages
• ${bold("No Videos")} - Block only video messages
• ${bold("No Documents")} - Block only document files
• ${bold("No GIFs")} - Block GIF animations
• ${bold("No Specific GIF")} - Block one exact GIF animation (reply to it with ${code("/getgifid")} to get its file\\_unique\\_id)
• ${bold("No Voice")} - Block voice messages and video notes
• ${bold("No Forwarding")} - Block forwarded messages
• ${bold("Regex Block")} - Block messages matching text patterns
• ${bold("Random Delete")} - Randomly delete longer text messages using a configurable chance

${bold("Severity Levels:")}
• ${bold("delete")} (default) - Just delete the violating message
• ${bold("mute")} - 30-minute mute on each violation
• ${bold("jail")} - Immediate 1-hour jail (69.420 JUNO bail)

Command format:
${code("/addrestriction <@username|userId> <type> [action] [until] [severity] [threshold] [jailDuration]")}

${bold("Examples:")}
${code("/addrestriction @alice no_photos")} (delete only)
${code("/addrestriction 123456 no_photos - - mute")} (mute 30min)
${code("/addrestriction @bob no_stickers - - delete 3")} (auto-jail after 3 violations)
${code('/addrestriction 123456 regex_block "spam" - jail')} (instant jail)
${code("/addrestriction 123456 random_delete 25%")} (25% delete chance on longer text)

 Auto-escalation: After threshold violations (default 5) within 60 minutes, user gets auto-jailed for jailDuration (default 2880 min = 2 days) with the canonical 69.420 JUNO bail amount.

For regex pattern examples: ${code("/regexhelp")}

You can also reply to a user's message: ${code("/addrestriction <type> [options...]")}`,
				{
					reply_markup: restrictionTypeKeyboard,
				},
			);
		}

		// Resolve target user (supports @username, userId, reply-to)
		const target = resolveTargetUser(ctx, args);
		if (!target) {
			return ctx.reply(
				fmt`${bold("Usage")}: /addrestriction <@username|userId> <type> [action] [until] [severity] [threshold] [jailDuration]

Or reply to a user's message with: /addrestriction <type> [options...]`,
			);
		}

		const remainingArgs = getRemainingArgs(args, target);
		const [
			restriction,
			restrictedAction,
			restrictedUntil,
			severity,
			violationThreshold,
			autoJailDuration,
		] = remainingArgs;

		if (!restriction) {
			return ctx.reply(
				"Please specify a restriction type. Use /regexhelp for pattern examples.",
			);
		}

		try {
			// Check if target user is immune to moderation
			if (isImmuneToModeration(target.userId)) {
				return ctx.reply(
					fmt`Cannot restrict @${target.username} - admins and owners are immune to moderation actions.`,
				);
			}

			const untilTimestamp =
				restrictedUntil && restrictedUntil !== "-"
					? parseInt(restrictedUntil, 10)
					: undefined;
			// Strip surrounding quotes from action if present (from command parsing)
			let action =
				restrictedAction && restrictedAction !== "-"
					? restrictedAction
					: undefined;
			if (action?.startsWith('"') && action.endsWith('"')) {
				action = action.slice(1, -1);
			}
			if (restriction === "random_delete") {
				const normalizedChance = normalizeRandomDeleteChance(action);
				if (!normalizedChance) {
					return ctx.reply(
						"Random delete chance must be between 0 and 100%. Examples: 10%, 25, 0.1, or default.",
					);
				}
				action = normalizedChance;
			}
			const metadata: Record<string, any> | undefined = undefined;

			// Parse severity parameters with defaults
			const severityLevel =
				severity &&
				severity !== "-" &&
				["delete", "mute", "jail"].includes(severity)
					? (severity as "delete" | "mute" | "jail")
					: "delete";
			const threshold =
				violationThreshold && violationThreshold !== "-"
					? parseInt(violationThreshold, 10)
					: 5;
			const jailDuration =
				autoJailDuration && autoJailDuration !== "-"
					? parseInt(autoJailDuration, 10)
					: 2880;

			addUserRestriction(
				target.userId,
				restriction,
				action,
				metadata,
				untilTimestamp,
				severityLevel,
				threshold,
				jailDuration,
			);

			StructuredLogger.logSecurityEvent("Restriction added to user", {
				adminId,
				userId: target.userId,
				operation: "add_restriction",
				restriction,
				restrictedAction: action,
				restrictedUntil: untilTimestamp,
				severity: severityLevel,
				violationThreshold: threshold,
				autoJailDuration: jailDuration,
			});

			await ctx.reply(
				fmt`Restriction '${restrictionLabel(restriction)}' added for @${target.username} (${target.userId}).
Severity: ${severityLevel}
Auto-jail after ${threshold} violations in 60 minutes (${jailDuration} min jail, 69.420 JUNO bail)`,
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				adminId,
				userId: target.userId,
				operation: "add_restriction",
				restriction,
			});
			await ctx.reply("An error occurred while adding the restriction.");
		}
	});

	/**
	 * Command handler for /removerestriction and /clearrestrictions.
	 * Removes a specific restriction from a user, or clears them all.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /removerestriction <@username|userId> [restriction]
	 * Usage: /clearrestrictions <@username|userId>
	 * Example: /removerestriction @alice no_stickers
	 * Example: /removerestriction @alice
	 * Example: /clearrestrictions @alice
	 */
	const handleRestrictionRemoval = async (ctx: Context) => {
		const adminId = ctx.from?.id;
		const commandText =
			ctx.message && "text" in ctx.message ? ctx.message.text : "";
		const args = commandText.split(" ").slice(1) || [];
		const commandName =
			commandText.split(/\s+/)[0]?.toLowerCase() || "/removerestriction";

		const target = resolveTargetUser(ctx, args);
		if (!target) {
			return ctx.reply(
				"Usage: /removerestriction <@username|userId> [restriction] or /clearrestrictions <@username|userId> or reply to a user's message",
			);
		}

		const remainingArgs = getRemainingArgs(args, target);
		const [restriction] = remainingArgs;
		const removeAllRequested =
			commandName === "/clearrestrictions" ||
			!restriction ||
			restriction.toLowerCase() === "all";

		try {
			if (removeAllRequested) {
				const removedCount = removeAllUserRestrictions(target.userId);
				StructuredLogger.logSecurityEvent(
					"All restrictions removed from user",
					{
						adminId,
						userId: target.userId,
						operation: "remove_all_restrictions",
						count: removedCount.toString(),
					},
				);
				await ctx.reply(
					fmt`Removed ${removedCount} restriction(s) for @${target.username} (${target.userId}).`,
				);
				return;
			}

			const removedCount = removeUserRestriction(target.userId, restriction);
			StructuredLogger.logSecurityEvent("Restriction removed from user", {
				adminId,
				userId: target.userId,
				operation: "remove_restriction",
				restriction,
				count: removedCount.toString(),
			});
			await ctx.reply(
				removedCount > 0
					? fmt`Restriction '${restriction}' removed for @${target.username} (${target.userId}).`
					: fmt`No '${restriction}' restriction found for @${target.username} (${target.userId}).`,
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				adminId,
				userId: target.userId,
				operation: removeAllRequested
					? "remove_all_restrictions"
					: "remove_restriction",
				restriction: restriction || "all",
			});
			await ctx.reply(
				removeAllRequested
					? "An error occurred while removing all restrictions."
					: "An error occurred while removing the restriction.",
			);
		}
	};

	bot.command("removerestriction", adminOrHigher, handleRestrictionRemoval);
	bot.command("clearrestrictions", adminOrHigher, handleRestrictionRemoval);

	/**
	 * Command handler for /listrestrictions.
	 * Lists all active restrictions for a specific user. Every row has a Remove
	 * button so an admin can clear a restriction without retyping the command.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /listrestrictions <@username|userId>
	 * Example: /listrestrictions @alice
	 */
	bot.command("listrestrictions", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		const args = ctx.message?.text.split(" ").slice(1) || [];

		const target = resolveTargetUser(ctx, args);
		if (!target) {
			return ctx.reply(
				"Usage: /listrestrictions <@username|userId> or reply to a user's message",
			);
		}

		try {
			const restrictions = getUserRestrictions(target.userId);
			if (restrictions.length === 0) {
				return ctx.reply(
					fmt`No restrictions found for @${target.username} (${target.userId}).`,
				);
			}

			await ctx.reply(
				formatRestrictionList(target.userId, target.username, restrictions),
				{ reply_markup: buildRestrictionKeyboard(restrictions) },
			);

			StructuredLogger.logUserAction("Restrictions queried", {
				adminId,
				userId: target.userId,
				operation: "list_restrictions",
				count: restrictions.length.toString(),
			});
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				adminId,
				userId: target.userId,
				operation: "list_restrictions",
			});
			await ctx.reply("An error occurred while fetching restrictions.");
		}
	});

	bot.action(/^rmrestr_(\d+)$/, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!adminId || !isAdminOrOwner(adminId)) {
			return ctx.answerCbQuery("Admin permissions required.");
		}
		const id = Number(ctx.match[1]);
		const existing = get<UserRestriction>(
			`SELECT id, user_id AS userId, restriction, restricted_action AS restrictedAction
			 FROM user_restrictions WHERE id = ?`,
			[id],
		);
		if (!existing) {
			return ctx.answerCbQuery("That restriction no longer exists.");
		}

		execute("DELETE FROM user_restrictions WHERE id = ?", [id]);
		StructuredLogger.logSecurityEvent("Restriction removed from user", {
			adminId,
			userId: existing.userId,
			operation: "remove_restriction",
			restriction: existing.restriction,
			source: "button",
		});

		const restrictions = getUserRestrictions(existing.userId);
		const user = get<{ username: string | null }>(
			"SELECT username FROM users WHERE id = ?",
			[existing.userId],
		);
		const text =
			restrictions.length > 0
				? formatRestrictionList(
						existing.userId,
						user?.username || undefined,
						restrictions,
					)
				: `Restriction removed. No restrictions remain for @${user?.username || existing.userId}.`;
		const keyboard =
			restrictions.length > 0
				? buildRestrictionKeyboard(restrictions)
				: { inline_keyboard: [] };
		await ctx
			.editMessageText(text, { reply_markup: keyboard })
			.catch(() => ctx.reply(text));
		await ctx.answerCbQuery("Restriction removed.");
	});

	/**
	 * Command handler for /bangif.
	 * Bans a specific GIF (by file_unique_id) for a user, or globally with -g.
	 *
	 * Permission: Admin or higher
	 *
	 * @example
	 * // Reply to a GIF: ban it for its author
	 * /bangif
	 * // Reply to a GIF: ban a specific id for its author
	 * /bangif <gif_id>
	 * // Ban a GIF for a specific user
	 * /bangif <@username|userId> <gif_id>
	 * // Ban a GIF for everyone
	 * /bangif -g [gif_id]
	 */
	bot.command("bangif", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		const message = ctx.message;
		const rawArgs =
			message && "text" in message ? message.text.split(/\s+/).slice(1) : [];
		const isGlobal = rawArgs.includes("-g");
		const args = rawArgs.filter((arg) => arg !== "-g");

		const reply =
			message && "reply_to_message" in message
				? message.reply_to_message
				: undefined;
		const gifFromReply =
			(reply as { animation?: { file_unique_id?: string } } | undefined)
				?.animation?.file_unique_id ?? null;

		let gifId: string | undefined;
		let targetUserId: number | undefined;

		if (isGlobal) {
			gifId = args[0] || gifFromReply || undefined;
		} else if (args.length >= 2) {
			const target = resolveUserId(args[0]);
			if (target) {
				targetUserId = target;
				gifId = args[1];
			}
		} else {
			gifId = args[0] || gifFromReply || undefined;
			if (reply?.from && !reply.from.is_bot) {
				targetUserId = reply.from.id;
			}
		}

		if (!gifId) {
			return ctx.reply(
				fmt`${bold("Ban a GIF")}

Reply to a GIF with ${code("/bangif")} to ban it, or pass an id:
${code("/bangif <@username|userId> <gif_id>")} - ban for one user
${code("/bangif -g [gif_id]")} - ban for everyone

Get a GIF id by replying to it with ${code("/getgifid")}.`,
			);
		}

		if (isGlobal) {
			execute(
				`INSERT INTO global_restrictions (restriction, restricted_action, created_by) VALUES (?, ?, ?)
				 ON CONFLICT(restriction, restricted_action) DO UPDATE SET
				 created_by = excluded.created_by, created_at = strftime('%s', 'now')`,
				["no_specific_gif", gifId, adminId ?? null],
			);
			StructuredLogger.logSecurityEvent("GIF banned globally", {
				adminId,
				operation: "ban_gif_global",
				gifId,
			});
			return ctx.reply(
				fmt`${bold("Banned gif")} ${code(gifId)} is now blocked for everyone.`,
			);
		}

		if (!targetUserId) {
			return ctx.reply(
				fmt`Couldn't tell who to ban that GIF for. Reply to the user's GIF, or use ${code("/bangif <@username|userId> <gif_id>")}.`,
			);
		}

		if (isImmuneToModeration(targetUserId)) {
			return ctx.reply(
				"Cannot restrict this user - admins and owners are immune.",
			);
		}

		if (!userExists(targetUserId)) {
			ensureUserExists(
				targetUserId,
				reply?.from?.username || `user_${targetUserId}`,
			);
		}
		addUserRestriction(targetUserId, "no_specific_gif", gifId);
		StructuredLogger.logSecurityEvent("GIF banned for user", {
			adminId,
			userId: targetUserId,
			operation: "ban_gif",
			gifId,
		});
		return ctx.reply(
			fmt`${bold("Banned gif")} ${code(gifId)} for ${formatUserIdDisplay(targetUserId)}.`,
		);
	});

	/**
	 * Command handler for /regexhelp.
	 * Displays comprehensive examples for using regex patterns.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 */
	bot.command("regexhelp", adminOrHigher, async (ctx) => {
		await ctx.reply(
			fmt`${bold("Regex Pattern Guide")}

${bold("Pattern Types:")}

${bold("Simple Text")} (exact phrase, case-insensitive)
${code('/addrestriction 123456 regex_block "buy now"')}
Blocks: "buy now", "BUY NOW", "Buy Now"

${bold("Wildcards")} (* = any chars, ? = one char)
${code('/addrestriction 123456 regex_block "*crypto scam*"')}
${code('/addrestriction 123456 regex_block "test?pattern"')}

${bold("Full Regex")} (/pattern/flags format)
${code('/addrestriction 123456 regex_block "/spam.*here/i"')}

━━━━━━━━━━━━━━━━━━

${bold("Common Examples:")}

${bold("Block spam phrases:")}
${code('/addrestriction 123456 regex_block "/buy.*now|click.*here|limited.*offer/i"')}

${bold("Block phone numbers:")}
${code('/addrestriction 123456 regex_block "/\\+?[0-9]{10,15}/i"')}

${bold("Block crypto addresses:")}
${code('/addrestriction 123456 regex_block "/0x[a-fA-F0-9]{40}/"')}
${code('/addrestriction 123456 regex_block "/(cosmos|juno)[a-z0-9]{39}/"')}

${bold("Block excessive caps:")}
${code('/addrestriction 123456 regex_block "/^[A-Z\\s!?.,]{20,}$/"')}

${bold("Block repeated chars:")}
${code('/addrestriction 123456 regex_block "/(.)\\1{4,}/"')}
Blocks: "aaaaa", "!!!!!", "😂😂😂😂😂"

${bold("Block profanity:")}
${code('/addrestriction 123456 regex_block "/\\b(word1|word2|word3)\\b/i"')}

${bold("Block social handles:")}
${code('/addrestriction 123456 regex_block "/follow.*instagram|check.*my.*ig/i"')}

━━━━━━━━━━━━━━━━━━

${bold("Testing Tips:")}
• Test in a test group first
• Use temporary restrictions (add seconds at end)
• Start with simple patterns, then expand

${bold("Example with 1 hour timeout:")}
${code('/addrestriction 123456 regex_block "test" 3600')}

Full documentation: See REGEX_PATTERNS.md`,
		);
	});
};

/**
 * Whitelist management handlers for the CAC Admin Bot.
 * Provides commands for managing user whitelist status.
 *
 * @module handlers/blacklist
 */

import type { Context, Telegraf } from "telegraf";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { execute, query } from "../database";
import { adminOrHigher } from "../middleware";
import { StructuredLogger } from "../utils/logger";
import { isAdminOrOwner } from "../utils/roles";
import { resolveTargetUser } from "../utils/userResolver";

interface WhitelistRow {
	id: number;
	username: string | null;
}

function fetchWhitelist(): WhitelistRow[] {
	return query<WhitelistRow>(
		"SELECT id, username FROM users WHERE whitelist = 1 ORDER BY username COLLATE NOCASE",
	);
}

function formatWhitelist(users: WhitelistRow[]): string {
	return users
		.map((user) => `ID: ${user.id}, Username: ${user.username || "unknown"}`)
		.join("\n");
}

function buildWhitelistKeyboard(
	users: WhitelistRow[],
	canRemove: boolean,
): InlineKeyboardMarkup {
	if (!canRemove) return { inline_keyboard: [] };
	return {
		inline_keyboard: users.map((user) => [
			{
				text: `Remove ${user.username ? `@${user.username}` : user.id}`,
				callback_data: `rmwhite_${user.id}`,
			},
		]),
	};
}

function canRemove(userId: number | undefined): boolean {
	return Boolean(userId && isAdminOrOwner(userId));
}

/**
 * Registers all whitelist command handlers with the bot.
 * Provides commands for admins to manage user access control lists.
 *
 * Commands registered:
 * - /viewwhitelist - View all whitelisted users
 * - /addwhitelist - Add a user to the whitelist
 * - /removewhitelist - Remove a user from the whitelist
 *
 * @param bot - The Telegraf bot instance
 *
 * @example
 * ```typescript
 * const bot = new Telegraf(token);
 * registerBlacklistHandlers(bot);
 * ```
 */
export const registerBlacklistHandlers = (bot: Telegraf<Context>) => {
	/**
	 * Command handler for /viewwhitelist.
	 * Displays all users currently on the whitelist. Admins get a Remove button
	 * per entry so the list is manageable without knowing the command syntax.
	 *
	 * Permission: All users can view; admin or higher can remove
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /viewwhitelist
	 */
	bot.command("viewwhitelist", async (ctx) => {
		try {
			const whitelist = fetchWhitelist();
			if (whitelist.length === 0) {
				return ctx.reply("The whitelist is empty.");
			}

			const admin = canRemove(ctx.from?.id);
			await ctx.reply(`Whitelisted Users:\n${formatWhitelist(whitelist)}`, {
				reply_markup: buildWhitelistKeyboard(whitelist, admin),
			});
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				userId: ctx.from?.id,
				operation: "view_whitelist",
			});
			await ctx.reply("An error occurred while fetching the whitelist.");
		}
	});

	/**
	 * Command handler for /addwhitelist.
	 * Adds a user to the whitelist, granting them special permissions or exemptions.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /addwhitelist <@username|userId>
	 * Example: /addwhitelist @alice
	 */
	bot.command("addwhitelist", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		const args = ctx.message?.text.split(" ").slice(1) || [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			return ctx.reply(
				"Usage: /addwhitelist <@username|userId> or reply to a user's message",
			);
		}

		try {
			execute("UPDATE users SET whitelist = 1 WHERE id = ?", [target.userId]);
			StructuredLogger.logSecurityEvent("User added to whitelist", {
				adminId,
				userId: target.userId,
				operation: "add_whitelist",
			});
			await ctx.reply(`@${target.username} has been whitelisted.`);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				adminId,
				userId: target.userId,
				operation: "add_whitelist",
			});
			await ctx.reply("An error occurred while processing the request.");
		}
	});

	/**
	 * Command handler for /removewhitelist.
	 * Removes a user from the whitelist.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /removewhitelist <@username|userId>
	 * Example: /removewhitelist @alice
	 */
	bot.command("removewhitelist", adminOrHigher, async (ctx) => {
		const adminId = ctx.from?.id;
		const args = ctx.message?.text.split(" ").slice(1) || [];
		const target = resolveTargetUser(ctx, args);

		if (!target) {
			return ctx.reply(
				"Usage: /removewhitelist <@username|userId> or reply to a user's message",
			);
		}

		try {
			execute("UPDATE users SET whitelist = 0 WHERE id = ?", [target.userId]);
			StructuredLogger.logSecurityEvent("User removed from whitelist", {
				adminId,
				userId: target.userId,
				operation: "remove_whitelist",
			});
			await ctx.reply(
				`@${target.username} has been removed from the whitelist.`,
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				adminId,
				userId: target.userId,
				operation: "remove_whitelist",
			});
			await ctx.reply("An error occurred while processing the request.");
		}
	});

	bot.action(/^rmwhite_(\d+)$/, async (ctx) => {
		const adminId = ctx.from?.id;
		if (!canRemove(adminId)) {
			return ctx.answerCbQuery("Admin permissions required.");
		}

		const targetId = Number(ctx.match[1]);
		execute("UPDATE users SET whitelist = 0 WHERE id = ?", [targetId]);
		StructuredLogger.logSecurityEvent("User removed from whitelist", {
			adminId,
			userId: targetId,
			operation: "remove_whitelist",
			source: "button",
		});

		const whitelist = fetchWhitelist();
		const text =
			whitelist.length > 0
				? `Whitelisted Users:\n${formatWhitelist(whitelist)}`
				: "The whitelist is now empty.";
		await ctx
			.editMessageText(text, {
				reply_markup: buildWhitelistKeyboard(whitelist, true),
			})
			.catch(() => ctx.reply(text));
		await ctx.answerCbQuery("Removed from whitelist.");
	});
};

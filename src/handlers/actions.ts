/**
 * Global action restriction handlers for the CAC Admin Bot.
 * Manages global restrictions that apply to all users in the chat,
 * such as disabling certain sticker packs, URLs, or message patterns.
 *
 * @module handlers/actions
 */

import type { Context, Telegraf } from "telegraf";
import { bold, code, fmt } from "telegraf/format";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { execute, get, query } from "../database";
import { adminOrHigher } from "../middleware";
import type { GlobalAction } from "../types";
import { globalActionKeyboard } from "../utils/keyboards";
import { StructuredLogger } from "../utils/logger";
import { restrictionLabel } from "../utils/restrictionLabels";
import { isAdminOrOwner } from "../utils/roles";

const ACTION_CALLBACK_PREFIX = "rmact_";

function fetchGlobalActions(): GlobalAction[] {
	return query<GlobalAction>(
		`SELECT g.id, g.restriction, g.restricted_action AS restrictedAction,
		 g.metadata, g.restricted_until AS restrictedUntil, g.created_at AS createdAt,
		 g.created_by AS createdBy, u.username AS createdByUsername
		 FROM global_restrictions g
		 LEFT JOIN users u ON u.id = g.created_by
		 ORDER BY g.id`,
	);
}

function formatTimestamp(timestamp?: number): string {
	if (!timestamp) return "unknown time";
	return `${new Date(timestamp * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Render the stored global restrictions in a stable, human-readable form.
 * Exported for tests.
 */
export function formatGlobalActions(actions: GlobalAction[]): string {
	return actions
		.map((action) => {
			const actionText = action.restrictedAction
				? ` ${action.restrictedAction}`
				: "";
			const creator = action.createdBy
				? action.createdByUsername
					? `@${action.createdByUsername} (${action.createdBy})`
					: `user ${action.createdBy}`
				: "unknown (added before audit)";
			const expiry = action.restrictedUntil
				? ` · expires ${formatTimestamp(action.restrictedUntil)}`
				: "";
			return `• ${restrictionLabel(action.restriction)}${actionText}\n  added ${formatTimestamp(action.createdAt)} by ${creator}${expiry}`;
		})
		.join("\n\n");
}

/**
 * Inline removal buttons for admins. Exported for tests.
 */
export function buildGlobalActionKeyboard(
	actions: GlobalAction[],
	canRemove: boolean,
): InlineKeyboardMarkup {
	if (!canRemove) return { inline_keyboard: [] };
	return {
		inline_keyboard: actions.map((action) => [
			{
				text: `Remove #${action.id} ${restrictionLabel(action.restriction)}`,
				callback_data: `${ACTION_CALLBACK_PREFIX}${action.id}`,
			},
		]),
	};
}

function canRemove(userId: number | undefined): boolean {
	return Boolean(userId && isAdminOrOwner(userId));
}

/**
 * Registers all global action restriction command handlers with the bot.
 * Provides commands to manage restrictions that affect all users.
 *
 * Commands registered:
 * - /viewactions - View all global restrictions
 * - /addaction - Add a global restriction
 * - /removeaction - Remove a global restriction
 *
 * @param bot - The Telegraf bot instance
 *
 * @example
 * ```typescript
 * const bot = new Telegraf(token);
 * registerActionHandlers(bot);
 * ```
 */
export const registerActionHandlers = (bot: Telegraf<Context>) => {
	/**
	 * Command handler for /viewactions.
	 * Displays all currently active global restrictions.
	 *
	 * Permission: All users can view; admins also get removal buttons
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /viewactions
	 */
	bot.command("viewactions", async (ctx) => {
		try {
			const actions = fetchGlobalActions();
			if (actions.length === 0) {
				return ctx.reply("No restricted actions found.");
			}

			const admin = canRemove(ctx.from?.id);
			await ctx.reply(
				fmt`${bold(`Restricted Actions (${actions.length})`)}\n\n${formatGlobalActions(actions)}${admin ? "\n\nUse the buttons below to remove one restriction." : ""}`,
				{ reply_markup: buildGlobalActionKeyboard(actions, admin) },
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				userId: ctx.from?.id,
				operation: "view_actions",
			});
			await ctx.reply("An error occurred while fetching actions.");
		}
	});

	/**
	 * Command handler for /addaction.
	 * Adds a new global restriction that applies to all users.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /addaction <restriction> [restrictedAction]
	 * Example: /addaction no_stickers offensive_pack
	 * Example: /addaction no_urls
	 */
	bot.command("addaction", adminOrHigher, async (ctx) => {
		const ownerId = ctx.from?.id;
		const [restriction, restrictedAction] =
			ctx.message?.text.split(" ").slice(1) || [];

		if (!restriction) {
			return ctx.reply(
				fmt`${bold("Add Global Action")}

Select a restriction to apply to all non-exempt users:`,
				{ reply_markup: globalActionKeyboard },
			);
		}

		try {
			execute(
				`INSERT INTO global_restrictions (restriction, restricted_action, created_by) VALUES (?, ?, ?)
				 ON CONFLICT(restriction, restricted_action) DO UPDATE SET
				 created_by = excluded.created_by, created_at = strftime('%s', 'now')`,
				[restriction, restrictedAction || "", ownerId || null],
			);
			StructuredLogger.logSecurityEvent("Global action restriction added", {
				userId: ownerId,
				operation: "add_global_action",
				restriction,
				restrictedAction,
			});
			await ctx.reply(`Action '${restriction}' has been added.`);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				userId: ownerId,
				operation: "add_global_action",
				restriction,
			});
			await ctx.reply("An error occurred while adding the action.");
		}
	});

	/**
	 * Command handler for /removeaction.
	 * Removes one global restriction. Without arguments it shows a button for
	 * every stored restriction so the action is usable from the chat UI.
	 *
	 * Permission: Admin or higher
	 *
	 * @param ctx - Telegraf context
	 *
	 * @example
	 * Usage: /removeaction <restriction> [action]
	 * Example: /removeaction no_stickers offensive_pack
	 * Example: /removeaction no_stickers
	 */
	bot.command("removeaction", adminOrHigher, async (ctx) => {
		const ownerId = ctx.from?.id;
		const args = ctx.message?.text.split(/\s+/).slice(1) || [];
		const restriction = args[0];
		const restrictedAction = args.slice(1).join(" ").trim() || undefined;

		if (!restriction) {
			const actions = fetchGlobalActions();
			if (actions.length === 0) {
				return ctx.reply("No restricted actions found.");
			}
			return ctx.reply(
				fmt`${bold("Remove Global Action")}\n\nSelect a restriction to remove it, or use ${code("/removeaction <type> [action]")}:`,
				{ reply_markup: buildGlobalActionKeyboard(actions, true) },
			);
		}

		try {
			const result = restrictedAction
				? execute(
						"DELETE FROM global_restrictions WHERE restriction = ? AND restricted_action = ?",
						[restriction, restrictedAction],
					)
				: execute("DELETE FROM global_restrictions WHERE restriction = ?", [
						restriction,
					]);
			StructuredLogger.logSecurityEvent("Global action restriction removed", {
				userId: ownerId,
				operation: "remove_global_action",
				restriction,
				restrictedAction: restrictedAction || "all",
				removed: result.changes,
			});
			await ctx.reply(
				result.changes > 0
					? `Action '${restriction}' has been removed (${result.changes} row(s)).`
					: `No matching global action found for '${restriction}'.`,
			);
		} catch (error) {
			StructuredLogger.logError(error as Error, {
				userId: ownerId,
				operation: "remove_global_action",
				restriction,
			});
			await ctx.reply("An error occurred while removing the action.");
		}
	});

	bot.action(/^rmact_(\d+)$/, async (ctx) => {
		const userId = ctx.from?.id;
		if (!canRemove(userId)) {
			return ctx.answerCbQuery("Admin permissions required.");
		}

		const id = Number(ctx.match[1]);
		const existing = get<GlobalAction>(
			"SELECT id, restriction, restricted_action AS restrictedAction FROM global_restrictions WHERE id = ?",
			[id],
		);
		if (!existing) {
			return ctx.answerCbQuery("That restriction no longer exists.");
		}

		execute("DELETE FROM global_restrictions WHERE id = ?", [id]);
		StructuredLogger.logSecurityEvent("Global action restriction removed", {
			userId,
			operation: "remove_global_action",
			restriction: existing.restriction,
			restrictedAction: existing.restrictedAction || "all",
			removed: 1,
			source: "button",
		});

		const actions = fetchGlobalActions();
		const text =
			actions.length > 0
				? fmt`${bold("Global action removed")}\n\n${formatGlobalActions(actions)}`
				: "Global action removed. No global restrictions remain.";
		await ctx
			.editMessageText(text, {
				reply_markup: buildGlobalActionKeyboard(actions, true),
			})
			.catch(() => ctx.reply(text));
		await ctx.answerCbQuery("Removed.");
	});
};

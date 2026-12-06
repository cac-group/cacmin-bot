/**
 * Reaction-based spam detection handler for the CAC Admin Bot.
 * Monitors chat reactions and kicks users detected as spam bots via two methods:
 * 1. Bio pattern matching - immediate kick if bio matches known spam patterns
 * 2. Velocity detection - kick if a new user reacts to many messages rapidly
 *
 * Enforcement is a kick (ban + immediate unban; rejoin allowed). DB records
 * are never purged.
 *
 * Only new users (fewer than `config.reactionSpam.newUserMessageLimit` lifetime
 * group messages) are checked; established and elevated users are exempt.
 *
 * @module handlers/reactionSpam
 */

import type { Context, Telegraf } from "telegraf";
import type { Chat, User } from "telegraf/types";
import { config } from "../config";
import { get } from "../database";
import { ensureUserExists } from "../services/userService";
import { dedupeResponse } from "../utils/autoDelete";
import { logger, StructuredLogger } from "../utils/logger";
import { isExemptFromAutomatedModeration } from "../utils/roles";
import { getDbSpamReacts } from "./spamReacts";

/**
 * In-memory tracker for reaction velocity per user per chat.
 * Key format: `${userId}:${chatId}` -> array of timestamps
 */
const reactionTracker = new Map<string, number[]>();

/**
 * Set of users already actioned this session to avoid duplicate kicks.
 * Key format: `${userId}:${chatId}`
 */
const handledUsers = new Set<string>();

/**
 * In-memory cache of users exempt from spam checks (message count reached the
 * new-user limit). Key: userId -> last time the exemption was confirmed (ms
 * epoch). Message counts only grow, so entries are pruned on a 20-minute
 * interval to keep the set bounded; re-checking a pruned user is one cheap
 * indexed lookup.
 */
const establishedUsers = new Map<number, number>();

/** Profile info returned from Telegram's getChat for spam evaluation */
interface UserProfile {
	bio?: string;
	personalChatTitle?: string;
}

/**
 * Checks if any profile text matches spam patterns (built-in or DB-managed).
 *
 * @param profile - The user's profile info (bio and/or personal chat title)
 * @returns Object with matched field and pattern info, or null if no match
 */
function detectSpamProfile(
	profile: UserProfile,
): { field: string; patternSource: string } | null {
	const fields: [string, string | undefined][] = [
		["bio", profile.bio],
		["personal_chat", profile.personalChatTitle],
	];

	// Check built-in patterns (always match both fields)
	for (const [field, value] of fields) {
		if (
			value &&
			config.reactionSpam.bioPatterns.some((pattern) => pattern.test(value))
		) {
			return { field, patternSource: "builtin" };
		}
	}

	// Check DB-managed patterns with field targeting
	const dbPatterns = getDbSpamReacts();
	for (const dbPattern of dbPatterns) {
		const fieldsToCheck: [string, string | undefined][] = [];
		if (dbPattern.matchField === "bio" || dbPattern.matchField === "both") {
			fieldsToCheck.push(["bio", profile.bio]);
		}
		if (dbPattern.matchField === "channel" || dbPattern.matchField === "both") {
			fieldsToCheck.push(["personal_chat", profile.personalChatTitle]);
		}

		for (const [field, value] of fieldsToCheck) {
			if (value) {
				try {
					dbPattern.compiled.regex.lastIndex = 0;
					if (dbPattern.compiled.regex.test(value)) {
						return {
							field,
							patternSource: `db#${dbPattern.id}:${dbPattern.raw}`,
						};
					}
				} catch {
					// Skip broken patterns
				}
			}
		}
	}

	return null;
}

/**
 * Gets a random kick message, replacing {name} with the user's name.
 * If the user has a username, the name is rendered as an HTML link to their profile.
 *
 * @param user - The user being kicked
 * @returns Formatted kick message with HTML link
 */
function getKickMessage(user: User): string {
	const displayName =
		user.first_name + (user.last_name ? ` ${user.last_name}` : "");
	const nameHtml = user.username
		? `<a href="https://t.me/${user.username}">${escapeHtml(displayName)}</a>`
		: escapeHtml(displayName);
	const template =
		config.reactionSpam.kickMessages[
			Math.floor(Math.random() * config.reactionSpam.kickMessages.length)
		];
	return template.replace("{name}", nameHtml);
}

/**
 * Escapes HTML special characters in a string.
 *
 * @param text - The text to escape
 * @returns HTML-safe text
 */
function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/**
 * Sends a kick announcement message, replacing a recent response for the user.
 *
 * @param telegram - Telegram API instance
 * @param chatId - Chat to send the message in
 * @param message - HTML-formatted message text
 * @param replyToMessageId - Message ID to reply to
 */
async function sendKickAnnouncement(
	telegram: Telegraf<Context>["telegram"],
	chatId: number,
	userId: number,
	message: string,
	replyToMessageId: number,
): Promise<void> {
	// Send new announcement
	const sent = await telegram.sendMessage(chatId, message, {
		parse_mode: "HTML",
		reply_parameters: { message_id: replyToMessageId },
		link_preview_options: { is_disabled: true },
	});

	await dedupeResponse(
		telegram,
		chatId,
		userId,
		"spam-kick-announcement",
		sent.message_id,
	);
}

/**
 * Fetches a user's profile info (bio and personal chat title) via getChat.
 * The personal_chat field is a newer Telegram API addition not yet in @telegraf/types.
 *
 * @param telegram - Telegram API instance
 * @param userId - User ID to fetch profile for
 * @returns Profile info with bio and personal chat title
 */
async function getUserProfile(
	telegram: Telegraf<Context>["telegram"],
	userId: number,
): Promise<UserProfile> {
	try {
		const chat = (await telegram.getChat(userId)) as Chat.PrivateGetChat & {
			personal_chat?: { title?: string };
		};
		return {
			bio: chat.bio,
			personalChatTitle: chat.personal_chat?.title,
		};
	} catch (error) {
		logger.info("[REACTION_PROFILE_FETCH_FAILED]", {
			userId,
			error: error instanceof Error ? error.message : String(error),
		});
		return {};
	}
}

/**
 * Records a reaction event and checks if the user has exceeded the velocity limit.
 *
 * @param userId - The user who reacted
 * @param chatId - The chat where the reaction occurred
 * @returns True if the user exceeded the velocity limit
 */
function checkReactionVelocity(userId: number, chatId: number): boolean {
	const key = `${userId}:${chatId}`;
	const now = Date.now();
	const cutoff = now - config.reactionSpam.velocityWindowMs;

	// Get existing timestamps and prune old ones
	const timestamps = (reactionTracker.get(key) ?? []).filter((t) => t > cutoff);

	// Add current reaction
	timestamps.push(now);
	reactionTracker.set(key, timestamps);

	return timestamps.length >= config.reactionSpam.velocityReactionLimit;
}

/**
 * Removes a reaction spammer from the group: ban + immediate unban. This is
 * the standard Telegram kick — the Bot API has no separate "remove member"
 * call. The user may rejoin via invite link. The users DB record is kept
 * untouched.
 *
 * @param telegram - Telegram API instance
 * @param chatId - Chat to kick the user from
 * @param user - User to kick
 */
async function kickSpammer(
	telegram: Telegraf<Context>["telegram"],
	chatId: number,
	user: User,
): Promise<void> {
	ensureUserExists(user.id, user.username || `user_${user.id}`);
	await telegram.banChatMember(chatId, user.id);
	try {
		await telegram.unbanChatMember(chatId, user.id);
	} catch (error) {
		// A stuck ban is permanent (no cleanExpiredJails recovery anymore), so
		// retry once and flag loudly if the unban still fails.
		try {
			await telegram.unbanChatMember(chatId, user.id);
		} catch (retryError) {
			StructuredLogger.logSecurityEvent("Failed to unban kicked spammer", {
				userId: user.id,
				chatId,
				operation: "reaction_spam_kick_unban",
				error: `${error}; retry: ${retryError}`,
			});
			throw retryError;
		}
	}
}

/**
 * Returns true if the user is still considered "new" and subject to spam
 * checks. A user is exempt (not new) when either:
 * - they have sent at least `config.reactionSpam.newUserMessageLimit` lifetime
 *   group messages, or
 * - their tracked account is at least `config.reactionSpam.newUserMaxAgeSeconds`
 *   old.
 *
 * The age fallback only applies when `created_at` is known, so a user the bot
 * has never recorded is still treated as new. Exemptions are cached in-memory
 * so the DB is only hit once per user per cache window.
 *
 * @param userId - The user ID to check
 * @returns True if the user is still new
 */
function isNewUser(userId: number): boolean {
	if (establishedUsers.has(userId)) return false;

	const row = get<{ message_count: number; created_at: number }>(
		"SELECT message_count, created_at FROM users WHERE id = ?",
		[userId],
	);
	const membership = get<{ joined_at: number }>(
		"SELECT joined_at FROM user_memberships WHERE user_id = ?",
		[userId],
	);
	const messageCount = row?.message_count ?? 0;
	// Prefer the recorded group-join time; fall back to first-seen for members
	// who predate join tracking.
	const ageBase = membership?.joined_at ?? row?.created_at ?? 0;
	const ageSeconds = ageBase > 0 ? Date.now() / 1000 - ageBase : 0;

	if (
		messageCount >= config.reactionSpam.newUserMessageLimit ||
		ageSeconds >= config.reactionSpam.newUserMaxAgeSeconds
	) {
		establishedUsers.set(userId, Date.now());
		return false;
	}
	return true;
}

/**
 * Removes stale entries from the new-user exemption cache.
 * Re-checking a pruned user is one indexed lookup, so pruning keeps the set
 * bounded without leaving established users re-evaluated too aggressively.
 */
function pruneEstablishedCache(): void {
	const cutoff =
		Date.now() - config.reactionSpam.establishedCacheCleanupIntervalMs;
	for (const [userId, lastChecked] of establishedUsers) {
		if (lastChecked < cutoff) establishedUsers.delete(userId);
	}
}

/**
 * Removes stale entries from the velocity tracker.
 */
function pruneReactionTracker(): void {
	const now = Date.now();
	const cutoff = now - config.reactionSpam.velocityWindowMs;

	for (const [key, timestamps] of reactionTracker) {
		const fresh = timestamps.filter((t) => t > cutoff);
		if (fresh.length === 0) {
			reactionTracker.delete(key);
		} else {
			reactionTracker.set(key, fresh);
		}
	}

	// Also clear handled users set periodically so it doesn't grow forever
	// (safe because Telegram won't deliver reactions from users no longer in chat)
	handledUsers.clear();
}

/**
 * Registers the reaction spam detection handler with the bot.
 * Monitors all reactions in the chat and detects spam bots via bio matching
 * and reaction velocity tracking.
 *
 * Detection methods:
 * 1. Bio check: If a new user's bio matches spam patterns, kick immediately
 * 2. Velocity check: If a new user reacts to 3+ messages within 60 seconds,
 *    kick for reaction spam
 *
 * Features:
 * - Logs all reactions for audit trail
 * - Kicks (ban + immediate unban); user may rejoin, DB record untouched
 * - Sends a fun kick message to the chat
 * - Elevated users and established members (5+ messages) are exempt
 * - Detailed logging for debugging detection failures
 *
 * Requirements:
 * - Bot must be an administrator in the chat
 * - Bot must have "message_reaction" in allowed_updates (set in bot.launch())
 *
 * @param bot - The Telegraf bot instance
 *
 * @example
 * ```typescript
 * const bot = new Telegraf(token);
 * registerReactionSpamHandler(bot);
 * ```
 */
export function registerReactionSpamHandler(bot: Telegraf<Context>): void {
	// Periodic cleanup of stale velocity tracking data
	setInterval(
		pruneReactionTracker,
		config.reactionSpam.velocityCleanupIntervalMs,
	);

	// Periodic cleanup of the established-user exemption cache
	setInterval(
		pruneEstablishedCache,
		config.reactionSpam.establishedCacheCleanupIntervalMs,
	);

	bot.on("message_reaction", async (ctx) => {
		const reaction = ctx.messageReaction;
		if (!reaction) return;

		const user = reaction.user;
		const chat = reaction.chat;

		// Only process reactions from identified users in groups
		if (!user || chat.type === "private") return;

		// Log the reaction event
		const reactionEmojis = reaction.new_reaction
			.map((r) => {
				if (r.type === "emoji") return r.emoji;
				if (r.type === "custom_emoji") return `[custom:${r.custom_emoji_id}]`;
				return "[unknown]";
			})
			.join(", ");

		logger.info("[REACTION]", {
			userId: user.id,
			username: user.username,
			firstName: user.first_name,
			chatId: chat.id,
			chatTitle: "title" in chat ? chat.title : undefined,
			messageId: reaction.message_id,
			reactions: reactionEmojis,
			oldReactions: reaction.old_reaction.length,
			newReactions: reaction.new_reaction.length,
		});

		// Skip checks for whitelisted users, owners, and admins. Elevated users
		// are deliberately not exempt; their role carries no moderation immunity.
		if (isExemptFromAutomatedModeration(user.id)) {
			logger.debug("Skipping spam check for exempt user", {
				userId: user.id,
			});
			return;
		}

		// Only check users who are adding reactions (not removing)
		if (reaction.new_reaction.length === 0) {
			return;
		}

		// Skip if already actioned this session
		const userChatKey = `${user.id}:${chat.id}`;
		if (handledUsers.has(userChatKey)) {
			return;
		}

		// Skip checks for established users (message count reached the limit)
		if (!isNewUser(user.id)) {
			logger.debug("Skipping spam check for established user", {
				userId: user.id,
			});
			return;
		}

		logger.info("[REACTION_CHECK]", {
			userId: user.id,
			username: user.username,
		});

		// --- Detection method 1: Profile pattern matching (bio + personal chat) ---
		try {
			const profile = await getUserProfile(ctx.telegram, user.id);

			logger.info("[REACTION_PROFILE]", {
				userId: user.id,
				username: user.username,
				bio: profile.bio?.substring(0, 200) ?? null,
				personalChat: profile.personalChatTitle ?? null,
			});

			const spamMatch = detectSpamProfile(profile);
			if (spamMatch) {
				const matchedValue =
					spamMatch.field === "bio" ? profile.bio : profile.personalChatTitle;

				StructuredLogger.logSecurityEvent("Spam bot detected via profile", {
					userId: user.id,
					username: user.username,
					matchedField: spamMatch.field,
					matchedValue: matchedValue?.substring(0, 200),
					patternSource: spamMatch.patternSource,
					chatId: chat.id,
					operation: "reaction_spam_profile",
				});

				try {
					await kickSpammer(ctx.telegram, chat.id, user);
					handledUsers.add(userChatKey);
					reactionTracker.delete(userChatKey);

					const kickMessage = getKickMessage(user);
					await sendKickAnnouncement(
						ctx.telegram,
						chat.id,
						user.id,
						kickMessage,
						reaction.message_id,
					);

					logger.info("[AUTO_KICK]", {
						userId: user.id,
						username: user.username,
						firstName: user.first_name,
						chatId: chat.id,
						reason: `spam_${spamMatch.field}`,
						patternSource: spamMatch.patternSource,
						matchedValue: matchedValue?.substring(0, 100),
					});
				} catch (kickError) {
					logger.error("Failed to kick spammer (profile)", {
						userId: user.id,
						chatId: chat.id,
						error: kickError,
					});
				}
				return; // Already handled
			}
		} catch (error) {
			logger.error("Error checking user profile for spam", {
				userId: user.id,
				chatId: chat.id,
				error,
			});
		}

		// --- Detection method 2: Reaction velocity ---
		const exceeded = checkReactionVelocity(user.id, chat.id);

		if (exceeded) {
			StructuredLogger.logSecurityEvent(
				"Spam bot detected via reaction velocity",
				{
					userId: user.id,
					username: user.username,
					chatId: chat.id,
					operation: "reaction_spam_velocity",
				},
			);

			try {
				await kickSpammer(ctx.telegram, chat.id, user);
				handledUsers.add(userChatKey);
				reactionTracker.delete(userChatKey);

				const kickMessage = getKickMessage(user);
				await sendKickAnnouncement(
					ctx.telegram,
					chat.id,
					user.id,
					kickMessage,
					reaction.message_id,
				);

				logger.info("[AUTO_KICK]", {
					userId: user.id,
					username: user.username,
					firstName: user.first_name,
					chatId: chat.id,
					reason: "reaction_velocity",
				});
			} catch (kickError) {
				logger.error("Failed to kick spammer (velocity)", {
					userId: user.id,
					chatId: chat.id,
					error: kickError,
				});
			}
		}
	});

	logger.info("Reaction spam detection handler registered");
}

# Reaction Spam Detection

Applies to `src/handlers/reactionSpam.ts` and `src/handlers/spamReacts.ts`.

## Who is checked

Every group reaction is logged. Before any enforcement the handler skips:

- **Exempt users** (`isExemptFromAutomatedModeration`: `whitelist = 1`,
  `owner`, or `admin`). The `elevated` role is not exempt.
- **Established users** — either `users.message_count >= 5`
  (`NEW_USER_MESSAGE_LIMIT`) **or** a tracked account at least 14 days old
  (`NEW_USER_MAX_AGE_SECONDS`). Counts are incremented by the message filter,
  and exemptions are cached in-memory once confirmed. The age fallback only
  applies when `created_at` is known, so a user the bot has never recorded is
  still treated as new.
- **Reaction removals** (`new_reaction.length === 0`) and users already
  actioned this session.

So enforcement only ever targets new accounts that are not whitelisted, owners,
or admins. Elevated users have no moderation immunity.
The dual condition (Option B, 2026-09-13) exists because ~1,500 long-time
members have zero indexed group messages; without the age fallback they would
stay classified as new forever.

## Enforcement methods

Both methods **kick** (ban + immediate unban — the Bot API's only way to
remove a member; rejoin stays allowed):

1. **Profile match.** `getChat` bio / personal-channel title is tested against
   built-in patterns plus DB patterns managed by `/addspamreact` etc. On match
   the user is kicked and a fun message is posted.
2. **Velocity.** 3 reactions within 60 seconds (`VELOCITY_REACTION_LIMIT` /
   `VELOCITY_WINDOW_MS`) triggers a kick. The tracker is keyed `userId:chatId`
   and cleared on action.

The `users` DB record is never deleted. Both detection methods use in-memory
state, so a restart clears the short window.

## Kicks restored

As of 2026-09-14 the bot had zero `banChatMember`/`unbanChatMember` calls and
jailed reaction spammers instead. On 2026-12-06 that was reverted by owner
request: reaction spam is removed from the group again, with the original fun
messages ("Be gone thot!", the virginity line, shadow realm, etc.). Identity
blocks are still jailed (see `identity-blocks.md`); no other ban/kick paths
were added.

## History note

"Established" previously meant account age ≥ 14 days (`users.created_at`), then
briefly message count only. A `users.message_count` column was added to back
this; the older `user_message_counts` table had been dropped in migration 002.
Migration 005 backfills the counter from the explorer message index
(`INDEXER_DB_PATH`), grouping messages by the author's resolved user id
(`messages.author_user_id`, falling back to `user_id`) — never by display name.
`author_user_id` is populated on ~98% of indexed messages.

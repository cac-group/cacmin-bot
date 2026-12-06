# Restrictions and Violation Responses

Applies to `src/services/restrictionService.ts`, `src/handlers/restrictions.ts`,
`src/utils/restrictionLabels.ts`, and `src/utils/autoDelete.ts`.

## Violation response dedupe

When a restriction is violated, `sendTrackedViolationResponse` posts a notice
and records it under a dedupe key. The key is **class-based**:
`restriction:<type-or-penalty>` (e.g. `restriction:no_specific_gif`,
`restriction:immediate_jail`, `restriction:mute`, `restriction:auto_jail`).

The previous notice for the same class is deleted before the new one is sent,
so a user never sees two of the same notice. The key must not include the
message text: notices vary by violation count ("1/5" vs "2/5"), and an
earlier build keyed on the full text, which produced back-to-back duplicates
(the bug this doc records). `violationResponseKey()` returns the stable key.

## Labels

Stored identifiers are stable (DB rows, command parsing); only the display is
translated. `restrictionLabel()` maps them, notably `no_specific_gif` →
"banned gif". Violation notices, `/listrestrictions`, and `/addrestriction`
confirmation use the label.

## `/bangif`

Bans a specific GIF by `file_unique_id` (the animation's stable fingerprint):

- `/bangif` (reply to the GIF) — ban for that GIF's author.
- `/bangif <gif_id>` (reply) — ban the given id for that author.
- `/bangif <@username|userId> <gif_id>` — ban for a named user.
- `/bangif -g [gif_id]` — ban globally (all users).

Per-user bans add a `no_specific_gif` user restriction; `-g` inserts a
`no_specific_gif` global restriction. Owners/admins are immune to per-user bans.
`/getgifid` still retrieves an id by reply if needed.

Global restrictions are idempotent: migration 006 normalizes
`restricted_action` (NULL → ''), collapses duplicates, and adds a unique index
on `(restriction, restricted_action)`, so every global-restriction write upserts
and refreshes `created_by`/`created_at` when the same action is re-added.
Re-banning the same GIF globally never stacks rows.

Migration 019 adds `global_restrictions.created_by`. `/viewactions` renders the
friendly `restrictionLabel()`, the stored action, the creation time, and the
admin (username and id); pre-019 rows show "unknown (added before audit)".
Admins get one Remove button per row. `/removeaction <type> [action]` deletes a
single action when `[action]` is supplied; `/removeaction <type>` keeps the
historical remove-all-of-type behavior, and `/removeaction` with no arguments
shows the same button list.

User restrictions are idempotent too: migration 007 adds a unique index on
`(user_id, restriction, restricted_action)` (deduping existing rows, keeping the
most recent). `addUserRestriction` upserts, so re-adding the same restriction
updates its severity/expiry/config instead of appending. Distinct actions of the
same type (e.g. two different `regex_block` patterns) remain separate rows.
`/listrestrictions` shows one Remove button per row; the command itself is
admin-only.

## Upsert policy

Idempotent config/state writes upsert on their natural key
(`user_rate_limits`, `user_aliases`, `system_state`, `global_restrictions`,
`user_restrictions`, `spam_patterns`, `identity_block_patterns`,
`shared_account_permissions`, `giveaway_claims`, `user_balances`). Append-only
audit tables are deliberately
plain `INSERT` and must stay that way: `transactions`, `violations`,
`jail_events`, `price_history`, `duels`, `giveaway_claims` claim rows (the
ledger/audit trail is not deduplicated).

## Severity and auto-jail

`user_restrictions.severity` is `delete` (default), `mute`, or `jail`. Repeated
violations within 60 minutes trigger auto-jail after `violationThreshold`
(default 5). All penalties are temporary (mute/jail) — the bot never bans.

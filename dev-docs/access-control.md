# Access control and management UI

Applies to `src/middleware/index.ts`, `src/utils/roles.ts`,
`src/handlers/{actions,blacklist,restrictions,callbacks}.ts`,
`src/commands/{moderation,jail,rateLimit,sharedAccounts}.ts`, and
`src/commands/helpTree.ts`.

## Role model

| Role | Intended use | Admin command access |
|---|---|---|
| `owner` | Full system control, treasury operations, destructive maintenance | Every command |
| `admin` | Moderation, restrictions, lists, rate limits, deposit recovery | `adminOrHigher` commands |
| `elevated` | Trusted user; shared-account creation only | **None** |
| `pleb` | Default user | User-facing commands only |

`elevated` is **not** a junior admin. It has no moderation, jail, restriction,
list, role, statistics, or system-view commands. Its only gated command is
`/createshared`, which creates a shared wallet it administers; it does not grant
moderation power. `adminOrHigher` accepts only `admin`/`owner` (or configured
`ADMIN_ID`/`OWNER_ID`). `elevatedOrHigher` is used only by `/createshared`.

`elevated` also has **no automated-moderation exemption**: it is subject to
global restrictions, the flood limiter, and reaction-spam detection. Only
`whitelist = 1`, owners, and admins skip those paths.

The menu and help tree follow the same rule: `elevated` sees the shared-account
category and user commands, never the Moderation, Lists, Roles, or Statistics
categories.

## Command access

| Domain | Commands | Gate |
|---|---|---|
| View whitelist/actions, jails, own status | `/viewwhitelist`, `/viewactions`, `/jails`, `/mystatus`, `/violations`, `/ratelimit` | Public |
| Wallet, deposits, send/withdraw, games, giveaways, bail | User-facing command set | Public; financial locks still apply |
| Shared accounts | `/createshared` | `elevated+` |
| Shared accounts | `/listshared` | `admin+` |
| Shared account operations | create/delete/grant/revoke/update/send/deposit/info/history | Account-level permission checks |
| Moderation | `/jail`, `/unjail`, `/warn`, `/viewmutes`, `/mutes`, `/unmute`, `/jailstats` | `admin+` |
| Restrictions | `/addrestriction`, `/listrestrictions`, `/removerestriction`, `/clearrestrictions`, `/bangif`, `/getgifid`, `/regexhelp` | `admin+` |
| Global restrictions | `/addaction`, `/removeaction` | `admin+` |
| Lists | `/addwhitelist`, `/removewhitelist` | `admin+` |
| Rate limits | `/setratelimit`, `/clearratelimit`, `/resetratelimit`, `/listratelimits` | `admin+` |
| Patterns | `/listspamreacts`, `/spamreacthelp`, `/listidentityblocks`, `/identityblockhelp` | `admin+` |
| Patterns | add/remove/test spam and identity patterns | `owner` |
| Roles | `/elevate`, `/revoke`, `/listadmins` | `admin+` |
| Roles | `/makeadmin`, `/grantowner`, `/setowner` | `owner` (or config-gated) |
| Treasury/ops | `/treasurybalance`, `/contributetreasury`, `/processdeposit` | `admin+` |
| Owner ops | `/stats`, `/walletstats`, `/reconcile`, `/adjustbalance`, treasury withdrawals, `/clearviolations`, `/crawlidentities` | `owner` |

## State/action UI coverage

State-bearing moderation surfaces now have a view and a mutation path from the
chat UI. Buttons re-check the same role as the command that opened them.

| State / action | View | Mutate |
|---|---|---|
| Global restrictions | `/viewactions` (friendly label, action, creator, time) | `/removeaction` with one button per row, or `/removeaction <type> [action]` |
| User restrictions | `/listrestrictions <user>` | One Remove button per restriction; `/removerestriction`, `/clearrestrictions` |
| Whitelist | `/viewwhitelist`, `/menu` → Lists | One Remove button per entry; `/addwhitelist`, `/removewhitelist` |
| Active mutes and jails | `/viewmutes` (`/mutes`), `/jails`, `/jailstats` | One Unmute/Release button per user; `/unmute`, `/unjail` |
| Rate-limit config and mutes | `/listratelimits` | Reset usage / Clear config buttons; `/resetratelimit`, `/clearratelimit` |
| Spam patterns | `/listspamreacts` | Remove button per pattern (owner); `/removespamreact` |
| Identity blocks | `/listidentityblocks` | Remove button per pattern (owner); `/removeidentityblock` |
| Roles | `/menu` → Roles, `/listadmins` | Make Admin / Elevate / Revoke buttons, or commands |
| Giveaways / duels | `/giveaway`, `/cancelgiveaway`, `/duel*` | Claim, cancel, accept, reject buttons |

`/unmute` is the full escape hatch for automation: it clears every
`user_rate_limit_mutes` kind (`rate_limit`, `flood`, `jail`, `reaction_spam`,
`identity_block`, `restriction`, `duel`, `cooldown`), clears rate-limit usage,
clears `users.muted_until`, closes open `jailings` with an `unjailed` audit
event, and removes the frozen `user_rejoin_cooldowns` remainder before restoring
captured chat permissions. It only touches Telegram when the bot owns mute state
(a stored binding, `users.muted_until`, or an open jailing), so a human-applied
restriction is never widened. The database is cleared even if the Telegram
restore fails; the admin is told when permissions could not be restored.
Open jailings are closed without recording a payment, so `/unmute` waives any
unpaid bail; an `unjailed` audit event with `source: "unmute"` records it.
`/resetratelimit` and `/clearratelimit` additionally force-release a live
rate-limit mute immediately instead of waiting for its Telegram `until_date`.

### Remaining command-first inputs

These are parameterised one-shot operations where a button adds no state
management; their resulting state is still visible and reversible elsewhere:

- `/warn` needs a target and reason.
- `/setratelimit` needs a base character count.
- `/processdeposit` needs a transaction hash and optional target.
- `/crawlidentities` needs a count or reset.
- `/addidentityblock` needs a pattern and field.
- Shared-account member management needs an account, user, level, and optional
  spend limit; the account list and membership are visible through
  `/myshared`/`/sharedinfo`.

## Provenance

`global_restrictions.created_by` (migration 019) records the admin who added a
global action. Existing pre-019 rows have `NULL` and render as "unknown (added
before audit)". New writes from `/addaction`, the interactive add-action flow,
and `/bangif -g` store the actor.

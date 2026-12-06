# Dev Docs

Living project documentation. Code is ground truth; these docs record knowledge
that has no home beside the code.

## Documents

- [architecture.md](architecture.md) — the process shape: boot sequence, module
  map, the two-DB model, and the live-writer indexer role.
- [multi-token.md](multi-token.md) — JUNO + CAC ledger model, per-network
  deposit watermarks, and the gRPC-only Polkachu Osmosis transport.
- [operations.md](operations.md) — running state, systemd units, install/update
  flow, paths, and known hazards.
- [configuration.md](configuration.md) — `src/config.ts` is the single source of
  truth for tunable values; group map, the "no local tuning constants" rule, and
  mock gotchas.
- [message-filtering.md](message-filtering.md) — how the group message filter
  enforces flood/rate limits and restrictions, and how bot responses are
  deduplicated under concurrent updates.
- [reaction-spam.md](reaction-spam.md) — who reaction spam detection targets and
  how it enforces.
- [identity-blocks.md](identity-blocks.md) — name/username block matching and its
  temporary jail.
- [restrictions.md](restrictions.md) — violation-response dedupe, restriction
  labels, and `/bangif`.
- [rejoin-cooldown.md](rejoin-cooldown.md) — leave/rejoin mute pause semantics,
  bail-flow buy-out, and the read-only membership event log for chat explorer /
  CAC museum.
- [user-identity.md](user-identity.md) — userId-as-sole-key policy, persistence
  guarantees, and the remaining display-name-keyed surfaces.
- [interactive-menus.md](interactive-menus.md) — the one-message rule, callback
  answering, entry points, permission model, and removed dead menu code.
- [access-control.md](access-control.md) — role matrix, elevated's no-admin
  policy, and the state/action UI coverage table.
- [chat-explorer-integration.md](chat-explorer-integration.md) — the co-dependency
  with `telegram-chat-explorer`: config contract, the tables this bot writes, the
  embedding hand-off, and the cross-repo change protocol.
- [database-audit-2026-09-28.md](database-audit-2026-09-28.md) — read-only prod DB
  audit plus a verification pass: confirmed findings, corrections, mixed-unit
  `bail_amount` columns, indexer reaction FK orphans, and legacy tables.

## Logs

- [logs/2026-09-10.md](logs/2026-09-10.md) — ongoing work log, newest entry last.
- [logs/2026-09-12.md](logs/2026-09-12.md) — reaction spam tightening + flood limiter.
- [logs/2026-09-28.md](logs/2026-09-28.md) — database audit and verification pass.
- [logs/2026-10-02.md](logs/2026-10-02.md) — centralize tunable constants into `config.ts`.
- [logs/2026-10-03.md](logs/2026-10-03.md) — fix rate-limit muting (`ctx.telegram`
  vs `bot.telegram`) and error-metadata logging.
- [logs/2026-10-05.md](logs/2026-10-05.md) — `/help` cleanup; fines consolidated
  into a fixed 69.420 JUNO bail; admin/owner reserve-funded bail; fine config dropped.
- [logs/2026-10-06.md](logs/2026-10-06.md) — decode deposit memos with cosmjs
  instead of byte scanning.
- [logs/2026-10-09.md](logs/2026-10-09.md) — leave/rejoin cooldown (pause +
  bail-flow buy-out) and membership join/leave event log.
- [logs/2026-10-30.md](logs/2026-10-30.md) — denom-aware ledger, CAC on
  Osmosis over the Polkachu gRPC endpoint, and token-aware wallet commands.
- [logs/2026-10-31.md](logs/2026-10-31.md) — Juno moved to the shared gRPC
  client; REST/RPC paths removed.
- [logs/2026-11-01.md](logs/2026-11-01.md) — v5.0.0 release, production
  deployment, and the OSMO gas prerequisite for CAC withdrawals.
- [logs/2026-11-14.md](logs/2026-11-14.md) — global-action provenance and
  management UI, elevated role audit, active-mute unmute path.

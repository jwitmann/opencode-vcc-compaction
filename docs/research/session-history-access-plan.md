# Host session-history access — adoption plan

**Status: planning note (2026-12-22). No implementation.** As of the
checked host tree, a shipped OpenCode plugin cannot read a session's full
message history through plugin context. This note records what exists,
what a future host API should provide, how it maps onto this plugin,
and the gates to pass before adopting it.

## What exists today (verified 2026-12-22)

- Running host: `opencode 2.6.6`; local checkout `~/opencode` at
  `dev` commit `556b6e0a61` (OpenCode `v2.6.7` tag was also checked).
- Plugin `ctx.session` (`packages/plugin/src/effect/session.ts:242-262`)
  exposes `context` from the session API, where
  `SessionContextOutput = ReadonlyArray<SessionMessage.Info>` is the
  **active** context after the latest compaction
  (`packages/client/src/effect/api/api.ts:295-297`; HTTP docs:
  `packages/core/src/plugin/skill/opencode/api/session/context.md`).
  This plugin already uses `ctx.session.context` only for the
  latest-row fork boundary proof (`boundaryBeyondSnapshot` in
  `index.ts`).
- The full session log exists over the server API:
  `GET /api/session/{sessionID}/message` (paginated; type filter;
  `api/session/message.md`), and `session.messages` is used internally
  by core plugins. Plugin context does **not** expose message listing:
  `SessionDomain` picks `context` but not `message`/`messages`.
- The host itself marks plugin history reads as planned:
  `packages/core/src/plugin/persistent.ts:87` says core reaches into
  its session service "until plugins can read history (planned with
  this hack's replacement)." Upstream branches
  `plugin-session-messages`, `session-history-api`, and
  `session-history-tools` exist but are unmerged and are not a contract.

## Why we care

1. **Fork seeding proof.** The default latest-row fork proof currently
   depends on the parent snapshot plus `ctx.session.context` timing
   evidence. When the parent's pointerless checkpoint leaves no
   active-proven entries, it fails closed as `untrusted` (recorded in
   `fork-namespace-live-verdict.md`, v2.6.6 re-validation). Direct
   history reads could prove the active branch from host rows without
   relying on snapshot-write timing.
2. **Recall/search beyond the shadow snapshot.** `/vcc-recall`,
   `/vcc-search`, and their model tools currently serve only the
   per-session snapshot store, bounded by retention and lost if storage
   is missing or evicted. A host history read could answer for older
   entries the snapshot no longer holds, while keeping the snapshot as
   the deterministic original-content cache.
3. **Command-path freshness.** Server commands currently resolve against
   the stored snapshot; a host read could let them report or recover
   current session state instead of only "snapshot missing/stale".

## Intended shape (when the host API lands)

- **Capability detection only.** Feature-detect the new method on
  `ctx.session`; never assume it exists. Older supported hosts
  (`peerDependencies: @opencode/plugin ^2.0.0`; live-verified 2.3.2
  2.6.4 and 2.6.6) must keep the snapshot-only path unchanged.
- **Read-only adapter seam.** Wrap the host history read in one
  accessor that returns the same message-like records the adapter
  already understands (`adapter.mjs` shape), normalizes pagination and
  caps reads, and treats errors as unavailable rather than failing the
  hook/command.
- **Snapshot stays authoritative for original text and seqs.** Host
  history may include compaction summaries, native replay windows, or
  evicted content; the durable seq namespace and stored payload contract
  do not change. No marker/format change.
- **Bounded reads.** Page/filter by session and type; cap messages and
  bytes per call; no whole-history scan on every hook/tool call.
- **Use cases in order of confidence:**
  1. fork-seeding proof and quarantine fallback (internal, same
     fail-closed rules);
  2. recall/search fallback for snapshot-missing/evicted seqs, clearly
     marked as host-history provenance;
  3. status/compaction reporting;
  4. only then consider whether snapshot retention can shrink — keep
     the snapshot store regardless.

## Adoption gates

1. Host API is in a tagged OpenCode release and documented for plugins
   (not just an unmerged branch).
2. Read-only shadow check on a live host: compare host history rows with
   the snapshot-derived view on the same session; no silent mismatch may
   change seeding or recall behavior.
3. Wiring vectors cover: missing method, pagination/caps, read failure,
   old-host fallback, and the default-latest-row fork case that
   currently quarantines.
4. Full verify suite plus an approved live run on the scratch project;
   record host + plugin versions in `docs/research/`.
5. Update `AGENTS.md`/`README.md` claims only once live evidence exists.

## Watch triggers

Re-check this note when an OpenCode release (or upstream `dev`) changes
any of:

- `SessionStep` / plugin session surface to expose `messages`/`history`;
- the `persistent.ts` history-read hack is replaced by a public API;
- the server `session.message` list operation is added to plugin
  context;
- a session-history branch merges to the main line.

Until then, keep building on the snapshot store; do not add speculative
history plumbing or dual-path code.

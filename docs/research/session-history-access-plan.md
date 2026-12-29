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

## DSH parity target

The upstream DSH port (`~/dsh-compaction-vcc`, 1.0.2) reads the
append-only session log directly (`src/session-compat.js`:
`sessionEvents` / `eventAt`). Its `recall` tool, `/recall` command, and
`search` tool scan the **whole** durable log, including content elided
or truncated by compaction:

- `searchSession` (`src/search.js`) scans every event; limits are
  `maxSearchHits` 50, `MAX_LINES_PER_HIT` 10, and the shared
  `maxRecallTokens` budget (16000).
- `recallSession` (`src/recall.js`) expands seq selections bounded by
  `MAX_RECALL_SPAN` 1000 and `MAX_RECALL_TOTAL` 6000, and projects
  message blocks losslessly (text, reasoning, tool-call arguments,
  tool-result content; media as labels).
- DSH's log has its own durable event seqs (`event.seq`); our OpenCode
  port assigns its own durable `vccSeq` / checkpoint ordinals
  (`snapshot.mjs`, snapshot v2), and both are frozen 1.x contracts.

Our current OpenCode path is snapshot-only: `snapshotMaxMessages` 50
(`SNAPSHOT_MAX_MESSAGES`) and full payloads only for the newest 20
(`SNAPSHOT_FULL_PAYLOAD_MESSAGES`). Search and recall therefore stop
at the snapshot window, and older/evicted seqs fail closed. Matching
DSH behaviour means serving recall/search from full host history once
available, while keeping the existing seq/pointer contract.

## Improvements needed for >50-message history

1. **Host-history adapter and seq alignment.**
   - Project host history rows (`Session.Message.Info` shapes: user,
     assistant, synthetic, system, skill, shell, compaction, idle,
     model/agent/location switches, native replay) into the same
     message/event shape `adapter.mjs` and `engine/recall.mjs` /
     `search.mjs` consume.
   - Preserve durable `vccSeq` and checkpoint ordinals by message
     identity. For rows older than the 50-message snapshot, reconstruct
     or persist an identity→seq index so evicted `(seq N)` pointers keep
     resolving to the same content instead of renumbering. Unseen rows
     must start above the stored high-water counters; quarantined or
     untrusted lineage stays fail-closed.
   - Prove equivalence with a read-only shadow comparison against the
     snapshot-derived view (including skipped rows and checkpoints)
     before trusting host-history numbering.
2. **Search over the whole log.**
   - Lift the 50-message ceiling: scan beyond `snapshotMaxMessages`,
     paging host reads with explicit message/byte caps and honest
     “scan budget exhausted” reporting. Keep the DSH-compatible hit,
     line, and token budgets.
   - Resolve the ReDoS exposure first (`search-hardening-options.md`):
     a 200-char regex cap and literal fast path bounded the old
     50-message corpus, not an unbounded session log. Decide RE2 /
     validator / worker deadline before full-history regex runs.
   - Do not materialize or scan full history on every hook; only on
     explicit recall/search tool or command calls, with caching/reuse
     where safe.
3. **Recall for evicted/extended history.**
   - Fall back to host history when a snapshot seq/checkpoint is
     missing or aged to a marker; return explicit expired markers only
     when host history also cannot supply the content, and label
     provenance.
   - Preserve the lossless projection contract (reasoning, raw tool
     arguments, nested tool-result content, media labels) and
     `maxRecallTokens` / selection-width bounds.
   - Keep checkpoint ordinal recovery aligned with host compaction rows
     and our stored checkpoints.
4. **Fork seeding proof.**
   - Use host history to prove the parent active branch and latest-row
     boundary directly instead of relying on `boundaryBeyondSnapshot`
     timing heuristics; this addresses the pointerless-parent
     `untrusted` fallback recorded in
     `fork-namespace-live-verdict.md`.
5. **Retention and fallback.**
   - Keep the bounded snapshot store for older hosts and as the
     deterministic write cache; revisit whether `snapshotMaxMessages` /
     `snapshotFullPayloadMessages` defaults need changing only after
     host-history parity is live. Do not grow the snapshot envelope
     just to cover >50 messages.
6. **Vectors and benchmarks.**
   - Add fixtures well past 50 messages (hundreds/thousands), covering
     search pagination/caps, evicted-seq recall from host history,
     checkpoint ordinals, old-host fallback, malformed/partial host
     rows, and injected-regex budget limits.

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
  (`peerDependencies: @opencode/plugin ^2.0.0`; live-verified on 2.3.2,
  2.6.4, and 2.6.6) must keep the snapshot-only path unchanged.
- **Read-only adapter seam.** Wrap the host history read in one
  accessor that projects host rows into the adapter/engine shapes,
  normalizes pagination and caps reads, and treats errors as
  unavailable rather than failing the hook/command.
- **Snapshot stays authoritative for durable seqs and stored payloads.**
  Host history may include compaction summaries, native replay windows,
  or evicted content; the durable seq namespace, checkpoint ordinals,
  and stored payload contract do not change. No marker/format change.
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
   old-host fallback, >50-message history, evicted-seq recall, and the
   default-latest-row fork case that currently quarantines.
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
host-history plumbing until the API exists. The >50-message fixtures,
search hardening decision, and seq-alignment design can be prepared
in isolation without a live host API.

### Dated watch check (2026-12-29): upstream `dev` pull `657986ab28..b28e98c2ef` — watch triggers still NOT fired; two flag-gated items to monitor (docs-only, no code change)

Checked owner's local `~/opencode` checkout after pull (103 commits; installed CLI still `opencode v2.6.7`):

- **Standing watch triggers unchanged:** `packages/core/src/plugin/persistent.ts` untouched; plugin `.d.ts` session surface only added `session.side.create/list/metadata` (no `messages`/`history` listing on plugin context); `packages/core/src/session/compaction.ts` touched only by mechanical `LLMRequest` → `TextRequest` type rename (`1049305235`). Snapshot store remains necessary.
- **Flag-gated `side_threads` (`7fafc0befc`, watch item — no action taken):** `/btw` side threads are created via `Session.fork(input, true)` with `info.fork.sessionID` = main session, `metadata: { sideThread: true }`, and a separate `store.sideParent` lookup on `fork_session_id` (`packages/core/src/session.ts:335-385`, `session/store.ts:202-212`). Our fork detection keys on `info.fork.sessionID` (`index.ts:355-361`), so if `side_threads` is enabled, side threads (short Q&A threads with their own compactions and a `handoff` tool) will enter our fork-seeding and parent-snapshot-fallback paths — an untested fork flavor. Side note: side thread `handoff` tool is injected via `Selection.added` mid-conversation specifically to preserve the main session's cached prompt prefix (`session/context.ts`), matching our prefix-preservation findings.
- **Flag-gated `tool_updates` (`7283250405`, watch item — no action taken):** in-place tool `add`/`remove`/`replace` on `primary` turns for models with `supportsToolUpdates`, applied by `ToolState.apply` (`session/tool-state.ts`) anchored to stored message `seq` on `preparedMessages` *after* plugin `context` hooks (`session/model-request.ts`). Hooks see ordinary messages first, but if the flag ever defaults on for a used model, inline tool-update marker rows will sit inside message history at specific `seq`s; our `adapter.mjs` mapping and `keepID` turn-boundary cut have not been tested against them.
- **Host cache warming fix (`b28e98c2ef`):** `warming.interval: "auto"` now skips models without explicit prompt-cache markers (`NoExplicitCache`), reducing surprise keep-warm pings that can skew `cache.read` accounting on non-marker routes. Note for cache A/B interpretation only; no plugin config change.
- **Owner decision (2026-12-29):** record as watch notes only — **no code changes** for us now (both features are flag-gated and installed CLI remains v2.6.7).

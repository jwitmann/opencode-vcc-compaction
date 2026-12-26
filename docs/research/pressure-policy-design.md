# Pressure policy and pre-step context management — design proposal

**Status: design proposal (2026-12-26). No implementation.** Verified against
local `opencode --version` `2.6.6` and `@opencode/plugin` `2.6.6`
(`node_modules/@opencode/plugin/package.json:4`). This document covers **only**
changes to `opencode-vcc-compaction` (this package on OpenCode). Author-facing
proposals for the DSH engine live separately in
[`dsh-compaction-vcc-upstream-proposals.md`](dsh-compaction-vcc-upstream-proposals.md);
the broader DSH-parity improvements backlog lives in
[`vcc-compaction-context-optimization-plan.md`](vcc-compaction-context-optimization-plan.md).

## Why this work exists

`dsh-compaction-vcc` manages context pressure as an active pipeline: a token
meter trigger, a model-agnostic `toolResultPruner` run before range selection,
a retained-tail budget (`retainTokens`), overflow-specific compaction on
`agent/request-finish`, and a synchronous compact-and-retry loop gated on
re-measured session tokens (`~/dsh-compaction-vcc` at `2.0.1`, `src/index.js:885-922`).

OpenCode already owns the trigger side of that pipeline, and exposes a
per-request `context` hook that DSH does not give its compaction plugin. The
question for this package is therefore not "rebuild DSH's loop on OpenCode,"
but which pieces map cleanly, which OpenCode already does better natively, and
which pieces do not translate.

## What OpenCode already provides natively

- Automatic compaction trigger and retention policy in
  `ConfigCompaction.Info` (`node_modules/@opencode/schema/dist/config/compaction.d.ts`):
  `auto` (boolean), `background` (boolean), `keep.tokens` (integer tail-token
  budget), and `buffer` (integer tokens or a `"20%"` percent string — reserve
  below the context limit, the OpenCode analogue of `1 - thresholdRatio`).
- Native idle / background compaction: `compaction.background` plus the
  experimental `idle_compaction` flag
  (`node_modules/@opencode/schema/dist/config/flag.d.ts:26`, default off;
  prepares a summary for idle sessions with at least 200k input tokens before
  the prompt cache expires and uses it on a cold resume).
- Compaction hook integration: host-initiated compactions (manual, automatic,
  or overflow-driven) invoke our `compaction` session hook
  (`index.ts:808`). When we set `event.result`, the host skips the model
  summary request and replays `result.summary` plus `result.native`
  (`node_modules/@opencode/plugin/dist/effect/session.d.ts:50-55`).
  So pressure-triggered VCC checkpoints already work without this package
  triggering the cut itself.

## Verified OpenCode capability map (host 2.6.6)

All paths below are relative to `node_modules/`.

| Capability | Verified contract | Limitation / consequence |
|---|---|---|
| Pre-step request messages | `SessionContext` extends `SessionRequest` (`@opencode/plugin/dist/effect/session.d.ts:22-43`): mutable `messages: Array<SessionRequestMessage>`, `model: Model.Ref`. Hooked at `index.ts:798`. | `SessionContext` hook doc comments live in `session.d.ts`; edits apply to the outgoing request projection, not durable stored history. |
| Durable context read | `ctx.session.context({ sessionID })` is Picked onto `SessionDomain` (`session.d.ts:235`); returns `ReadonlyArray<SessionMessage.Info>` (`@opencode/client/dist/effect/api/api.d.ts:323`). | Returns stored session messages (`SessionMessage.Info`), distinct from `SessionRequestMessage` hook shape. |
| Programmatic compaction | `ctx.session.compact({ sessionID, id?, delivery? })` (`api/api.d.ts:296-301`). | **Inbox-queued**: returns `SessionInbox.Compaction`, not a compaction result. Client error union includes `ConflictError` (`@opencode/client/dist/effect/generated/client.d.ts:3342`). |
| Exact host pressure meter | Internal `SessionContextUsage.Window` exposes `measured`, `limit`, `compactionTrigger`, `reserve` (`@opencode/schema/dist/session-context-usage.d.ts:5-11`). | RPC `contextUsage` is on `ExperimentalSessionApi` (`api/api.d.ts:1879`, return shape at `generated/client.d.ts:323`), **not** Picked onto plugin `ctx.session` (`SessionDomain` only Picks `"wait"` and `"instructions"` from `ExperimentalSessionApi`, `session.d.ts:235`). |
| Model context window | `Model.Info.limit.context` (`@opencode/schema/dist/model.d.ts:600`), via `ctx.model` inventory (`ModelEditor.get(providerID, modelID)` in `@opencode/plugin/dist/effect/model.d.ts`). | `event.model` is a `Model.Ref`, so the limit is resolved via a lookup, not read directly off the hook event. |
| Idle lifecycle seam | `experimental.idle` hook (`SessionHooks["experimental.idle"]`, `session.d.ts:175-229`): runs when the session finishes model work with no pending input, just before idle. | Documented not to run after interruption, failure, or control-only work such as a manual compaction (`session.d.ts:183`). |
| Event stream | `ctx.event.subscribe` returns an Effect `Stream` (`@opencode/plugin/dist/effect/event.d.ts:1-8`); client events include `session.compaction.started` / `ended` / `failed` (`generated/client.d.ts:609,649,689`). | Background stream consumer must be scoped and torn down cleanly. |
| Structured tool error | `ToolResult` parts (`type: "tool-result"`, `result.type` in `"json" \| "text" \| "error" \| "content"`) (`@opencode/ai/dist/schema/messages.d.ts:521-538`). | Structured `result.type === "error"` is exact — no text sniffing needed to distinguish failures from successes. |

## Feasibility summary

- **Pressure threshold trigger:** mostly native (`compaction.auto`,
  `compaction.buffer`). Do not duplicate it with a competing plugin trigger.
- **Plugin-side token measurement:** yes — estimate deterministically from
  `event.messages` with `countTokens` from `engine/tokenize.mjs:156`, or combine
  with stored-message reads. No dependency on the unexposed `contextUsage` RPC.
- **Synchronous compact → re-measure → retry loop before a step:** **not
  replicable verbatim.** `session.compact` enqueues inbox work and can conflict
  with a running session. Never call it inside `context`.
- **Tool-result pruning before pressure cuts:** yes, and cleaner than DSH's
  durable surface rewrite — prune the per-request `context` projection only,
  leaving stored messages and recall originals untouched. DSH's pruner shadows
  original seqs so surface `-> result M` pointers recall pruned replacements;
  a context-only pruner avoids that problem entirely here.
- **Overflow recovery retain-1-turn:** leave to the host's overflow compaction
  path; our `compaction` hook supplies the summary.

## Proposed architecture (phased, stock behavior unchanged)

### P0 — Document native pressure configuration alignment (docs only)

Add a README section showing recommended host config alongside this plugin,
without changing plugin code:

- `compaction: { auto: true, buffer: "20%", keep: { tokens: <budget> } }`
  (exact `buffer`/`keep.tokens` examples labeled illustrative, not tuned
  defaults).
- Explicitly state that when `compaction.auto` is on, host pressure and
  overflow cuts already run through `opencode-vcc-compaction`'s `compaction`
  hook, so a second plugin-owned pressure trigger is unnecessary by default.

### P1 — Token-budgeted keep tail and window-scaled checkpoint cap (pure adapter work)

Both live in `adapter.mjs` / `index.ts` — never edit the verbatim engine in
`engine/` for these knobs.

1. **Optional `keepTokens` (default unset / `0` = legacy behavior):**
   - Current `DEFAULT_PLUGIN_CONFIG.keepMessages` is `6` (`adapter.mjs:102`)
     and `pickKeepID(messages, keepMessages, snapBound)` (`adapter.mjs:394`)
     chooses the cut positionally. `keepID` must remain a real message id in
     `event.messages` with the host splitting at that id, and retained tool
     results must stay with their calls (`adapter.mjs:33-38`).
   - When `keepTokens > 0`, walk backward from the newest message summing
     `estimateEntryTokens` (`engine/tokenize.mjs:167`) of projected text until
     `keepTokens` would be exceeded, then apply the existing tool-pair /
     `protectedTailEntries` snap logic so the boundary never orphans a tool
     result or breaks `isValidCompactionOutcome` (`adapter.mjs:528`).
   - Pathological floor: always retain at least the newest message (and its
     required tool-pair companions); if even the newest turn exceeds
     `keepTokens`, exceed the budget rather than dropping the turn or
     producing an invalid `keepID`.
   - Wire `keepTokens` through `buildConfig` (`adapter.mjs:425`, positive-finite
     number guard like `num`, plus explicit `0` disable) and `configHash`.
2. **Window-scaled checkpoint cap (`maxTokens` resolution):**
   - `DEFAULT_PLUGIN_CONFIG.maxTokens` is a fixed `8192` (`adapter.mjs:69`).
     Add an optional plugin option `maxTokensRatio` (default unset). In
     `index.ts` — where `event.model` and `ctx.model` inventory are available —
     resolve `limit.context` (`Model.Info`) and pass a computed `maxTokens`
     override into the config passed to `compileCompaction`.
   - Keep `buildConfig` and the compile path pure: do host/model lookups in
     `index.ts` before calling `buildConfig` / `compileCompaction`, and guard
     unknown or missing `limit.context` by falling back to configured
     `maxTokens`. Resolved `maxTokens` participates in `configHash`.

Both default off so stock compiled output is byte-identical.

### P2 — Non-destructive context-only tool-result pruner (opt-in, default off)

Goal: lower per-request prompt tokens on pressure without rewriting durable
session history or losing recallability of full tool outputs.

**New pure function** in `adapter.mjs` (e.g. `pruneContextMessages(messages, opts)`),
invoked from the existing `context` hook in `index.ts` only when enabled:

- **Option knobs (all resolved in `buildConfig` with strict type guards):**
  - `contextPrune` (boolean, default `false`; explicit `true` required).
  - `contextPruneThresholdRatio` (number in `(0, 1)`, e.g. `0.6` when set —
    pruner is a no-op until estimated request tokens exceed
    `ratio * limit.context`).
  - `contextPruneTokens` (positive integer, e.g. threshold for individual
    `text` result values to qualify for pruning).
  - `contextPruneHeadTokens` / `contextPruneTailTokens` (positive integers for
    the retained head and tail).
  - `contextPruneErrorTokens` (larger threshold for `result.type === "error"`,
    or exempt `0` semantics documented explicitly — default: errors use a
    separate larger threshold and are never collapsed below their stack head).
  - `contextPruneKeepTail` (non-negative integer: number of newest tool-result
    messages never pruned, default matching `keepMessages` intent).

- **Scope and content handling (v1 deliberately narrow):**
  - Operate on `role: "tool"` messages and their `content` parts with
    `type === "tool-result"`. Never remove a `tool-result` part, reorder
    messages, or change message/part ids — call→result pairing and provider
    replay stay intact.
  - Prune only `part.result.type === "text"` string values (and plain-string
    shapes defensively after checking typeof). Leave `"json"`, `"content"`
    (media/file blocks), and unknown `result` variants untouched in v1 so
    structured payloads and multimodal parts never get mangled.
  - Emit a deterministic head+tail slice with a fixed marker, e.g.
    `"\n\n[... context-only tool output pruned; original in session history ...]\n\n"`,
    sized in tokens via `countTokens` / `truncateTokens`
    (`engine/tokenize.mjs:156,191`) without splitting surrogate pairs.

- **Ordering invariant with snapshots (critical):**
  - In `index.ts` (`context` hook registration at `index.ts:798`), run the
    snapshot `remember(sessionID, event.messages)` **before** mutating
    `event.messages` (or mutate only a shallow-copied array and pass that copy
    back to `event.messages`, leaving the original array reference untouched
    for `remember`). Snapshot storage must never ingest pruned copies, or
    `/vcc-recall` would recall truncated text as if it were the original.
  - Decide and pin whether context pruning respects the effective
    `/vcc-compaction off` switch (`resolveCompactionSwitch`, `index.ts:192`).
    Recommended: respect it, so switching off this plugin also stops all
    per-request message rewriting for that session and its children.

- **Prompt-cache stability (monotonic determinism):**
  - The pruned replacement must be a pure function of `(tool call/result id,
    original result text)` and static options — never of current step index,
    remaining budget, or current message position.
  - Consequence: once a given tool result is pruned at step N, it renders to
    the exact same string at steps N+1, N+2, …, and the protected-tail cutoff
    only advances forward over time, so already-pruned older prefixes do not
    oscillate back to unpruned text. (Items in the protected tail that later
    age out of the tail get pruned once at that step and stay pruned — a
    single one-way transition per message, just like DSH's surface prune.)
  - Deterministic failure behavior: fail open (catch per part; malformed
    shapes return unmodified; the whole hook never throws and never sets
    `event.result`).

## Explicit non-goals (not in P0–P2)

- **No synchronous `context`-hook `session.compact` loop.** Enqueueing inbox
  compactions mid-step is `ConflictError`-prone and cannot produce DSH's
  synchronous compact/re-measure guarantee.
- **No P3 proactive idle auto-compaction in this proposal.** If native
  `buffer` + `auto` (and optionally host `idle_compaction`) ever prove
  insufficient in a measured session, a separate proposal can evaluate
  `experimental.idle`-triggered `ctx.session.compact` with an in-flight latch
  reset on `session.compaction.ended` / `session.compaction.failed` via
  `ctx.event.subscribe` — but that is out of scope here.
- **No changes to `native.messages` replay window shape, checkpoint marker
  (`[opencode-vcc-compaction ...]`), package name, `snapshot.mjs` storage
  format, or `engine/` files.** All are persisted or verbatim-port contracts.
- **No touching `examples/` with Brain state or running live sessions** without
  explicit owner approval, an explicit `--model`, and cwd `examples/`.

## Test and verification plan

Per `AGENTS.md` and the framework testing rules (new behavior needs a test
that fails before the change and passes after):

1. **`selftest.mjs` unit vectors (P1):**
   - Unset `keepTokens` produces byte-identical compiled output to current
     goldens (stock default invariant).
   - `keepTokens` cut lands on a pair-balanced boundary (never between a tool
     call and its tool result), always yields a valid `keepID` present in
     `messages`, passes `isValidCompactionOutcome`, and is deterministic
     across double runs.
   - Oversized single-turn fallback retains the newest turn and stays valid;
     `configHash` changes when `maxTokens` override changes.
2. **`selftest.mjs` unit vectors (P2 pure pruner):**
   - Below pressure threshold or when `contextPrune` is false: returns the
     exact input messages unchanged (byte-identity / deep-equal check).
   - `result.type === "error"` uses its error budget; `json` and `content`
     result types pass through untouched; tail `contextPruneKeepTail` results
     untouched; tool-result parts and message ids never dropped or reordered.
   - Monotonic idempotence vector: pruning the output of a previous prune
     yields the same bytes as the first prune for the same retained-tail
     positions, and re-pruning an already-pruned prefix keeps identical bytes
     across simulated forward tail advancement.
   - Malformed `content` / null parts / non-string `result.value` fail open
     without throwing.
3. **`wiring-selftest.mjs` (`npm run test:wiring`):**
   - `context` hook ordering: snapshot `remember` captures full original tool
     text while outgoing `event.messages` contains the pruned text.
   - Effective `/vcc-compaction off` switch disables context pruning for the
     session; default config leaves `event.messages` reference/contents
     unmodified.
4. **Gates and live checks:**
   - Offline gates before done: `npm run typecheck`, `npm run lint`,
     `npm run test`, `npm run test:wiring` (and `npm run lint:md` for docs).
   - Live compaction verification (only with explicit owner approval and
     `--model`, cwd `examples/`): run with pressure config in
     `examples/opencode.jsonc`, assert checkpoint `keepID` boundary and
     unchanged recall of pruned tool outputs, and record `opencodeVersion` +
     `pluginVersion` with the evidence verdict in `docs/research/`.

## Open questions for the owner before implementation

1. Phase scope: land **P0 + P1 only** first (config docs + pure token-budgeted
   keep tail / window-scaled cap, smallest blast radius) and treat P2 as a
   follow-up decision, or plan P0–P2 together?
2. For P2 v1, is restricting pruning to `result.type === "text"` (leaving JSON
   and multimodal `content` results untouched) acceptable?
3. Confirm context pruning should follow the effective `/vcc-compaction off`
   session switch (recommended) rather than an independent switch.

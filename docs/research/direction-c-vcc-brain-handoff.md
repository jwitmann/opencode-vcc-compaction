# Handoff to VCC Brain: Direction C — reversible elastic working views on OpenCode

**Status:** **DELEGATED to VCC Brain (owner decision 2027-01-01).** Owned and
tracked from here by VCC Brain; no open Direction C work remains on the
`opencode-vcc-compaction` side beyond what this handoff requests. Handoff brief
for a future VCC Brain session. Authored 2027-01-01 in
`opencode-vcc-compaction` (`main` at `v1.8.2`, commit `eec986f`; host behavior
references verified through OpenCode `2.7.0` at `6208e25094`). No code or config
changes are requested or implied in this repo.
**Intended home after review:** `~/operator-memory/docs/dev/` (alongside
`context-optimization-plan.md`), with any accepted experiment recorded per Brain's
own `decisions.md` / `follow-ups.md` conventions.

## 1. The ask, in one paragraph

Investigate **Direction C — reversible elastic working views (`raw` / `abstract` /
`drop`) and economics-aware paging** as an **opt-in, default-off policy variant
inside VCC Brain's existing OpenCode `context` hook TRIM**, plus an offline
counterfactual policy-sweep harness. Do **not** put per-request working-view
shaping into `opencode-vcc-compaction` (its `context` hook deliberately never
rewrites outgoing request messages). Every live run requires explicit owner
approval, an explicit `--model`, and pre-registered thresholds before spend.

## 2. Why this belongs to VCC Brain (and why OpenCode)

- **Coexistence with `opencode-vcc-compaction` already exists and is shipped
  inside VCC Brain** (verified first-hand 2027-01-01 in `~/operator-memory`):
  - `packages/opencode-v2/src/provider-detect.ts` (`detectExternalCompactionProvider`)
    detects this engine by exact plugin id `opencode-vcc-compaction`, package
    source target, or recall tool names (`vcc_recall`/`vcc_search` and hyphenated
    variants).
  - `packages/opencode-v2/src/index.ts` calls `maybeStandDownForExternalProvider()`
    at `context`-hook entry; `compaction.ts` / `runtime.ts`
    (`shouldSuppressCompactionRequest`) stand down Brain's `compaction`-hook
    prompt shaping, anchor tool, and ratio/hard-cap compaction requests while
    keeping TRIM, `compactOnComplete` (`task-complete`), and
    `vcc-brain-read_omitted` on. Contract doc:
    `.vcc-brain-shared/specs/reference/coexistence.md`.
  - Therefore a Brain session picking up Direction C **builds inside Brain's
    existing coexistence-aware path** — there is no cross-repo detection or
    handshake work to build. `opencode-vcc-compaction` needs no changes: its
    compaction hook never edits `event.messages`, and its snapshot store reads
    unmodified messages.
- **OpenCode is mechanically the best host for elastic experiments.** In the SOTA
  survey's seam matrix (`lossless-context-directions-harness-fit.md` §8):
  - OpenCode's `context` hook (`event.messages` mutable per request) edits the
    outgoing model request **ephemerally**, with zero durable session-log
    mutations — you can flip policies freely across steps or replay trajectories.
  - On DSH the equivalent lever is a durable `surfaceOp` replacement that appends
    log events and advances `replaceGeneration`, churning log size on repeated
    flips. (DSH's compensating advantage is auditability; see §5's ledger rule.)
- **Direction C adds what Brain's current TRIM does not yet do.** Brain's existing
  OpenCode TRIM is already a monotonic `raw → abstract` transition for non-error
  tool outputs (with an omission notice and `vcc-brain-read_omitted` recovery).
  Direction C (ACE / Penro style, survey §5) adds:
  1. **Elasticity:** per-step reassignment — a previously trimmed item can return
     to verbatim `raw` *without waiting for the model to call a recall tool*.
  2. **Completed-episode scoping:** elide completed tool episodes (including tool
     *inputs*, which current TRIM deliberately leaves untouched) behind compact
     handles once the episode closes, rather than purely slot-age thresholds.
  3. **Counterfactual policy sweeps:** A/B hundreds of `raw/abstract/drop`
     assignment rules offline over one recorded trajectory using ephemeral
     `context` projections.
- **Plug into Brain's existing module split, not a parallel plugin path.**
  Verified in `packages/opencode-v2/src/context.ts`: it is a thin host adapter
  delegating pure logic to `@jwitmann/vcc-brain-core/context/*` (`trim.ts`
  `planTrimBatched`, `triggers.ts` `evaluateTrigger`/`exceedsThresholds`,
  `tokens.ts`, `store.ts` `storeOmissions`, `receipts.ts` `appendReceipt`).
  Elastic assignment policy belongs in core beside `planTrimBatched`, wired in
  `context.ts` (config in `context-config.ts`). Note current TRIM only replaces
  parts when `exceedsThresholds(...)` holds and re-applies deterministically on
  every over-threshold request because hook replacements are not persisted to
  session history — Phase 0 must explicitly pre-register how hysteresis and
  `abstract → raw` re-expansion behave when entering/leaving the over-threshold
  regime (a non-flip while below threshold vs. expanding back to `raw` is a
  design choice that affects cache stability).

## 3. Prior decisions in Brain that still bind (do not silently reopen)

From `pressure-policy-design.md` §Phase 5 (`~/operator-memory/docs/dev/
context-optimization-plan.md:448-478`, `decisions.md`):

- **`WB-3` pressure-ratio scheduling under a foreign compactor was permanently
  dropped.** Direction C is **per-request view editing**, not a second
  compaction scheduler. Do not reintroduce pressure requests while
  `opencode-vcc-compaction` is installed; `task-complete` forwarding via
  `session.compact` is the sanctioned cut trigger and stays on.
- **Cache-cost gating of trims/compactions was measured and closed 2026-12-24
  ("measured and not justified").** Brain's Phase 5 measured **93.64% exact cache
  hit share** on OpenCode live steps (0.40% `surprise-confirmed` pairs). Implication
  for C: the headroom is **fewer total / uncached prompt tokens and fewer
  retrieval round-trips**, *not* fixing supposedly broken caching.
- **`compactOnComplete` is strongly net-positive** (disabling it in Phase 5
  simulation worsened prompt tokens +94.17% and uncached prefill +81.39% under
  coexistence). Keep it enabled in every experiment arm.

## 4. Evidence from this repo that constrains C's design

These come from our retention/payload-elision program (all closed; full verdicts
in `docs/research/`). Direction C is *not* identical to what failed here — but it
will inherit the same failure modes if it ignores them:

- **Cross-cut checkpoint prefix reuse is tiny.** Consecutive VCC checkpoints share
  only ~707 leading characters before a volatile header (`adapter.mjs:805`), and
  our offline Penro study measured cross-cut LCP around ~2%
  (`penro-loop-concept-borrows.md`). Rewriting early messages or summaries
  invalidates the cached suffix downstream. Under high baseline cache hit (§3),
  **unstable per-step flipping can easily lose more in suffix re-prefill than it
  saves in trimmed tokens.** Stability/hysteresis of assigned views matters.
- **Retention ≠ elasticity: prior retention pilots failed, but for specific
  mechanism reasons.**
  - Phase 2a offline retention gate: `NULL`; Phase 2b replication:
    `PARK_PHASE_2` (candidate exceeded the 1 MB snapshot-envelope crossing gate on
    one session — `payload-retention-replication-verdict.md`).
  - Blind-designed `densityBudgetExtend` won offline `GO` (+72.19pp target
    coverage) yet live pilot #1 returned **`NO_SIGNAL`** (`density-extend-live-
    pilot-verdict.md`): 16 KB tool bodies aged out under `(slotAge+1)^-0.65` decay
    among 24 equal-size peers with **irreversible** `everAged` marking, so exact
    `vcc_recall` returned `payload aged out` in both arms. **Lesson for C:** an
    assignment that drops/trims an item must be reversible on demand without the
    model having to guess it should re-fetch, and working-view drop must never
    destroy the L0/L1 backing needed by recovery tools.
  - Payload retention in `opencode-vcc-compaction` stays parked (`PARK_PHASE_2`):
    C must do its eviction over **Brain's own request view + omission index**, not
    ask VCC to age or mutate its snapshot payloads.
- **`drop`/`abstract` trades prefill tokens for retrieval round-trips.** Our
  stock-cap live pilot of `elidePriorCheckpoints` (`stock-cap-cache-pilot.md`,
  n=3/arm, `deepseek-v4.1-flash`, host stock `8192`/`2500`) cut post-cut first-step
  uncached input by mean **−60.6%** (3/3 pairs) and session uncached input by
  **−23.1%**, with 12/12 vs 12/12 exact recall and 0 fabrications — **but quiz
  trials averaged 3.00 vs 1.67 steps** because codes were no longer inline and the
  model ran `vcc_search`/`vcc_recall`. Score policies on **net cache-adjusted
  cost including retrieval turns**, not checkpoint/context size alone.
- **Dollar savings are unproven on subscription/free routes.** On
  `opencode-go/deepseek-v4.1-flash` provider `cost` reported `0`. Report token and
  `cache.read` metrics as primary; only claim dollar savings with a metered key
  and catalog prices or an explicit pre-registered shadow rate table.

## 5. Integration & correctness invariants for Brain's `context` hook

Verified against host v2.7.0 (`6208e25094`); full detail in this repo's
`.vcc-brain/guides/opencode-code-mode-and-tool-updates.md` and
`docs/research/upstream-head-impact-audit.md`:

1. **Never split tool-call / tool-result pairs.** `tool` role messages on outgoing
   model requests are **id-less** (`id` undefined); their `tool-result` part
   carries `id` = tool call id, matching assistant `tool-call` parts. Group
   messages into atomic units by tool-call/result linkage before assigning
   `raw`/`abstract`/`drop`, and re-closing dropped tool *results* without their
   calls (or vice versa) will draw provider 400s or break model reasoning.
2. **Do not rewrite `<compacted-checkpoint>` summary blocks or VCC's verbatim
   kept-tail pointers.** VCC checkpoints carry durable `(seq N)` handles that
   `vcc_recall` resolves against its snapshot store. Trimming text *around* tool
   bodies is fine; corrupting checkpoint handle text or nested checkpoint
   wrappers is not. (`elidePriorCheckpoints` inner framing strip in 1.8.0 shows
   even narrow summary edits need care.)
3. **Protect active work.** Keep the active debugging loop (minimum recent turns
   / `keepRecentTurns` protection, active error results) at `raw` verbatim, as
   current Brain TRIM already protects error results and user messages.
4. **Log a shadow edit ledger on every mutation.** Ephemeral `context` edits do
   not appear in the session transcript — without a ledger, offline replay cannot
   know what the model actually saw (SOTA survey §8 trap #2). **Reuse Brain's
   existing mechanisms**, do not build a parallel subsystem:
   - omission state: extend `storeOmissions` / the existing omission store in
     `@jwitmann/vcc-brain-core/context/store` with view-state transitions, keeping
     the omission notice + `vcc-brain-read_omitted` recovery contract intact
     (remember `context.ts` also commits dedup state and prune sweeps — a later
     `abstract → raw` expansion must clean up or supersede its omission entry so
     `read_omitted` and view state never disagree);
   - receipts & cache baseline: record view-policy transitions via Brain's
     existing `TrimReceipt` (`appendReceipt`) and `captureOpenCodeCacheStepContext`
     (`packages/opencode-v2/src/cache-step.ts`, which already captures the
     post-trim outbound baseline synchronously at `context`-hook exit and pairs
     it with `session.step.ended`). Note `cache-step.ts`'s own header warning:
     OpenCode 2.7+ host normalization runs *after* the context hook, so hook-exit
     baselines are hook-observed rather than exact wire bytes.
5. **Hook message field rules on host v2.7.0:**
   - Read `providerMetadata` on hook parts/messages (host `toHook` maps internal
     `native` → `providerMetadata` after hooks run).
   - `context` hook `event.messages` are replayed model messages
     (`SessionModelRequest.replay`), not raw DB rows. Rows that emit no id-bearing
     model message (`idle`, non-completed `compaction`, empty user rows, etc.) are
     absent; `system` rows appear with row `id` (hooks passing them through must
     tolerate them).
   - On models with `capabilities.tools.updates` (Anthropic 4.8+/5.x families),
     host `ToolState.apply` appends `role: "system"` tool-catalog add/remove
     marker messages **after** `context` hooks run (`persist: false`). They never
     reach your hook input, but they sit after your edited prefix when computing
     what reaches the provider.
6. **Host full-history API is NOT needed for Direction C.** Direction C operates
   on messages already present in the outgoing request. (For contrast, perpetual
   L0 search in Direction A *is* blocked on a documented plugin history API in
   `opencode-vcc-compaction` — tracked separately in `session-history-access-
   plan.md`; that watch item does not gate C.)

## 6. Recommended phased plan for the Brain session

### Phase 0 — Offline design + counterfactual replay (zero live spend)

- Write a spec in `~/operator-memory/.vcc-brain-shared/specs/opencode-v2/`
  (or per Brain's spec conventions) defining view states (`raw` = verbatim;
  `abstract` = Brain's existing omission notice/handle; `drop` = pure handle with
  minimal preview), atomic tool-pair grouping, hysteresis/minimum-residence
  rules to prevent per-step cache thrash, and coexistence guards (§3, §5).
- Build an offline counterfactual replayer over recorded OpenCode trajectories
  (Brain already has `context-log` `cache-step` baselines with
  `prefixCommonTokensEst`, plus omission indexes and session exports). Simulate
  candidate assignment policies against plain current TRIM and TRIM-off controls.
- **Pre-registered offline gate before any live work:** require (a) lower
  simulated cache-adjusted uncached prefill *after* modeling suffix re-prefill
  from mid-history rewrites and simulated retrieval round-trips, (b) no drop of
  protected/active-window items, 100% pair closure, and (c) byte-identical
  expansion (`raw` reconstruction == original bytes) on randomized sequences.
  Stop (`PARK`) if the offline gate is null — same stop-rule discipline as our
  Phase 2 studies.

### Phase 1 — Opt-in mechanism behind a Brain config flag (default off)

- Implement pure policy in `@jwitmann/vcc-brain-core/context/` with thin host
  wiring in `packages/opencode-v2/src/context.ts` and config schema in
  `context-config.ts`, gated by a new explicit config key (keep current defaults
  and `contextManagement` behavior untouched; never change the existing
  external-provider stand-down behavior in `provider-detect.ts`/`runtime.ts`).
- Unit tests: fail-before/pass-after on pair closure, elastic `abstract → raw`
  re-expansion without model tool calls, omission-index round-trip via
  `vcc-brain-read_omitted`, and zero edits to `<compacted-checkpoint>` blocks or
  error results.

### Phase 2 — Pre-registered live A/B (only with explicit owner approval)

- Fresh prereg commit before running; interleaved arms on **one fixed model**
  (also plan a second-model replication before making default claims); `n >= 3`
  per arm exploratory, higher for confirmatory claims.
- **Three metric families** (SOTA survey §7), never collapsed into one score:
  1. Read-path reachability: every dropped/abstracted item recoverable verbatim
     via `vcc-brain-read_omitted` (and/or `vcc_recall` for snapshot-resident
     items) within stated bounds;
  2. Evidence coverage / end-task exactness on planted canaries, with a
     negative/expired control measuring fabrication rate;
  3. Net cost: first-post-event uncached `input` tokens, whole-session uncached
     `input` sum, `cache.read` share, **and total steps / retrieval tool calls**
     (to price the `+1.33` quiz-step overhead seen in our pilot).
- **Harness traps we already hit — avoid repeating them:**
  - *Wall-clock window attribution is broken for model latency variance:* our
    `probe-stock-cap-cache.mjs` originally used `Date.now()-2000` windows and
    produced a false negative (`cacheBenefitSignal=false`) until re-audited on
    exact `assistantStepsForUser` user-row boundaries
    (`stock-cap-cache-pilot.md` §6.1). Attribute assistant steps to exact
    user-row/turn boundaries from session exports.
  - *Disk-read confounds:* models bypass recall by `read`/`grep`ing scratch canary
    files left on disk (`keep-tail-tier-a-live-verdict.md`), or stock recovery
    straight from verbatim checkpoint text (`CEILING_TIE_INCONCLUSIVE` in
    `probe-density-sealed-live.mjs`). Isolate/delete canary sources pre-quiz,
    seal target tokens (`crypto.randomBytes` generated at runtime, never on
    argv — `--rid` leaked tokens into never-aged text and caused `HYGIENE_FAIL`
    in pilot #2), and audit exports for verbatim non-VCC recovery paths.
  - *Cache-telemetry confounds:* `warming.interval: "auto"` keep-warm pings can
    perturb `cache.read` on non-marker routes (upstream `b28e98c2ef` fixed for
    `NoExplicitCache`; still record provider and cache-miss events per trial).
  - Run in a **Brain-enabled isolated scratch project/profile**, never this
    repo's `examples/` (which is Brain-free by contract and must stay that way).
    Never run window-filling threshold sessions without explicit owner approval.
    Tag every evidence file with `opencodeVersion`, `pluginVersion` (this
    plugin's if installed alongside), and Brain's own package version.

## 7. Source map

In `opencode-vcc-compaction` (`/home/jerome/opencode-vcc-port`):

- `docs/research/lossless-context-directions-harness-fit.md` — SOTA survey (§5
  Direction C, §7 three-tier architecture and three metric families, §8 OpenCode
  vs DSH seam matrix and traps).
- `docs/research/pressure-policy-design.md` — verified Brain coexistence contract
  and Phase 5 cache-cost / `compactOnComplete` evidence.
- `docs/research/stock-cap-cache-pilot.md` — live `elidePriorCheckpoints` pilot,
  turn-boundary audit bug (§6.1), uncached-input savings vs extra quiz steps.
- `docs/research/payload-retention-replication-verdict.md`,
  `docs/research/density-extend-live-pilot-verdict.md`,
  `docs/research/stock-cap-cache-pilot.md` — retention/pilot outcomes and why
  snapshot payload retention stayed parked.
- `docs/research/upstream-head-impact-audit.md` and
  `.vcc-brain/guides/opencode-code-mode-and-tool-updates.md` — host v2.7.0
  `context` message shapes, `toHook` metadata mapping, `tool_updates` ordering.

In VCC Brain (`~/operator-memory`, paths as cross-checked in this repo's docs;
source paths verified 2027-01-01):

- Existing OpenCode implementation (verified directly):
  - `packages/opencode-v2/src/context.ts` (`registerContextHook` — threshold gate,
    part replacements, omission store + receipt commit),
    `context-config.ts` (`toRetentionPolicy`, `toTriggerConfig`),
    `provider-detect.ts` (`detectExternalCompactionProvider`),
    `compaction.ts` and `runtime.ts` (stand-down / suppression),
    `cache-step.ts` (`captureOpenCodeCacheStepContext`).
  - Pure core logic in `packages/core` / `@jwitmann/vcc-brain-core/context/*`
    (`trim.ts`, `triggers.ts`, `tokens.ts`, `store.ts`, `receipts.ts` — resolve
    exact package folder on arrival).
  - `.vcc-brain-shared/specs/opencode-v2/implementation.md` and
    `.vcc-brain-shared/specs/reference/coexistence.md`.
- Prior decisions: `docs/dev/context-optimization-plan.md` (Phase 5 outcome,
  lines ~448-478), `docs/dev/decisions.md`, `docs/dev/follow-ups.md`.

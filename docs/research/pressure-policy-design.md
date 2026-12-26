# Pressure policy and pre-step context management — design proposal

**Status: P0 (README guidance) and P1 (`keepTokens` + `maxTokensRatio`)
implemented 2026-12-26; owner subsequently enabled default `keepTokens: 10000`
while keeping `maxTokensRatio: 0` (off) so static `maxTokens: 8192` remains
the default checkpoint cap with zero model lookups — chosen after local
benchmarks showed default-on ratio growth emits larger checkpoints on big
windows and adds a `ctx.model.list()` call per cut. `maxTokensRatio` stays
available opt-in (floor-guarded); `keepTokens: 0` opts back out to
`keepMessages`. Deterministic follow-up (2026-12-26): `tailTokens` per-cut
observability and Gate G3 offline counterfactual replay
(`scripts/replay-pressure.mjs`) added; Tier A/B live A/B measurements
still NOT run.** Revised
same day after VCC Brain coexistence and Phase 5 evidence review. Verified
against local `opencode --version` `2.6.6` and `@opencode/plugin` `2.6.6`
(`node_modules/@opencode/plugin/package.json:4`), plus `~/operator-memory` at
commit `801fbe3` (released package versions: `opencode-v2` 2.14.0, `pi` 1.11.0,
`deepseek` 0.13.0).

Scope is strictly `opencode-vcc-compaction` on OpenCode. (The earlier
1.0.2-era author-facing DSH proposals doc was retired 2026-12-26 as obsolete
against upstream 2.0.1 and PR branches; see git history.) The broader
DSH-parity backlog is in
[`vcc-compaction-context-optimization-plan.md`](vcc-compaction-context-optimization-plan.md).

## Headline conclusion after checking VCC Brain (`~/operator-memory`)

Prior pressure and request-trimming work on OpenCode, Pi, and DSH **already
lives in VCC Brain** — and its coexistence contract explicitly assigns which
layer owns what when `opencode-vcc-compaction` is installed:

1. **On OpenCode, Brain already runs TRIM on the `context` hook in coexistence
   with this plugin — locked by user decision.** Brain detects this package by
   exact `plugin.id` / package source `"opencode-vcc-compaction"` or tool names
   `vcc-recall` / `vcc-search` (`vcc_recall` / `vcc_search`) and stands down its
   own compaction-hook shaping and ratio/hard-cap pressure requests — **while
   TRIM, `compactOnComplete` (`task-complete`), and `vcc-brain-read_omitted`
   stay on**
   (`~/operator-memory/.vcc-brain-shared/specs/opencode-v2/implementation.md:95-103`,
   `reference/coexistence.md:19-29`).
2. **Pressure-ratio scheduling by a second plugin is explicitly unwanted.**
   Under coexistence on OpenCode, Pi (`pi-tuck`), and DSH
   (`dsh-compaction-vcc`), Brain's pressure-ratio/hard-cap compaction requests
   stand down to the owning compaction engine / host. Brain's `WB-3` pressure
   scheduling under a foreign compactor was dropped permanently
   (`~/operator-memory/docs/dev/context-optimization-plan.md`, "Explicitly
   dropped or parked proposals").
3. **Cache-cost trim/compaction gating has already been measured and closed.**
   Brain's Phase 5 offline replay (completed 2026-12-24) closed cache-cost
   gating as **"measured and not justified"** — gains came from **simple
   configuration knobs**, not a new policy engine
   (`context-optimization-plan.md` Phase 5 outcome and
   `~/operator-memory/docs/dev/decisions.md`).

Consequence for this package: **do not build a plugin-owned `context`
tool-result pruner or a pressure scheduler inside `opencode-vcc-compaction`.**
What remains cleanly in our lane is **P0 (evidence-aligned native config
guidance)** and **P1 (token-budgeted `keepID` cut inside our own compiled
checkpoint window and window-scaled checkpoint `maxTokens`)** — both operate
inside the compaction output seam Brain has explicitly handed to us.

## Prior pressure/TRIM behavior in VCC Brain (verified reference map)

| Harness | What VCC Brain already does | Source in `~/operator-memory` |
|---|---|---|
| OpenCode (`context` hook) | Outputs-only TRIM of non-error tool outputs (transient on request messages; error results, user messages, tool inputs, and preamble untouched), permanent `key → contentID` omission index (`index.jsonl` append-only, byte-identical notice on re-trim), recovery via `vcc-brain-read_omitted`. `contextManagement` defaults from Phase 5 record: `enabled: false` opt-in, `ratio: 0.8`, `hardCapTokens: 250,000`, `keepRecentTurns: 3`, `compactOnComplete: true`, `compactFloorTokens: 32,000`. | `opencode-v2/implementation.md:93-103`, `context-optimization-plan.md` Phase 5 outcome |
| OpenCode coexistence with this plugin | `compaction` hook shaping and `ratio`/`hard-cap` requests stand down (`forwardCompactionRequest` allows only `cause === "task-complete"`); `task-complete` forwards to `session.compact` as a host `manual` cut shaped by this plugin's `compaction` hook. | `coexistence.md:21`, `opencode-v2/implementation.md:103` |
| Pi | TRIM on `context` gated on host-reported usage over ratio/hard cap (non-error outputs ≥128 words / 1024 chars, `keepRecentTurns` protected, `pi-tuck` clip markers skipped); pressure and `task-complete` triggers dispatched safely at idle after `agent_settled` via guarded `setTimeout` + `ctx.compact` (never `turn_end`/`agent_end`, never `session_before_compact` override after Phase 3B); `pi-tuck` holsters pressure and recall tools while TRIM and `compactOnComplete` stay on. | `pi/implementation.md:73,97,103,115` |
| DSH | No request-view TRIM by host contract (`llm/stream` arrays deep-frozen). Triggers evaluated on completed `turn/end` from `ctx.tokenMeter.measure(session).totalTokens`; pressure `request` dispatches via backend `compactIfNeeded` (stands down to `dsh-compaction-vcc` in coexistence) and `task-complete` via idle `compactNow`. Optional `pruneToolResults` (default `false`, `pruneThresholdRatio: 0.4`, `pruneFloorTokens: 16000`) calls host `toolResultPruner.pruneSession` at `turn/end` and re-measures before deciding whether pruning already relieved pressure below threshold. | `deepseek/implementation.md:23,39,43,55-57` |

Brain also already records live `cache-step` telemetry receipts (baseline of
outbound system/messages/tools and `prefixCommonTokensEst` paired with
`session.step.ended`, appended to
`~/.vcc-brain/state/context-log/<sessionID>.log` when Brain context management
is enabled — `opencode-v2/implementation.md:93`).

## Phase 5 evidence from `~/operator-memory` (measured 2026-12-24)

Source: `~/operator-memory/docs/dev/context-optimization-plan.md:448-478`.

- **Cache stability is already high; cache-gating policy is not justified.**
  OpenCode `live` corpus: 1,017 steps (990 consecutive pairs), **93.64% exact
  cache hit share**, 4 `surprise-confirmed` pairs (0.40%). DSH `history` corpus:
  20,674 steps (20,051 pairs), **98.06% `cacheRead` share**. Cut-penalty
  uncached prefill simulation baseline was 2.22% (OpenCode, 5m tier) and 0.32%
  (DSH, where `cacheWrite` is zero).
- **`compactOnComplete` (`task-complete` cuts) is strongly net-positive to keep
  on:** disabling it in simulation sharply worsened OpenCode coexistence vs
  `coop-default` (prompt tokens **+94.17%**, uncached prefill **+81.39%**,
  over-window steps **88 → 7,818**).
- **Smaller retained tail via simple knob (directional evidence for P1):**
  simulated OpenCode native compaction `keep` at **5,000 vs 15,000** tokens cut
  prompt tokens **−7.88%** and uncached prefill (`input + cacheWrite`) **−6.86%
  to −9.21%** across the four main scenarios (53/61 sessions improved on prompt
  in the main cohort). Recorded tradeoffs: verbatim recent context shrinks
  (**task-quality impact was NOT measured**), and strict-cohort list-price
  shadow USD moved the other way (**+6.32%** primary shadow on strict subset vs
  **−6.76%** on main). Note: simulated host `compaction.keep` is a host knob;
  our P1 `keepTokens` sets the `keepID` cut of our `native.messages` window —
  related budget lever, **not** the identical knob tested in Phase 5.
- **DSH pressure ratio knobs also moved context in replay:** `thresholdRatio`
  `0.4` gave `−18.50%` prompt / `−13.30%` uncached prefill (cuts 9 → 12) and
  `0.3` gave `−34.12%` / `−24.37%` (cuts 9 → 20), with 0 sessions worsened among
  affected sessions on the 5m model — concentrated in ~9 long sessions out of
  101 traces (92–95 traces unchanged).
- **Methodology cautions recorded by Phase 5 (apply to our tests too):**
  `null` `cacheRead`/`cacheWrite` is unreported, never `0`; never pool
  cross-session calibration fits; reconstructed `history` telemetry mislabeled
  cache-break causes (`prefix-cut` / `surprise-unattributed`) compared with
  `live` receipts, so live receipts are ground truth for live cache claims.

## What remains for `opencode-vcc-compaction` (revised scope)

### P0 — Evidence-aligned native host configuration guidance (docs only)

Document in `README.md` how host compaction settings interact with this plugin
and with VCC Brain when both are enabled, citing Phase 5 findings without
forcing user config:

- Native `compaction.auto` + `compaction.buffer` trigger cuts that flow through
  our `compaction` hook; no second plugin-owned pressure trigger is added.
- Host `compaction.keep.tokens` (native tail knob replayed in Brain Phase 5)
  vs this plugin's `keepMessages` / `keepID` native replacement window: explain
  both clearly rather than implying they are the same knob.
- Coexistence with VCC Brain: Brain stands down compaction shaping and
  ratio/hard-cap pressure scheduling, keeps its `context` TRIM and
  `compactOnComplete` (`task-complete` idle cuts that invoke our hook). Users
  with Brain `contextManagement.enabled: true` should not expect a second trim
  from this plugin. Note Brain `contextManagement` defaults to `enabled: false`
  (opt-in).

### P1 — Token-budgeted `keepID` tail and window-scaled checkpoint cap (only code proposal)

Both live in `adapter.mjs` / `index.ts` — never edit the verbatim engine in
`engine/`, and never touch `context` hook message contents (Brain's TRIM seam).

1. **Shipped `keepTokens` (default `10000`; `0` = positional `keepMessages`
   path, also auto-selected when `keepMessages` is set explicitly without
   `keepTokens`):**
   - `pickKeepID` in `adapter.mjs` historically picked `keepID` positionally
     via `keepMessages` (default 6); the host replays our `native.messages`
     window (`checkpoint` + exact tail).
   - When `keepTokens > 0`, `pickKeepID` walks backward from the newest
     message summing `estimateEntryTokens` (`engine/tokenize.mjs`) of
     projected blocks until `keepTokens` is reached, then applies the
     existing `protectedTailEntries` turn snap plus `compileCompaction`'s
     tool-pair closure so the outcome passes `isValidCompactionOutcome`.
   - Pathological floor: always retains at least the newest message and
     never splits a tool pair — if a single turn exceeds `keepTokens`, the
     budget is exceeded rather than orphaning a tool pair.
     If the budget walk reaches `cut === 0` (whole list below budget), it
     falls back to the positional `keepMessages` cut — non-empty tail when
     `list.length > keepMessages` — instead of budget-forcing `0` (required
     by `scripts/bench-retention.mjs`).
   - Resolved in `buildConfig` with precedence: explicit integer
     `keepTokens >= 0` wins (`0` disables); otherwise explicit valid
     `keepMessages > 0` resolves `keepTokens` to `0`; otherwise default
     `10000` (invalid `keepTokens` values fall back per that same rule).
     Included in `configHash`.
2. **Shipped opt-in floor-guarded `maxTokensRatio` (default `0` = off, static
   base `maxTokens: 8192`):**
   - When `maxTokensRatio` (in `(0, 1)`) is active and `limit.context` is known,
     `index.ts` computes effective `maxTokens` as
     `max(baseMaxTokens, floor(context × ratio))` (lookup `Model.Info`
     `limit.context` via `ctx.model.list()` — `event.model` is only a
     `Model.Ref`) and passes it to `compileCompaction` so small windows never
     shrink below `baseMaxTokens` (`0.04` stays at `8192` for context windows
     `<= 204,800` when opted in). Missing/invalid `limit.context` or lookup
     failure falls back to configured `maxTokens`; `maxTokensRatio: 0`
     disables with zero model lookups.
   - Keep `adapter.mjs` pure — host lookups happen only in `index.ts`; the
     resolved `maxTokens` enters `configHash`.
   - Positive `limit.context` values are cached per provider + model for 60s
     in a bounded 32-entry LRU (`index.ts`); lookup failures are never cached.

`keepTokens` default on and `maxTokensRatio` default off per owner decision
(2026-12-26). Explicit `keepTokens: 0` keeps pre-change checkpoint text,
`keepID`, and `native.messages` identical (pinned in `selftest.mjs`;
`vccConfigHash` reflects the option hash).

### Dropped from this package (do NOT implement here)

- **P2 — plugin-owned `context` tool-result pruner:** dropped for OpenCode.
  Duplicates Brain's existing TRIM on the exact same `context` hook; in
  coexistence Brain's TRIM must stay on and never be deferred, so a second
  pruner would re-edit parts carrying Brain's byte-identical omission notices
  and break `vcc-brain-read_omitted` handle stability. It also lacks Brain's
  omission store/handles. Brain's TRIM already keeps error results untouched
  and is monotonic — the cache-stability concerns that motivated our
  pruner design are already handled in Brain's TRIM. On DSH, durable
  tool-result reduction belongs to host `toolResultPruner` (owned by
  `dsh-compaction-vcc` above threshold and Brain's optional `pruneToolResults`
  below it) — never a plugin `context` rewrite.
- **P3 — plugin pressure scheduler or synchronous compact/retry loop:**
  dropped. `ctx.session.compact` is inbox-queued (`SessionInbox.Compaction`)
  and can raise `ConflictError` mid-step; host `compaction.buffer`/`auto` and
  Brain's `compactOnComplete` (`task-complete` at idle) already schedule cuts
  and route them to our deterministic `compaction` hook. Brain permanently
  dropped pressure-ratio scheduling under a foreign compactor (`WB-3`).

## Proof criteria and A/B measurement plan (pre-registered)

Goal: prove structural correctness and lossless recall deterministically,
and define in advance what counts as "improvement" for P0/P1 so results cannot
be rationalized after the fact. Distinguish **proven** (deterministic offline)
from **measured** (live runs, cohort-dependent).

### Gate G1 — Opt-out regression lock (offline, must pass)

- With `keepTokens: 0` (or explicit `keepMessages: 6`; `maxTokensRatio`
  is already `0` by default), compiled checkpoint text,
  `keepID`, and `native.messages` are **byte-identical** to pre-P1 positional
  output (pinned by the opt-out comparison vectors in `selftest.mjs` and by
  unchanged `engine/selftest.mjs` / `fidelity-selftest.mjs`). The default
  `buildConfig({})` intentionally changes cuts on histories whose newest six
  messages exceed or under-fill 10,000 tokens, and its `configHash` reflects
  the new default keys.
- `index.ts` does not alter `event.messages` in the `context` hook (snapshot
  `remember` behavior unchanged — verified in `wiring-selftest.mjs`).

### Gate G2 — Cut-boundary and budget invariants (offline, must pass)

Property/fuzz vectors in `selftest.mjs` over generated histories (multi-tool
fan-out, oversized single turns, error rows, `keepTokens` from tiny to larger
than the session) — on every non-abstaining outcome (`undefined` abstains
safely to host fallback, never a broken install), assert:

- `keepID` is a real message id in `event.messages`; every retained tool result
  has its call inside the kept tail or its pair handled by existing snap
  rules; `isValidCompactionOutcome` returns `true`.
- Newest message is always retained, and the kept tail never drops a complete
  newest turn just to squeeze under `keepTokens`.
- Double-run determinism holds (`compileCompaction` output byte-identical).
- Resolved `maxTokensRatio` cap: effective `maxTokens` matches
  `max(maxTokens, floor(limit.context * ratio))` when `limit.context` is valid, else exact
  configured `maxTokens`; invalid ratios fall back cleanly.

### Gate G3 — Offline counterfactual replay (before any live spend)

**Status (2026-12-26): run deterministically on three synthetic streams —
see [`g3-offline-replay-results.md`](g3-offline-replay-results.md). Headline:
`keepTokens: 10000` retains a larger tail than positional 6 (~10.3–11.4k vs
~4.3–5.8k tail tokens), raising mean context +2.3% to +12.2% vs `keepMessages: 6`;
it buys tail-size predictability and verbatim recency, not savings vs B0.**

Replay recorded session histories (frozen corpora + locally exported OpenCode
sessions, scratch files in `/tmp/` only — never commit private transcripts)
through a pure step simulator with `compaction.buffer` trigger and our
`compileCompaction` at cut points, comparing arms:

- Arm B0: stock `keepMessages` default (`6`).
- Arm N1: host `compaction.keep` tail variant analogue at token budgets
  `{15,000, 5,000}` for reference comparability with Brain Phase 5.
- Arm P1: candidate `keepTokens` values `{5,000, 10,000}` with fixed
  `maxTokens` (`8192`), and `maxTokensRatio` variants on large-window rows.

Measure with our deterministic `countTokens` (`engine/tokenize.mjs:156`)
for **structural** estimates (clearly labeled estimator-based), and report:

- post-cut replayed prompt tokens (`native.messages` window tokens);
- peak estimated pre-cut request tokens under a fixed simulated trigger;
- number of cuts for the same simulated workload.

### Live A/B measurement protocol (owner approval + `--model`, cwd `examples/`)

Two tiers, separated so cheap mechanics tests are never over-claimed as
full-window stress tests:

**Tier A — Cheap mechanics and post-cut recall-quality runs (low cost):**

- Use `examples/` cwd and Brain-free scratch state (`examples/opencode.jsonc`
  already uses `compaction: { buffer: "99%" }` and plugin `maxTokens: 2000`
  overrides to compact cheaply). Run only with explicit owner approval and
  explicit cheap `--model`. Tag all outputs with `opencodeVersion` and
  `pluginVersion`.
- Fixed deterministic workload script emits identical tool outputs with
  unique canary strings placed (a) near the end of turns that stay inside the
  kept tail and (b) in turns that fall into the compiled prefix **outside**
  the kept tail when `keepTokens` shrinks it — this specifically tests what
  P1 changes (tail size), unlike pruner tests.
- Fixed post-cut quiz asks for exact canary strings after ≥3 chained cuts per
  arm (B0 vs P1), once without prompting a recall tool and once allowing the
  model's `vcc_recall` / `vcc_search` tools.
- Record per cut: compiled prefix tokens (`inputTokens` already tracked in
  cut-history stats), kept-tail tokens, total checkpoint tokens vs cap,
  abstain/fallback count, and quiz exact-match rate.

**Tier B — Cost / cache impact runs (only if separately approved):**

- Measure from **live** per-step usage (assistant message `usage` via
  `ctx.session.context` or an explicit test JSONL recorder in `examples/`),
  never reconstructed `history` cache-break labels (Phase 5 caution).
- When Brain context management is also running in the scratch session, its
  read-only `cache-step` receipts in `~/.vcc-brain/state/context-log/` provide
  cross-check data (`prefixCommonTokensEst`), but the test never requires or
  mutates Brain files.
- Pre-metric normalization check: inspect sample rows to verify whether
  `input` already includes or excludes `cacheRead` on OpenCode 2.6.6 before
  summing (Phase 5 computed DSH `cacheRead` share as
  `cacheRead / (input + cacheRead)`; do not assume the same convention for
  every host field). Treat `null` `cacheRead`/`cacheWrite` as unreported
  (exclude row from priced cache comparisons and report row count), never
  coerce `null` to `0`.
- Cost formulas (using catalog `Model.Info.cost` tiers including
  context-tier breaks, `cache.read`, `cache.write`, `input`, `output`):
  - `uncachedPrefill_t = input_t + cacheWrite_t` (only after the
    `input`-overlap check above confirms the host convention; otherwise use
    the documented non-overlapping fresh-input field and record which one).
  - `estCostCents = Σ_t (freshInput_t·p_in + cacheRead_t·p_cr + cacheWrite_t·p_cw
    - output_t·p_out) × 100` (prices in USD/token from catalog).
  - Report `ΔestCost% = 100 · (estCost_cand / estCost_base − 1)` side by side
    with observed `costUsd` sums when non-zero, never blended together.
  - Flat-rate subscription routes (reporting `costUsd: 0` or zero catalog
    rates): evaluate uncached prefill and over-window step count, plus a
    clearly labeled shadow list-price value using a local user-supplied rate
    table kept in scratch (never hardcode personal plan prices in repo docs
    or code).

### Pre-registered pass / fail and claim rules

1. **Code merge gate:** G1 + G2 pass, `npm run test:wiring`, `npm run typecheck`,
   `npm run lint`, and `npm run test` all pass. Fail-before/pass-after vectors
   required for `keepTokens` and `maxTokensRatio`.
2. **Token-headroom improvement claim (P1):** allowed only if Tier A shows a
   lower median post-cut replayed prompt-token count than B0 across the
   planned cuts AND zero `keepID`/pairing or `isValidCompactionOutcome`
   failures. Report per-cut distribution and cut count (smaller tails may
   trigger host cuts earlier or differently; report cut count so token
   reduction isn't an artifact of running fewer cuts).
3. **Lossless recall claim (P1):** proven offline by snapshot identity plus
   recall of original text; live Tier A recall-with-tools exact-canary
   accuracy must be **non-inferior to B0 (target 100% on pointer-resolvable
   canaries)**. Any canary lost due to a broken pointer is a blocking defect,
   not a tradeoff.
4. **Cost-savings claim:** allowed only if on the primary metered cohort
   `uncachedPrefill` drops AND `ΔestCost% < 0` (or observed non-zero
   `costUsd` delta agrees in sign, reported alongside). Always report
   per-session wins as `w/n` alongside pooled ratios (Phase 5 reported
   `53/61` style counts because pooled averages can hide per-cohort losses)
   and include the strict/exact-price cohort separately. If shadow USD rises
   while tokens fall (as Phase 5 saw on one cohort), state both — call it a
   context-reduction result with mixed cost sign, **not** a cost saving.
5. **Task-quality / overflow claims:** label verbatim-tail reduction as
   reducing verbatim recent context; claim improved task quality only if a
   scored multi-task post-cut suite improves (quiz non-inferiority proves no
   recall regression, not general task-quality uplift). Claim overflow
   prevention only after explicitly approved realistic-window threshold runs
   (per `AGENTS.md`, no window-filling sessions without approval).

## Explicit non-goals

- No changes to `native.messages` window shape contract, checkpoint marker
  (`[opencode-vcc-compaction ...]`), package name, `snapshot.mjs` format, or
  `engine/`.
- No `context`-hook rewriting of tool outputs, no pressure compaction
  scheduler, and no coupling into VCC Brain internals or config files.
- No touching `examples/` with Brain state; `examples/` stays Brain-free.

## Open questions for the owner before implementation

1. Proceed with **P0 (README coexistence/knob guidance) + P1 (`keepTokens` +
   optional `maxTokensRatio`) only**, leaving TRIM and scheduling entirely to
   VCC Brain and OpenCode native `compaction`?
2. For P1 Tier A live runs: which cheap `--model` route do you approve, and
   what `keepTokens` values should be pre-registered (proposal: `{5,000,
   10,000}` alongside B0 `keepMessages: 6` and native `keep.tokens` reference)?
3. Should Tier B cost runs run at all, or is cheap Tier A (headroom + recall
   non-inferiority) plus Brain's already-completed Phase 5 replay evidence
   sufficient?

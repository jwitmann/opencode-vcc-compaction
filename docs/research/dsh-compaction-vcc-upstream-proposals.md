# Upstream `dsh-compaction-vcc` — proposals for the author

**Status: author-facing proposal note (2026-12-22). No changes made to
the upstream checkout.** Written against `~/dsh-compaction-vcc` at
`dsh-compaction-vcc@1.0.2` (commit `e6054d7`). Companion plans:
[`vcc-compaction-context-optimization-plan.md`](vcc-compaction-context-optimization-plan.md)
(and VCC Brain's in-tree `docs/dev/context-optimization-plan.md` in
`~/operator-memory`; the earlier local Brain dispatch companion plan was
retired 2026-12-26 as superseded).

The author is **tingfeng-droid**. The engine is already the right
architecture for long sessions: deterministic LLM-free compilation,
verbatim `(seq N)` pointers, full append-only log recall/search, and
prior-checkpoint preservation. Most work proposed for the OpenCode port
does **not** apply here because DSH already keeps the durable log
addressable and freezes agent-loop requests. The items below are the
places where upstream changes would still help; the last one is a
straight docs correction.

## Summary

| ID | Topic | Priority | Why it matters |
|---|---|---|---|
| DSH-1 | Bound regex search cost (ReDoS hardening) | P1 | Model-facing `search` runs arbitrary V8 regex synchronously over the whole durable log |
| DSH-2 | Cache/pressure-aware compaction policy (evaluate) | P2 | Host exposes cache usage and provider-anchored pressure; engine currently prices pressure with the fixed heuristic only |
| DSH-3 | Explicit multi-compaction chain regression matrix | P2 | Prior-checkpoint handling is covered in pieces; make repeated-cut loss visible with 3/5/10-cut fixtures |
| DSH-4 | README default-drift correction | P3 | Config/settings tables still list pre-0.4.0 defaults (`checkpointCap 65536`, `retainTokens 5120`, etc.) while code and 0.4.0 notes use the raised values |
| DSH-5 | Strip OSC payloads in `sanitize` + null-safe recall fallback | P3 | OSC window-title / OSC 8 hyperlink payloads leak into compiled text; log-only `data: undefined` throws in `recallSession` |

## What does not need changing

- **No trim/cache-cost rewrite layer in this package.** DSH freezes
  `llm/stream` request views and the host owns tool-result pruning
  (`~/operator-memory/docs/harnesses/deepseek.md:49`). The plugin cannot
  run the per-request trim policy proposed for VCC Brain's OpenCode
  adapter; host request reduction stays the host's layer.
- **No OpenCode-style snapshot-window problem.** DSH recall/search read
  the append-only durable log directly, with bounded budgets
  (`MAX_RECALL_TOTAL`, `MAX_RECALL_SPAN`, `maxRecallTokens`,
  `maxSearchHits`). There is no 50-message snapshot horizon to extend.
- **No VCC Brain integration break.** VCC Brain's DSH adapter is
  backend-agnostic, requests compaction through the host service, reads
  provenance (`vcc`/`shaped`/`unknown`), and recalls directly from the
  durable log. It does not require an engine API change.

## DSH-1 — Search ReDoS hardening (P1)

`src/search.js` compiles the supplied pattern directly
(`compileSearchPattern`, lines 44-52: `new RegExp(trimmed, "iu")`) with
no length or complexity limit, then `searchSession` scans every event
synchronously and continues after caps so `totalMatches` can be
reported. The pattern is reachable from the model-facing `search` tool
and `/recall`. An unbounded catastrophic-backtracking pattern over a
long log can hang the host event loop.

The three options and trade-offs are already written up for this repo
in
`/home/jerome/opencode-vcc-port/docs/research/search-hardening-options.md`:

1. RE2 / linear-time engine (strongest bound, first runtime dependency).
2. Static complexity validator in front of V8 (small diff, no
   dependency, conservative rejects).
3. Worker thread with hard deadline (true preemption, async API
   change).

Suggested author action: pick one (Option 2 is the smallest
contract-compatible step), add failing tests for catastrophic patterns
such as `(a+)+$` against long lines, and keep the literal-keyword fast
path. This applies to upstream full-log search, where our port's
50-message cap does not limit exposure.

## DSH-2 — Cache/pressure-aware compaction policy (P2, evaluate with author)

The host token meter provides more than the current engine uses:

- `compactIfNeeded` (`src/index.js:873-920`) measures pressure with
  `meter.measure(agent.session)` (`totalTokens`, the fixed heuristic)
  and compares against `thresholdRatio * contextWindow`. It calls the
  host tool-result pruner, re-measures, and compacts at threshold.
- The host exposes provider-reported cache usage in the `tokenUsage`
  projection (`uncachedInputTokens`, `outputTokens`, `cacheReadTokens`,
  `cacheWriteTokens`) and a `contextPressure` projection with
  `pressureTokens`, `projectedTokens`, and `contextWindow`. The host
  docs note `contextPressure` is a user-facing reference rather than a
  billing/gating input, so any use of it must respect that contract;
  `tokenUsage` is exact cumulative provider usage and deltas across
  steps can indicate whether the cache was warm or cold.

Proposal to discuss with the maintainer:

- Record/emit compaction accounting metadata useful for operator
  observability (provider-anchored pre/post pressure where available,
  cumulative cache read/write around the cut). Today compile stats are
  in checkpoint headers/summary text; a structured field or debug log
  entry would make savings measurable.
- Evaluate an opt-in cache-aware pressure policy (default unchanged):
  for example, avoid an early cut when the prompt cache is warm and
  expected short-horizon savings do not cover cache-rewrite cost, or
  use provider-anchored projected pressure where the host explicitly
  allows gating. Overflow recovery must remain unconditional.
- Consider whether the default `thresholdRatio: 0.5` is still the right
  cost/fidelity trade-off; frequent early cuts invalidate provider
  cache more often, though they also keep context small. This is a
  measurement question, not a request to change defaults silently.

If host contract forbids gating on `contextPressure`, keep the policy
advisory/telemetry-only and leave compaction timing on the existing
threshold.

## DSH-3 — Multi-compaction chain regression matrix (P2)

Existing tests cover pieces of the chain:

- prior checkpoints copied verbatim (`test/compiler.test.js:252`);
- elided prior checkpoint leaves a `[checkpoint N]` marker
  (`test/compiler.test.js:359`);
- checkpoint ordinal recall (`test/recall.test.js:245-306`);
- cap-hit and body-elision behavior.

What is missing is one end-to-end fixture that runs **many compactions
in sequence** (for example 3, 5, and 10 cuts) on the same session and
asserts:

1. every `(seq N)`, `result N`, and `[checkpoint N]` pointer resolves
   to the intended original event;
2. compaction ordinals stay monotonic across cuts and checkpoint
   recall returns the correct body;
3. live-tail preservation (`retainTurns`/`retainTokens`) and newest-row
   survival hold at each cut;
4. cap-pressure elision of older checkpoint rows leaves a recoverable
   marker, never silent disappearance;
5. `elideCheckpointInjectedBodies` on a chained checkpoint does not
   cross block boundaries (regression from 0.7.3).

This would directly back the operator concern that repeated compaction
can accumulate loss: the architecture is designed to avoid it, and a
chain matrix makes that guarantee executable.

## DSH-4 — README default-table drift (P3)

Code constants in `src/index.js` are:

- `DEFAULT_RETAIN_TOKENS = 20480`
- `DEFAULT_CHECKPOINT_CAP = 393216`
- `DEFAULT_TEXT_TOKENS = 8192`
- `DEFAULT_USER_TEXT_TOKENS = 16384`

The README configuration and settings tables still list `retainTokens
5120`, `checkpointCap 65536`, `textTokens 512`, and `userTextTokens
1024` (`README.md:126-131,156-160`), while the 0.4.0 version-history
row documents the raise to 20480/393216/8192/16384. Users copying the
table will configure much smaller retention than the shipped default.
Suggested fix: update the tables (and `README.zh-CN.md`) to match code;
no code change required.

## DSH-5 — OSC escape leak in `sanitize` and `recallSession` fallback (P3)

Verified still present in the local upstream checkout at `47113e1`
(2026-12-26 re-check):

- `src/compiler.js:63,175` — `ANSI_RE` strips `ESC ]` but not the OSC
  body. Reproduced: `sanitize("\x1b]0;Window Title\x07hello")` returns
  `"0;Window Titlehello"`, and an OSC 8 hyperlink leaves
  `"8;;https://example.comlink8;;"`. OSC 0/2 titles and OSC 8 links occur
  in real terminal/tool output. Fix: run
  `/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g` before `ANSI_RE`.
- `src/recall.js:263` — `JSON.stringify(event.data).slice(...)` throws
  when a message-less event has `data: undefined`. Changing to
  `event.data ?? null` is a one-line parity guard.
- `src/compiler.js:262` — JSDoc for `DEFAULT_NOISE_PATTERNS` still says
  `s` flag while compilation uses `gs` (`src/compiler.js:277`).

Our port carries the first two fixes and the JSDoc correction as
documented deviations (commit `2f600e0`). Any upstream contact remains a
deliberate user action, never an agent action.

## Suggested conversation order

1. DSH-1 (search hardening) — clear safety issue, self-contained PR.
2. DSH-4 (docs defaults) — trivial follow-up.
3. DSH-3 (chain matrix) — test-only unless it exposes a defect.
4. DSH-2 (cache/pressure policy) — design discussion first; keep
   default behavior and drop-in contract intact.
5. DSH-5 (OSC sanitize + recall guard) — small self-contained patch with vectors.

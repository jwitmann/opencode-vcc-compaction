# Pressure and recall-horizon tuning — process, methodology, results, and pre-registration audit (2026-12-26)

This is the single chronological synthesis for the 2026-12-26 pressure-tail and
snapshot-horizon tuning arc. Individual verdicts and offline reports remain the
canonical home of full tables and raw per-session rows; historical verdict bodies
are intentionally **not** rewritten (corrections live in dated addenda). Read this
document first to see the causal chain, which earlier claims were later qualified,
and where actual execution deviated from the pre-registered protocol.

## Bottom line and settled defaults

All tuning commits sit locally on `main` after tag `v1.2.1` (commit `ac709ab`, which
already carried `keepTokens: 10000`, `snapshotMaxMessages: 50`,
`snapshotFullPayloadMessages: 20`, `maxTokensRatio: 0`). Nothing in this arc has
been pushed by the agent. Three user-facing defaults changed:

| Parameter / surface | Pre-arc default (v1.2.1) | Settled value | Commit | Primary evidence |
| --- | --- | --- | --- | --- |
| `keepTokens` | 10000 | **2500** | `e4d5d45` | G3 curve + live post-cut prefill |
| `snapshotMaxMessages` | 50 | **500** | `e4d5d45` | Offline recall horizon proof |
| `snapshotFullPayloadMessages` | 20 | **60** | `8569879` | Offline payload curve + unconfounded live proof |
| `maxTokensRatio` | 0 (off) | **0 (unchanged)** | — | Prior Phase 5 / static-cap decision stood |
| `keepMessages` precedence | 6; explicit disables `keepTokens` | **unchanged** | — | Pinned by precedence vectors |
| Kept-tail observability | prefix `inputTokens` only | **`tailTokens` in cut history + `/vcc-status`** | `314e185` | `selftest.mjs` fail-before/pass-after |
| Tool input JSON-Schema | bare field types | **field descriptions only (keys/required identical)** | `82c8ce8` | `wiring-selftest.mjs` fail-before/pass-after |

## Canonical detail documents (full tables and raw rows)

- [`pressure-policy-design.md`](pressure-policy-design.md) — ownership split with VCC Brain, pre-registered Gates G1–G3, Tier A/B protocol, pass/claim rules.
- [`g3-offline-replay-results.md`](g3-offline-replay-results.md) — full G3 6-arm × 3-profile tables and caveats (`scripts/replay-pressure.mjs`).
- [`offline-recall-recovery-proof.md`](offline-recall-recovery-proof.md) — deterministic losslessness vs snapshot-expiry matrix (`scripts/prove-recall.mjs`).
- [`keep-tail-tier-a-live-verdict.md`](keep-tail-tier-a-live-verdict.md) — Phase 3 live A/B tables, session IDs, and **two** later-relevant dated findings (cache correction + disk/payload-aging confound).
- [`tool-payload-horizon-verdict.md`](tool-payload-horizon-verdict.md) — payload-horizon storage curve and unconfounded live recovery matrix with session IDs.

## Chronological phases: hypothesis → method → observation → decision

### Phase 0 — Starting point and regression locks (pre-arc)

`keepTokens` default `10000` had been enabled by owner decision backed on paper by
offline benchmarks and Brain Phase 5 intuition (5k vs 15k host tail budgets), **not**
by a live A/B run. Gate G1 (`keepTokens: 0` or explicit `keepMessages` restores
positional cut byte-identically) and Gate G2 (pair closure, turn snap, `keepID`
validity, newest-message retention, `isValidCompactionOutcome`, double-run
determinism, floor-guarded `maxTokensRatio` cap) were already green in
`selftest.mjs` / `fidelity-selftest.mjs` / `wiring-selftest.mjs` and stayed green
throughout. When later defaults changed, goldens pinned to defaults were updated
only after observing fail-before failures; `scripts/bench-retention.mjs` explicitly
pinned `keepTokens: 0` on its fixed 40-message / 585-char fixture so probe geometry
(and every must-keep probe assertion) stayed unchanged.

### Phase 1 — Kept-tail observability + Gate G3 tail-budget counterfactual replay

- **Hypothesis:** `keepTokens: 10000` reduces post-cut prompt tokens relative to
  positional `keepMessages: 6` by making the tail predictable.
- **Instrumentation gap found first:** `inputTokens` in `compileCompaction` counted
  the compiled prefix only; cut-history saved-% excluded the tail as "cancelling
  out", hiding tail-size changes. Added `tailTokens` (`estimateInputTokens` over the
  kept `native.messages` tail) to outcome, v2 cut-history entries (`-1` sentinel for
  legacy/malformed so totals math is unchanged), and `/vcc-status` lines (`314e185`,
  4 fail-before test failures → pass).
- **Method:** `scripts/replay-pressure.mjs` (`npm run replay:pressure`, deterministic
  LCG seeds 11/23/37, 3 synthetic profiles `tool-dense` / `prose-heavy` /
  `bursty-fanout`, 300 steps/arm, context replaced by `native.messages` at simulated
  cuts, trigger at estimated request ≥51,200 tokens). Checks `isValidCompactionOutcome`
  on every cut, newest-step canary verbatim after every cut, 0 abstains, and
  byte-identical repeat runs. Budgets swept 2,500 / 3,500 / 5,000 / 10,000 / 15,000
  vs positional-6 baseline (`keepTokens: 0`, explicit `keepMessages: 6`).
- **Observation:** `10000` kept a **larger** tail (~10.3–11.4k tokens) than positional
  6 (~4.3–5.8k), raising mean context **+2.3% to +12.2%** and cuts on `bursty-fanout`
  (24→29). Monotonic budget ordering held. Below ~3.5k, turn snap + pair closure pull
  small budgets to the same boundary: `2500` and `3500` tied on `tool-dense`.
  `2500` was never worse than B0 on mean context (equal / −0.3% / −8.6%) with
  equal-or-fewer cuts and capped cuts.
- **Decision / limit:** set `keepTokens` default `2500` (`e4d5d45`) on G3 evidence +
  explicit owner choice, framed as predictable tail budget — **not** proven dollar
  savings. Also expanded `snapshotMaxMessages` 50→500 at the same step (Phase 2
  evidence). Explicit `keepTokens` or `keepMessages` override precedence unchanged.

### Phase 2 — Deterministic recall-losslessness and snapshot message-horizon proof

- **Hypothesis:** compaction/tail settings do not break exact recall if durable seq
  pointers resolve against the retained snapshot; apparent recall loss is horizon
  eviction rather than compiler corruption.
- **Method:** `scripts/prove-recall.mjs` (`npm run prove:recall`, `d8b80f8`) runs 300
  steps through production `retainSnapshotMessages` + durable `vccSeq` metadata into
  `compileCompaction` across 10–29 chained cuts, with explicit bound regimes
  `50/20` (former default, pinned label `"former-default snapshot 50/20"` is a pinned regime
  label, not a live read of `DEFAULT_PLUGIN_CONFIG`) and `2000/2000` (wide). Checks
  canaries verbatim-in-window or via real `makeSnapshotSession` / `recallFromSnapshot`
  calls, wrapper samples, and exact fail-closed errors on evicted seqs.
- **Observation:** wide bounds → **300/300 canaries** recovered in all 18
  arm × profile rows, 0 silent losses, byte-identical reruns; `keepTokens` choice did
  not change exactness. At 50-message cap → **287–297/300 expired** (~10–20 tool-heavy
  turns), all failing closed with explicit `has expired` and zero selections.
- **Decision:** raise `snapshotMaxMessages` 50→500 (`e4d5d45`) while keeping
  `snapshotFullPayloadMessages` 20 — which set up the Phase 3 surprise below.

### Phase 3 — Live Tier A (`keepTokens` D2500 vs B0), cache audit, and confound discovery

- **Approved live setup:** host `opencode v2.6.7` (re-run `--version`), resolved
  `@opencode/plugin 2.6.6`, model `opencode-go/deepseek-v4.1-flash` via explicit
  `--model`, cwd `examples/`, plugin tree at `e4d5d45`. Two arms: D2500 `options: {}`
  vs B0 `options: { "keepTokens": 0 }`, **N=2 sessions per arm**, 5 manual
  `POST /api/session/{id}/compact` cuts per session (20/20 cuts plugin-handled with
  `metadata.vccRev`, 0 native fallback in clean runs). Session IDs are tabulated in
  `keep-tail-tier-a-live-verdict.md` (all 4 still in local session DB for re-export).
- **Pilot failure and exclusion:** first pilot used `examples/opencode.jsonc`
  `compaction.buffer: "99%"`, which on OpenCode means *reserve 99% free window* —
  auto-compaction fired at ~1% window (~2k tokens) and wrote 19 native `## Objective`
  model summaries interleaved with VCC cuts in a 57-message inspection sample.
  Discarded that pilot and locked clean runs to `compaction: { auto: false, background: false }`
  plus manual cuts. Also fixed a harness pagination HTTP 400 (`order=asc` resent
  alongside cursor → fetch first page `limit=200&order=asc`, subsequent pages pass
  cursor only).
- **First report (`ab33dd4`):** reported 16/16 exact codes recovered and lower mean
  prompt/step on D2500 (46,970 vs 58,498 tokens, −19.7%), alongside lower aggregate
  `cache.read` share of prompt (93.41% vs 98.32%) and higher uncached `input` sums
  (mean 20,124 vs 5,900 per session quiz loop). Raw per-session `quizTokens`:
  D2500 t1 = input 23,432 / cacheRead 349,184 / 8 steps; t2 = 16,816 / 221,184 / 5 steps;
  B0 t1 = 7,613 / 405,504 / 7 steps; t2 = 4,186 / 284,672 / 5 steps (`cacheWrite` 0,
  `cost` 0 throughout — subscription route). Per-session `w/n` on mean prompt/step
  favors D2500 **2/2**; on uncached-input sum D2500 wins **0/2** (loop lengths differed
  13 vs 12 steps and search calls differed 11 vs 6).
- **Offline post-audit correction (`7fda5d0`, via `opencode session export`, zero new
  model calls) — two major corrections:**
  1. *Cache explanation corrected:* aggregate `cache.read / (input + cache.read)`
     misattributed larger brand-new tool outputs on D2500 steps to boundary shifting.
     Correct prior-prefix metric `cache.read[i] / (input[i-1] + cache.read[i-1])`
     showed **99.4%–100% mid-loop reuse on both arms** and 0 non-cut steps losing
     >2,000 tokens of prior prefix cache. Real cut-related uncached prefill is the
     **first request right after each cut**: mean uncached `input` **4,470 on D2500 vs
     17,875 on B0** (D2500 ~4× lower; mean post-cut prompt 18,434 vs 31,916).
     Cross-cut checkpoint prefix sharing is ~707-char LCP (volatile header + non-append-stable
     budget folding) and would require touching frozen 1.x checkpoint format —
     explicitly rejected as a lever.
  2. *Recall score confounded:* all 4 sessions had **0/2 target file canaries verbatim
     in the final window**, and the model **read `canary-02.txt` and `canary-07.txt`
     from disk** on all 4 (extra shell `grep` on 2 sessions). Inspection of
     `part.state.content` showed `vcc_recall` on early tool results returned
     `[payload aged out: ...]` and exact-code `vcc_search` returned 0 hits because
     `snapshotFullPayloadMessages: 20` aged tool bodies after ~20 message slots
     (~3 user turns), not after 20 tool results. What Phase 3 genuinely proved: 20/20
     VCC cuts, real model `vcc_search`/`vcc_recall` tool invocation, and safe aged
     markers — **not** unaided recall of tool bodies outside the window.

### Phase 4 — Payload-horizon storage curve + unconfounded live recovery → default 60

- **Offline curve method:** `scripts/bench-payload-horizon.mjs` (committed `efb5887`,
  run via `node scripts/bench-payload-horizon.mjs` — intentionally not an npm script
  or CI gate; checks monotonicity and byte-identical double-run state). Feeds 60
  user turns × 4 tool results/turn through `compileCompaction` + production
  `retainSnapshotMessages` with code strings present only in tool bodies. Results
  (`20` / `40` / `60` / `100` / `150`):
  - Unaged tool bodies: 12 / 24 / 35 / 57 / 86 (of 240).
  - Approx unaged turns: **3.0 / 6.0 / 8.8 / 14.3 / 21.5** (~7 message slots/turn).
  - Serialized envelope KB: 323 / 462 / **588** / 832 / 1,152; the **1 MB warn-only**
    threshold (`MAX_SNAPSHOT_WRITE_BYTES`, warn-and-still-write in `index.ts`) is
    first exceeded at 150. Median search ms is timing-dependent (4.3–10.7 ms range,
    non-gated).
- **Unconfounded live method:** 4 fresh sessions on host v2.6.7 / plugin 2.6.6 /
  `opencode-go/deepseek-v4.1-flash`, 5 manual VCC cuts each (`keepTokens: 2500`),
  compared `PL500` (`snapshotFullPayloadMessages: 500`, 2 trials) against `CURR20`
  (`20`, 2 trials — i.e., still the pre-Phase-4 shipped value). Closed every Phase 3
  shortcut: physically deleted scratch canary directory before quizzing, dedicated
  `quiz-no-fs` agent denying read/shell/bash/edit/write (verified **0** filesystem tool
  calls and **0** code-mode fs attempts), targets asserted 0-verbatim in last window,
  and counted a code as recovered only when exact code text appeared inside a
  preceding tool part's `state.content` whose call code invoked `vcc_search`/`vcc_recall`.
- **Result:** PL500 **8/8** exact codes recovered with **8/8 verified in `vcc_recall`
  outputs** and exactly 4 recall calls per session (1/target, zero retries). CURR20
  **0/8** recovered, **8 `NOT-RECOVERED` answers, 0 fabricated codes**, with explicit
  `[payload aged out]` markers returned by the plugin. 20/20 cuts VCC-handled.
- **Decision & honest interpolation boundary:** owner chose default
  `snapshotFullPayloadMessages: 60` from the offline storage-vs-horizon tradeoff
  (~3× the `20` unaged turn horizon at ~588 KB envelopes, staying under the 1 MB warn
  line), committed in `8569879` with 5 fail-before vectors → pass. **Live runs tested
  `500` and `20`, not `60` directly** — `60` is a curve-informed default, not a
  separately live-tested arm. README also corrected `snapshotFullPayloadMessages`
  wording to message-window semantics.

### Phase 5 — Tool-argument description polish and reusable probe tooling

Live traces showed `deepseek-v4.1-flash` inside code-mode `execute` occasionally
passed `query` instead of `pattern` to `vcc_search` or `{type: "search"}` to
`vcc_recall` (cross-tool interference from OpenCode's meta `search({pattern})`), then
self-corrected on the next turn from Effect schema errors. Because `type: "result",
id: "4"` was schema-valid (a result ordinal, not an invalid call), no schema aliasing
was added (protects 1.x-frozen tool surface). Added concise field `.annotate({ description })`
guidance only (`index.ts`, `82c8ce8`), pinned by `wiring-selftest.mjs` JSON-Schema
shape + description checks (fail-before 2 description failures → pass). Also built
`scripts/probe-live-recall.mjs` (`82c8ce8`, dry-run default, `--model` + `--yes-live`
required) with `OPENCODE_CONFIG` isolation and offline-tested preflight — its **live
execution path has not yet been run end-to-end**.

## Pre-registered protocol vs what was actually executed (reconciliation audit)

Pre-registration lives in `pressure-policy-design.md` ("Proof criteria and A/B
measurement plan"). Reconciling it explicitly prevents quiet over-claiming:

| Pre-registered item | Status | Exact execution vs spec and consequence for claims |
| --- | --- | --- |
| Gate G1 opt-out byte-identity + no `context` hook `event.messages` mutation | **Met** | `selftest.mjs` and `wiring-selftest.mjs` locks green on every commit. |
| Gate G2 cut/budget/determinism invariants + fail-before vectors | **Met** | Green; every default change included observed fail-before failures before code edit. |
| G3 corpus: frozen recorded corpora + exported OpenCode sessions | **Deviated — synthetic streams only** | Used 3 LCG synthetic profiles (seeds 11/23/37), never real exported session corpora. Real-corpus counterfactual replay remains unrun. |
| G3 trigger, estimator, metrics, arms | **Partially met** | Spec asked `compaction.buffer` trigger, `countTokens`, peak pre-cut tokens, N1 `{15000,5000}` vs P1 `{5000,10000}` and `maxTokensRatio` variants. Executed fixed simulated threshold (≥51,200 est. tokens, 80% of 64k), `estimateEntryTokens` from `engine/tokenize.mjs` (not `countTokens`), reported mean context / mean tail @cut / mean window @cut / cuts / capped counts. Budgets `{2.5k,3.5k,5k,10k,15k}` ran as `keepTokens` (N1 budgets included as `keepTokens` values, not modeled as host `compaction.keep`), B0 pinned `keepTokens:0, keepMessages:6`; `maxTokensRatio` arms not run. Peak pre-cut bounded by trigger, not separately tabulated. |
| Tier A cheap cuts via `buffer: "99%"` + `maxTokens: 2000` | **Deviated for good cause** | Pilot showed `"99%"` triggers auto-compaction at ~1% window and pollutes context with native model summaries. Clean runs used `auto: false` manual cuts at default `maxTokens: 8192`. Trades "host threshold fire" realism for pure VCC-cut attribution. |
| Tier A canary placement (a) inside shrinking tail and (b) outside in prefix | **Partially met** | Placed secret codes in early tool bodies (outside last window on all 4 sessions) and user-text AuditTags (verbatim in last window on 3/4 sessions — `userTagsVerbatimInLastWindow` in run summaries). Did **not** isolate a dedicated tail-interior canary sub-quiz specifically testing what `2500` vs `6` tail size changes. |
| Tier A two-stage quiz: once WITHOUT recall prompting, once WITH tools | **Not executed** | Only one quiz per session ran, allowing tools (no separate no-tool / no-recall-prompt quiz arm). Model's autonomous choice of disk vs tools went uncontrolled in Phase 3 and was closed off in Phase 4. |
| Pre-reg claim rule 2: lower **median** post-cut replayed prompt tokens than B0 + per-cut distribution | **Not formally evaluated** | Reported G3 mean window @cut and live quiz mean prompt/step, not median post-cut replayed prompt distribution or per-session win rates on that exact statistic. Defaults changed by explicit owner decision on G3 curve + budget predictability — **do not cite pre-reg rule 2 as formally passed**. |
| Pre-reg claim rule 3: live recall-with-tools ≥ B0, target 100% on pointer-resolvable canaries, 0 broken pointers | **Mechanism proven; exact A/B contrast incomplete** | Offline losslessness proven for all arms. Live Phase 4 proved PL500 (same `keepTokens: 2500`) recovers 8/8 via `vcc_recall` with 0 fabrications, and CURR20 fails closed safely. However Phase 4 compared `500` vs `20` payload horizons (both `keepTokens: 2500`), **not** D2500 vs B0 (`keepTokens: 0`) under unconfounded conditions. Clean live `keepTokens: 2500` vs B0 recall non-inferiority was never cleanly measured head-to-head (Phase 3's B0 vs D2500 was disk-confounded). Pointers themselves never broke (0 broken-pointer events). |
| Tier B cost/cache protocol: `input` overlap check, null handling, `estCostCents` shadow USD for flat-rate subscriptions, per-session `w/n`, rule 4 cost-savings | **Mechanics partially met; cost-savings claim NOT made** | `cacheWrite` and `cost` were numeric `0` on every observed row (not null). Audit confirmed fresh `input` and `cache.read` are non-overlapping on this provider (`totPrompt = input + cache.read` consistent step-to-step). Did **not** build `Model.Info.cost` catalog price tables or compute `estCostCents` / shadow USD or `ΔestCost%` for flat-rate subscriptions (pre-reg specified a local scratch rate table for shadow list price; none was supplied). `w/2` ratios computed above for mean prompt/step and uncached `input` sums. Pre-reg rule 4 cost-savings claim is therefore **explicitly unproven**. |

## Methodology and confound ledger (reusable lessons for future probes)

1. **Distinguish mechanism losslessness from horizon coverage from model retrieval.**
   Three different layers: compiler preserves original text (`compileCompaction`),
   snapshot retains it within bounds (`retainSnapshotMessages` +
   `ageSnapshotPayloads`), and the model chooses to call the right tool instead of
   reading disk or guessing. A high final-answer quiz score can hide failures at layer
   3 (disk reads) or layer 2 (aged payloads).
2. **Grading evidence hierarchy:** model answer string alone < exact code appearing
   in a tool output < exact code appearing in `state.content` of a tool call known to
   invoke `vcc_search`/`vcc_recall` (code-mode `execute` wraps nested tool calls;
   `part.state.output` was null in v2.6.7 code-mode parts, payload text lives in
   `state.content`). Avoid counting matches in the model's own echoed search query
   strings — match the specific target secret string, not generic tokens.
3. **Cache metrics:** use `cache.read[i] / totalPrompt[i-1]` for prior-prefix reuse
   and first-request-after-cut `input` for cut-rebuild prefill. Never interpret
   `cache.read / (input + cache.read)` across steps that append large new tool outputs
   as boundary churn. Check `input` vs `cache.read` overlap per host/model before
   summing.
4. **OpenCode v2.6.7 operational facts (verified live):** `compaction.buffer: "99%"`
   means reserve 99% free → fires at ~1% window; set `compaction.auto: false` for
   clean manual-cut experiments; message API rejects `order` combined with
   subsequent `cursor` requests (HTTP 400) — pass cursor alone on follow-up pages;
   `ctx.session` plugin `SessionDomain` (`effect/session.d.ts:235` in `@opencode/plugin`
   2.6.6) exposes `compact`/`context` etc. but no paginated full-history reader, which
   is why beyond-snapshot recall remains upstream-gated.
5. **Version discipline and evidence durability:** re-run `opencode --version` and
   read resolved `node_modules/@opencode/plugin/package.json` at run time (`v2.6.7`
   and `2.6.6` for all live runs in this arc — never copied forward). Historical live
   drivers ran from ad-hoc `/tmp/vcc-tier-a/*.py` scripts and their raw JSON summaries
   currently sit under `/tmp/vcc-tier-a/` (ephemeral across reboots; discarded-pilot
   JSON was not retained, only the diagnosis summarized in the verdict). Durable
   copies of all numbers and all 8 clean session IDs are committed in the two verdict
   docs; local session DB rows can still be re-exported with
   `opencode session export <sessionID>` while the local DB retains them. We do **not**
   back-fill retroactive `live-evidence/*.jsonl` files because those would falsely
   look like machine-emitted run-time JSONL. Future approved live runs should use
   `scripts/probe-live-recall.mjs` so JSONL evidence is written at run time with
   versions attached.

## Reproducibility guide and verified re-run status

Verified on **2026-12-26 at HEAD `21ea841`** (after all default changes), offline:

- `npm run replay:pressure` — ran clean; all **18/18** data rows byte-identical to
  the tables committed in `g3-offline-replay-results.md` (budget options in this
  script are explicit per arm, so default changes do not alter its numbers; note its
  labels say `(former default)` for `10000` so label text tracks the value, not the live default).
- `npm run prove:recall` — ran clean; all **18/18** data rows byte-identical to the
  tables in `offline-recall-recovery-proof.md` (script pins explicit `50/20` and
  `2000/2000` regimes and explicit `keepTokens` arms). Takes ~25–30 s single-threaded.
- `node scripts/bench-payload-horizon.mjs` — unaged counts, approx turn coverage,
  envelope KB, >1 MB flags, retained probe counts and byte-identical double-run state
  invariant all identical to committed table; `Median search ms` column naturally
  fluctuates by a few tenths of a ms between runs (timing metric, non-gated).

Future live re-runs with the maintained harness (`scripts/probe-live-recall.mjs`,
only after explicit user approval and passing `--model` + `--yes-live`) will **not**
reproduce Phase 4's exact `PL500` vs `CURR20` contrast out of the box without an edit:
its hard-coded `DEFAULT_ARMS` are `UNAGED500` (`snapshotFullPayloadMessages: 500`) vs
`SHIPPED` (`options: {}`), and under the new defaults `SHIPPED` now means
`snapshotFullPayloadMessages: 60`, **not** historical `20`. To re-test a `20`
comparison, set one arm's options explicitly to `{ snapshotFullPayloadMessages: 20 }`.
The harness emits run-time JSONL into `docs/research/live-evidence/` and raw session
exports into gitignored `.dev-framework/live-runs/`.

## Remaining explicitly unproven or unexecuted items (handoff list)

1. Dollar-billed savings on a metered per-token API model (needs metered key,
   catalog prices / supplied shadow rate table, and pre-reg rule 4 evaluation).
2. Clean unconfounded live `keepTokens: 2500` vs `keepTokens: 0` (B0) recall
   non-inferiority comparison at fixed full-payload horizon, including the
   pre-registered two-stage quiz (without vs with recall tools) and median post-cut
   replayed prompt tokens with per-session win ratios.
3. G3 replay over recorded real exported session corpora (plus `countTokens` and
   `maxTokensRatio` arm variants if desired), rather than only synthetic LCG streams.
4. Whether `snapshotFullPayloadMessages: 60` specifically (between tested `20` and
   `500`) recovers the expected ~8.8-turn horizon band live in the same harness.
5. VCC-3 recall-horizon visibility in `/vcc-status` and consistent expired/aged vs
   not-found reporting — **implemented after this document was written** in commit
   `597aaed` (`snapshotHorizonSummary`, additive `recall horizon:` status line,
   shared `NO_SNAPSHOT_TEXT` replies on all four surfaces, and partial-horizon note
   on search replies).

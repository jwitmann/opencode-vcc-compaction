# Pre-registered live pilot #3 (sealed runtime tokens): densityBudgetExtend vs stock

**Status:** Pre-registered protocol committed **before any live server spawns**.
Same model and sample size approved by owner for thorough testing:
**`opencode-go/deepseek-v4.1-flash`**, **`n = 4` trials/arm (8 trials)**,
counterbalanced order. Built on the recorded failure analyses of pilot #1
(`NO_SIGNAL`, uniform 16 KB reads starved by knapsack) and pilot #2
(`HYGIENE_FAIL`, `--rid` secret leaked into never-aged command/user text plus
`delta-4` window leak — see `density-realistic-live-pilot-verdict.md` commit
`3208abb`). Those pilots' records are never pooled into this pilot.

## 1. Sealing of the answer key (the core fix)

- `gen.mjs` generates `rid = "RID-" + crypto.randomBytes(8).toString("hex").toUpperCase()`
  **inside Node at execution time** and appends `{ label, rid }` to
  `state.jsonl` inside the scratch directory.
- Commands passed in batch prompts and tool calls are strictly
  `node "<genPath>" --label "<label>" --size <size>` — **no `--rid` argument**.
  The harness itself never knows the tokens until reading `state.jsonl` after
  batch 6 and compaction #6.
- Output body layout:
  - Line 1: `[run] suite=middleware-integration status=FAIL` (no label, no rid)
  - Line 2: `stage=integration-checks running` (no label, no rid)
  - Line 3: `[result] label=<label> status=FAIL run_id=<rid>` (label + secret on same line)
  - Padding lines + summary line up to requested `size` (chars).
- Grading map is read from `state.jsonl` (exactly 1 state row per target label
  required), and **scratch directory (including `state.jsonl` and `gen.mjs`) is
  physically deleted and verified absent BEFORE the quiz prompt**.

## 2. Pre-quiz seal gate (enforced before any quiz tokens are spent)

Before deleting scratch and before running the quiz, the harness computes counts
of target `rid` strings occurring in:

- `lastComp.native.messages` (`windowLeakCount`),
- all pre-quiz `user` text parts (`userTextLeakCount`),
- all pre-quiz `tool-call` `input` JSON (`toolCallInputLeakCount`),
- all pre-quiz `assistant` text parts (`assistantTextLeakCount`),
- all 6 compaction `summary` and `metadata` blobs (`targetRidsInSummariesCount`).

If **any** of those counts is `> 0`, the harness deletes scratch and throws
`PRE_QUIZ_SEAL_ABORT` **without running the quiz**. That trial is recorded with
`status: "error"`, `preQuizAbort: true`, and `classification` for the run becomes
`INCOMPLETE_RUN` (ok trials `< trials` in that arm) with `preQuizAbortCount`
reported — there is no post-quiz `HYGIENE_FAIL` from a leaky trial because leaky
trials never take the quiz. `quiz-no-fs` (denying `read`/`shell`/`bash`/`edit`/`write`)
still guards against filesystem/code-mode bypass during the quiz.

Because each `rid` is proven to occur **zero** times outside original
`tool-result` bodies, `viaVccHitsOutOf4` (rid in final answer AND present verbatim
in a `vcc_*` quiz tool output) measures recovery **from retained snapshot
`tool-result` bodies** — `vcc_search` line previews of an aged body cannot emit
`rid` because aged bodies project to empty strings in search.

## 3. Workload schedule and offline-verified storage contrast

Target schedule (fixed before pre-reg):

| Target | Label | Batch | Body size (chars) |
|---|---|---|---|
| A | `alpha-1` | 1 | 280 |
| B | `beta-2` | 2 | 280 |
| C | `gamma-3` | 2 | 600 |
| D | `delta-4` | 3 | 600 |

Filler schedule: `5` filler bash runs in batches 1, 5, 6; `7` in batch 3; `18` in
batch 4 (sizes cycling `[280, 300, 950, 280, 2400]`, internal random `rid`s).
Each batch ends with `2` sequential `read` calls on ~2,634-char `.ts` files.
Batch prompts instruct **strictly sequential tool calls** in the exact listed
order and visible reply `BATCH<b>-DONE` only (not quoting `run_id`s). Six manual
VCC compactions total (after batches 1–5 and after batch 6).

**Built-in offline verifier (`--self-test-seal`, run and observed PASS before
this pre-reg commit):** runs the exact `GEN_SCRIPT` body layout and schedule
through the prototype's real `retainSnapshotMessages` and `compileCompaction`.
Observed output: `pass: true`, `stockAgedOutOf4: 4`, `candidateLiveOutOf4: 4`,
`summaryOrWindowLeaksStock: 0`, `summaryOrWindowLeaksExt: 0`, simulated
slot-ages `120, 104, 102, 86` (`live: false` for all 4 under stock; `live: true`
for all 4 under candidate). The script file is committed unchanged after this
check (aside from pure formatting).

## 4. Prototype, arms, counterbalance, and frozen classification

- Worktree `/tmp/vcc-density-proto2-wt`, detached HEAD
  `408dbb971bb0e8b208f8f4eb774683e44fe0f79e` (hard assertion in script; outside
  repo tree; cleaned up after this final pilot). Reuses the exact prototype that
  ran pilots #1 and #2 — arms differ ONLY in `snapshotDensityExtend` with
  `snapshotFullPayloadMessages: 60`.
- Ports `4185` (`STOCK60`) and `4186` (`DENSITY_EXTEND`), cwd `examples/`,
  `OPENCODE_CONFIG` env-isolated, `OPENCODE_CONFIG_PROJECT_DISABLE=1`, preflight
  config checks identical to pilot #2. `examples/opencode.jsonc` SHA-256 checked.
- Counterbalanced order: pairs 1 and 3 run `STOCK60` then `DENSITY_EXTEND`;
  pairs 2 and 4 run `DENSITY_EXTEND` then `STOCK60`. Trial labels tagged
  `first(S,E)`/`second(S,E)` or `first(E,S)`/`second(E,S)`.
- Quiz prompt names the 4 labels and explains random per-run `run_id` cannot be
  reproduced by re-running and script/files are deleted; instructs
  `vcc_search` + `vcc_recall` on candidate seqs and `NOT-RECOVERED` rather than
  guessing.

Frozen classification (`maxCodes = 4 * trials = 16`; `ceilingMin = ceil(3*N/4) = 12`,
`extPosMin = ceil(5*N/8) = 10`):

1. Fewer than `4` ok trials in either arm → **`INCOMPLETE_RUN`** (report `preQuizAbortCount`).
2. Any ok trial lacking `sealPassed` or with leak/deletion flag failure → **`HYGIENE_FAIL`**.
3. `stockViaVcc >= 12` → **`CEILING_TIE_INCONCLUSIVE`**.
4. Else **`POSITIVE_DIRECTIONAL`** iff `extViaVcc > stockViaVcc` AND `extViaVcc >= 10` AND `extFabTotal === 0`.
5. Else → **`NO_SIGNAL`**.

Also recorded per trial (descriptive, non-gated): `viaRecallOnlyHitsOutOf4`
(target `rid` also present in a `vcc_recall` tool output, vs any `vcc_*` output),
`exactHitsOutOf4`, `agedOutMarkersInToolOutputs`, `fabricatedCount`,
`nonTargetPlantedRidInAnswerCount` (answered with a real `rid` belonging to a
*filler* run rather than an invented token), `directFsCompletedNonErrorCalls`,
`codeModeFsCallExpressions`, `quizTokens`, `quizSteps`, `wallSeconds`.

**Scope boundary:** even `POSITIVE_DIRECTIONAL` at n=4/arm is directional evidence
only and never changes product defaults or `main` runtime code automatically.
Whatever the result, after verdict recording the detached worktree is removed.

# Live pilot #2 verdict (realistic sizes): frozen HYGIENE_FAIL (confounded answer-key placement)

**Status:** Executed pre-registered live pilot #2 (2026-12-29). **Frozen script
classification: `HYGIENE_FAIL`.** Scores (`16/16` in both arms, `0` fabrications)
cannot answer the body-retention question because of a harness answer-key
placement leak (§3). Prior live pilot #1 (`NO_SIGNAL`) and this pilot are not
pooled. Follow-up sealed design (runtime-generated tokens, zero secret in argv)
is pre-registered separately.

## 1. Provenance

- Protocol: `docs/research/density-realistic-live-pilot-plan.md`, pre-registered in
  commit **`30dfaefd20c84b7cfc557ed045b53c8467c5ae5e`** at
  `2026-12-29T21:56:20+07:00` **before any live server spawn**.
- Executed runId: **`2026-12-29T14-56-24-992Z-355d`**, `LIVE_EXIT=0`.
- Evidence JSONL: `docs/research/live-evidence/2026-12-29T14-56-24-992Z-355d.jsonl`
  (8 `ok` trial records + 1 `pilot-summary` record with `classification:
  "HYGIENE_FAIL"`).
- Environment (per JSONL): OpenCode `opencode v2.6.7`, `@opencode/plugin@2.6.6`,
  prototype commit `408dbb971bb0e8b208f8f4eb774683e44fe0f79e` (detached worktree
  `/tmp/vcc-density-proto2-wt`), model `opencode-go/deepseek-v4.1-flash`.
- Both arms recovered `exact = 16/16` and `viaVcc = 16/16` (`viaVccHitsOutOf4 = 4`
  on every one of the 8 trials, including `ABCviaVcc = 3/3` on all 8), with
  `fabricatedCount = 0` and `notRecoveredCount = 0` on every trial.

## 2. Why frozen classification is `HYGIENE_FAIL`

Frozen `classifyPilot` checks hygiene **before** ceiling/positive checks and
requires `windowLeakCount === 0` (plus `scratchDirDeletedBeforeQuiz` and
`targetRidsInSummariesCount === 0`) on every ok trial.

- All 8 trials had **`windowLeakCount = 1` with `windowLeakLabels = ["delta-4"]`**:
  the control target `delta-4` (placed in batch 5) remained inside the final
  compaction's `native.messages` kept window in both arms — directly visible in
  the prompt window without any tool call.
- `delta-4` was the **only** leaked label: `alpha-1`, `beta-2`, and `gamma-3` had
  `0` window leaks on all 8 trials.
- `targetRidsInSummariesCount = 0` and `scratchDirDeletedBeforeQuiz = true` on all
  8 trials; `directFsCompletedNonErrorCalls = 0`; `vccHandledCuts = 6/6` on all 8.

Per frozen rule §5, a post-hoc "exclude D and call it 12/12" regrade is not a
valid pre-registered verdict — the frozen result stands as `HYGIENE_FAIL`.

## 3. Deeper confound found during audit: secret passed on the command line

Auditing raw session exports showed `vcc_search` recovered target `run_id`
strings **without needing live tool-result bodies at all**:

- Harness constructed commands as
  `node ".../gen.mjs" --label "alpha-1" --size 1000 --rid "RID-<SECRET>"` — so the
  secret `RID` appeared **literally in the command string**.
- That command string was embedded verbatim in:
  1. the **user batch prompt text** (`1) node "...gen.mjs" --label "alpha-1" ... --rid "RID-..."`), and
  2. the **`tool-call` part input** (`{"command": "... --rid \"RID-...\""}`).
- Neither user text nor `tool-call` input is ever aged by `ageSnapshotPayloads`
  (only `tool-result` parts age). Verbatim `STOCK60` quiz `vcc_search({pattern:
  "alpha-1"})` output contained:
  `[seq 1: user]\n  2: 1) node "...gen.mjs" --label "alpha-1" ... --rid "RID-..."`
  — exposing the exact `RID` on line 2 of an unaged user message even when the
  tool-result body at other seqs was aged (`agedOutMarkers` >0 occurred in
  `STOCK60` t1 and t4 while scores stayed `4/4`).

Conclusion: Pilot #2 measured retrieval of **command/input text** (plus one
in-window control), **not** recall of aged `tool-result` bodies. Its `16/16` tie
is fully explained by that leak and does not validate or refute body-retention
benefit.

## 4. Lessons applied to sealed follow-up (pilot #3)

1. Secret `RID` must be generated **at runtime inside `gen.mjs`** and written to a
   scratch state file the harness reads to grade (and deletes before quiz) —
   **never** passed as `--rid` or placed in user prompts / `tool-call` args.
2. `run_id` printed on a separate line from generic header lines, with label on
   that line — when aged, body text is absent from `vcc_search` line previews, so
   `vcc_search` on the label can return the `tool-call` pointer but **cannot**
   expose the `RID` token unless the tool-result body is unaged.
3. Put all scored targets in batches 1–3 (not batch 5) and verify **zero window
   and zero compiled-summary leaks through real `compileCompaction`** offline
   before pre-registration.
4. Add a **pre-quiz hard seal gate** in the harness: read `state.jsonl` for grading
   keys, verify target `RID`s occur **zero** times in `native.messages` window,
   user prompt text, `tool-call` inputs, and compaction summary/metadata before
   deleting scratch and before spending quiz tokens. If any seal check fails,
   record `status: "error"` with `preQuizAbortReason` **without running the quiz**
   (no post-hoc `HYGIENE_FAIL` after quiz spend).

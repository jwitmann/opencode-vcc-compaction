# Pre-registered live pilot: densityBudgetExtend vs stock horizon 60

**Status:** Pre-registered protocol (written 2026-12-29, **before any live trial is
spawned**). Owner approved the live spend via explicit answers: model
`opencode-go/deepseek-v4.1-flash`, `n = 3` trials per arm (`6` trials total). This
commit precedes live execution; results and evidence will be appended in a
separate verdict document and JSONL evidence file (never by editing frozen rules).

## 1. Question

Does keeping compact older tool bodies live in the **off-prompt** snapshot cache
via the blind-designed `densityBudgetExtend` policy (`densityBudgetExtension` JSON
policy verbatim, prototype worktree) let a real model recover early non-window
canary codes via `vcc_search` / `vcc_recall` **more often than stock positional
`pos-60`** (same `snapshotFullPayloadMessages: 60` in both arms), with zero
fabrications and zero filesystem access during the quiz?

## 2. Isolation and prototype provenance

- **Disposable worktree only (never for release):**
  `/tmp/vcc-density-proto-wt`, local branch `exp/density-extend-proto`, commit
  **`408dbb971bb0e8b208f8f4eb774683e44fe0f79e`** on top of `fb5abfb` (contains Phase 1
  `afterSeq` paging). Worktree tracked tree must be clean at launch; prototype
  commit recorded in every JSONL record.
- **Only difference between arms:** raw plugin option `snapshotDensityExtend`
  (`false` vs `true`), passed alongside identical `snapshotFullPayloadMessages: 60`.
  Flag is read from raw `ctx.options` **outside** `buildConfig`/`configHash` so
  compiler config and cut policy are identical across arms. Offline prototype
  check on 250 steps verified `flag:false` produces byte-identical
  `retainSnapshotMessages` output to stock; `flag:true` preserved `pos-60`
  live-superset, monotonic aging, non-tool identity, `<=1.2` envelope ratio, and
  zero added `>1 MB` trip steps.
- **Scratch project & env:** both servers run with cwd `examples/` and
  `OPENCODE_CONFIG=<tmp config>` + `OPENCODE_CONFIG_PROJECT_DISABLE=1` (no Brain
  inside `examples/`; global Brain plugin layers may still load, checked via
  preflight: no `auto`/`background` compaction and `buffer` undefined on every
  config layer). Preflight requires `matches.length === 1` for our plugin package,
  exact `options` equality, `default_agent: "build"`, and `quiz-no-fs` present.
- **`examples/opencode.jsonc` never edited** (SHA-256 asserted before and restored
  if externally altered). Raw server logs and session exports go to gitignored
  `.dev-framework/live-runs/<runId>/`.

## 3. Arms, interleave, and per-trial schedule

- `STOCK60` (`snapshotDensityExtend: false`) on port `4173`, `DENSITY_EXTEND`
  (`snapshotDensityExtend: true`) on port `4174`. Both servers pre-started.
- **Interleaved trial order:** `S1, E1, S2, E2, S3, E3` (sequential execution of
  trials across concurrent servers) to pair provider latency/time-of-day drift.
- **6 canary batches of 4 files** (24 files total, 130 lines each with code on
  line 72, format `VCC-CANARY-<ARM>-T<n>Z-F<nn>-<8 hex>-END`):
  - Each batch runs on `build` agent: `Use your read tool to read each of these 4
    files: ... After all 4 are read, reply with only BATCH<b>-DONE.`
  - Manual `POST /api/session/:id/compact` (VCC native replay) after batches
    1–5 = **5 compactions**, each awaited up to 90 s for a new `completed`
    compaction message.
- **Slot-age push before 6th cut:** 4 filler prompts on `build`, each requesting
  exactly 10 **sequential** bash calls (`echo FILLER_<f>_K_<k>_$(date +%s%N)`).
  These add ~40 bash tool steps so early batch 1–2 `read` bodies move past the
  60-message-slot positional aging horizon. Then a **6th compaction** so
  `lastComp.native.messages` reflects the final cut window. Expected cuts = `6`.
- **Deterministic target selection (no cherry-picking):**
  `EARLY_CANDIDATES = ["canary-01.txt", ..., "canary-08.txt"]` (batches 1–2, read
  first in the session). Keep candidates whose exact code is **not** a substring of
  `JSON.stringify(lastComp.native?.messages || [])`, take the **first 4 in that
  fixed order**. If fewer than 4 qualify, the trial is recorded `status: "error"`
  with the eligibility booleans — never substituted with later-batch files or
  re-rolled.
- **Anti-confound hygiene at quiz time:**
  - Scratch canary directory physically removed (`rmSync`) and asserted absent
    (`scratchDirDeletedBeforeQuiz: true`) **before** the quiz prompt.
  - Quiz agent `quiz-no-fs` denies `read`, `shell`, `bash`, `edit`, `write` (`*`).
  - Quiz prompt instructs using `vcc_search` and `vcc_recall` (direct tools or
    code-mode `tools.vcc_search`/`tools.vcc_recall`), `NOT-RECOVERED` if truly
    unrecoverable, and forbids guessing.
- **Metrics recorded per trial:**
  - `exactHitsOutOf4` (exact code in final visible answer),
    `hitsAlsoInVccToolOutput` (also present verbatim in a `vcc_recall`/`vcc_search`
    tool output during quiz — code-mode or direct),
    `fabricatedCount` (answer codes matching no planted canary),
    `notRecoveredLines`, `vccSearchCalls`, `vccRecallCalls`,
    `agedOutMarkersInToolOutputs` (count of `[payload aged out:` in quiz tool
    outputs — mechanism engagement indicator: stock should emit aged markers if
    aged bodies are hit; extension should show fewer/zero on those),
    `targetsInCompactionSummariesCount` (provenance audit: how many of the 4
    target codes also survived in compaction summary/metadata text),
    `codesInNonVccQuizToolOutputsCount`, `directFsCompletedNonErrorCalls`,
    `codeModeFsCallExpressions`, `quizTokens` (input / cacheRead / output),
    `sessionTokens`, `wallSeconds`, `cutsCompleted`, `vccHandledCuts`.
  - Raw session export saved to `rawDir` for post-hoc audit.

## 4. Frozen classification rule (computed deterministically by script)

Let `a` = ok `STOCK60` trials, `b` = ok `DENSITY_EXTEND` trials, `maxCodes = 12`:

1. **Completeness:** if `a.length < 3` or `b.length < 3` → **`INCOMPLETE_RUN`**
   (partial data reported verbatim; no re-rolls or target substitutions).
2. **Hygiene:** if any ok trial has `windowLeakCount !== 0` or
   `scratchDirDeletedBeforeQuiz !== true` → **`HYGIENE_FAIL`** (no behavioral claim).
3. **Ceiling check:** `stockViaVcc` = sum `hitsAlsoInVccToolOutput` in arm `a`.
   If `stockViaVcc >= ceil(0.917 * 12) = 11` → **`CEILING_TIE_INCONCLUSIVE`**
   (stock recovers nearly everything anyway — pre-specified no-goalpost move).
4. **`POSITIVE_DIRECTIONAL`** iff all of:
   - `extViaVcc > stockViaVcc` (`extViaVcc` = sum in arm `b`),
   - `extViaVcc >= ceil(0.75 * 12) = 9`,
   - `extFabTotal === 0` (zero fabricated codes across arm `b` trials).
5. Otherwise → **`NO_SIGNAL`**.

A `POSITIVE_DIRECTIONAL` result is **directional only** at `n=3` per arm and only
justifies a follow-up TDD proposal for an opt-in (default-false) runtime flag and
larger pre-registered pilot — **it never auto-changes defaults, config keys on
`main`, or cut formats.** Any other verdict leaves runtime defaults untouched.

## 5. Pre-execution incident log (disclosed; frozen §1–§4 rules unchanged)

- First launch (pre-reg commit `4538003`, runId `2026-12-29T13-49-32-732Z-a712`)
  failed **before any quiz or treatment measurement** at the filler prompt step:
  the JS template literal in `runTrial` contained unescaped `${k}`, so JavaScript
  threw `ReferenceError: k is not defined` while building the bash command string
  (`STOCK60` t1 session `ses_d3defb963ffew8JfquWTEnkECX` errored at 74s after 5
  batches/compactions; `DENSITY_EXTEND` t1 session `ses_d3dee9736ffe0G1bk5rAJMZb6p`
  was aborted by operator `SIGTERM` cancellation at batch 6 to prevent further
  wasted API spend). Evidence file preserved byte-untouched at
  `docs/research/live-evidence/2026-12-29T13-49-32-732Z-a712.jsonl` (2 error
  records, `INCOMPLETE_RUN`, never merged into the post-fix run's JSONL or
  classification). Orphan servers on ports 4173/4174 and scratch dir
  `/tmp/vcc-density-pilot-qtjg1f` were cleaned and verified absent.
- **Disclosed fix:** one-character harness string escape — `${k}` → `\${k}` in the
  filler prompt template literal only. Verified evaluated string is literal
  `echo FILLER_1_K_${k}_$(date +%s%N)`. Arms, prototype commit `408dbb9`, model,
  target selection, hygiene checks, and frozen §4 classification thresholds are
  **byte-identical** to `4538003`. Fix committed publicly before relaunch with a
  fresh `runId`.

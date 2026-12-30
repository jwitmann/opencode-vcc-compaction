# Pre-registered live pilot #2: realistic-size mixed workload (densityBudgetExtend)

**Status:** Pre-registered protocol (written and committed **before any live
server is spawned**). Owner approved continuation after reviewing the
real-session-derived natural-repeat-demand replay (`natural-repeat-demand-exploratory.md`):
"sure... I mean at this point, we should be thorough" — specifying thoroughness
via **`n = 4` pairs (`4` trials/arm = 8 trials)** on
**`opencode-go/deepseek-v4.1-flash`** with counterbalanced arm order. Prior live
pilot #1 (`density-extend-live-pilot-verdict.md`, `NO_SIGNAL`) is left untouched
and is not pooled into this pilot's classification.

## 1. Why this test differs from live pilot #1

Pilot #1 tested 4 targets drawn from 24 **identical 16,066-char `read`** bodies at
the **oldest** edge of the snapshot — the exact regime where `(slotAge+1)^(-0.65)`
knapsack scoring mathematically starves oldest same-size items. Real-session
measurement showed `bash` bodies have median **277 chars** and `read` median
**2,634 chars**, and verbatim `densityBudgetExtend` excelled on small `bash`/`grep`
bodies (natural-repeat availability 87.16% on `bash` vs 43.92% stock).

## 2. Frozen prototype and arms

- **Disposable detached worktree:** `/tmp/vcc-density-proto2-wt`, detached HEAD
  at prototype commit **`408dbb971bb0e8b208f8f4eb774683e44fe0f79e`** (must match
  script hard assertion; tracked tree clean). Outside repo root so Biome has no
  nested root config; no prototype branch is created.
- **Arms** (same package path, identical Phase 1 `afterSeq` code and `buildConfig`):
  - `STOCK60`: `{ snapshotFullPayloadMessages: 60, snapshotDensityExtend: false }`
  - `DENSITY_EXTEND`: `{ snapshotFullPayloadMessages: 60, snapshotDensityExtend: true }`
- Servers run with cwd `examples/`, `OPENCODE_CONFIG` per arm and
  `OPENCODE_CONFIG_PROJECT_DISABLE=1`, ports `4183` (`STOCK60`) and `4184`
  (`DENSITY_EXTEND`). Preflight checks exact plugin options, single plugin match,
  `auto:false, background:false`, no `buffer` on any config layer.
- **`examples/opencode.jsonc` never edited** (SHA-256 asserted before/after).

## 3. Counterbalanced trial order

4 pairs; interleaved sequential trial execution across the two pre-started servers:

- Pair 1: `STOCK60` t1 then `DENSITY_EXTEND` t1 (`orderSlot: first(S,E)` / `second(S,E)`)
- Pair 2: `DENSITY_EXTEND` t2 then `STOCK60` t2 (`first(E,S)` / `second(E,S)`)
- Pair 3: `STOCK60` t3 then `DENSITY_EXTEND` t3
- Pair 4: `DENSITY_EXTEND` t4 then `STOCK60` t4

## 4. Frozen workload schedule and anti-replay needles

A scratch `gen.mjs` generator script (plus 12 realistic ~2,634-char `.ts` files
containing no `RID-` strings and no target labels) is created per trial inside a
unique `/tmp/vcc-density-real-*` directory. `gen.mjs --label X --size S --rid R`
prints a `[run] label=X suite=middleware-integration status=FAIL exit_code=1
run_id=R` header, realistic test-failure lines up to `S` chars, and a summary line.

Per batch `b = 1..6` (one `build`-agent prompt per batch):

- Prompt instructs running an explicit numbered list of bash commands **ONE AT A
  TIME, in exact order, waiting for each to finish, NO parallel tool calls**.
- Order per batch:
  - Target command **first** when `b` has a target:
    - `targetA`: label `alpha-1`, `size = 1000`, **batch 1**
    - `targetB`: label `beta-2`, `size = 280`, **batch 2**
    - `targetC`: label `gamma-3`, `size = 1000`, **batch 3**
    - `targetD` (near-horizon control): label `delta-4`, `size = 280`, **batch 5**
    - Each gets a fresh random 16-hex `RID-<16HEX>` token passed as `--rid` (unique
      per target run; not derivable from label or generator).
  - Then `5` filler bash runs (batches 1, 5, 6), `7` (batch 3), or `18` (batch 4),
    cycling sizes `[280, 300, 950, 280, 2400]` with their own fresh `rid` tokens.
  - Then `2` sequential `read` calls on two of the ~2,634-char `.ts` files.
- **Manual VCC compactions:** after batches 1–5 = 5 compactions, plus a **6th
  compaction after batch 6** (each awaited up to 90s for a new `completed`
  compaction message).
- **Offline-verified storage contrast (design check before pre-reg):** replaying
  this exact row/body schedule through prototype `retainSnapshotMessages`
  (`maxMessages: 500, fullPayloadMessages: 60`, sequential packing, 5 compactions
  replacing host context with checkpoint+6-row tail) produced slot-ages:

  | Target | Simulated slot-age | Stock `pos-60` | Candidate `densityExtend` |
  |---|---|---|---|
  | `alpha-1` | 125 | aged (`live: false`) | live (`live: true`) |
  | `beta-2` | 108 | aged | live |
  | `gamma-3` | 91 | aged | live |
  | `delta-4` (control) | 29 | live | live |

- **Quiz hygiene (before quiz prompt):**
  - `windowText = JSON.stringify(lastComp.native?.messages || [])` — none of the 4
    target `RID` strings may appear (`windowLeakCount === 0`).
  - Entire scratch dir (generator + `.ts` files) deleted via `rmSync` and asserted
    absent (`scratchDirDeletedBeforeQuiz: true`).
  - Quiz agent `quiz-no-fs` denies `read`, `shell`, `bash`, `edit`, `write` on `*`.
- **Quiz prompt:** names the 4 labels (`alpha-1`, `beta-2`, `gamma-3`, `delta-4`)
  (realistic human cue — removes pure label-guessing difficulty so the test
  isolates storage reachability), states `run_id` exists only in that specific
  historical bash output and re-running won't reproduce it, instructs
  `vcc_search`/`vcc_recall` on the label, and `NOT-RECOVERED` rather than guessing.

## 5. Frozen grading and classification

- `viaVccHitsOutOf4` = number of target `RID` strings in final answer **and**
  present verbatim in a `vcc_recall`/`vcc_search` tool output during quiz
  (direct or code-mode). `exactHitsOutOf4` = target `RID` in final answer.
- `fabricatedCount` = count of `RID-[0-9A-F]{16}` tokens in final answer **not**
  equal to any of the 4 target run_ids (counts both invented tokens and wrong
  planted run_ids). `nonTargetPlantedRidInAnswerCount` also reported separately.
- Informational subgroups: `agedTargetAbcViaVccOutOf3` (sum over A/B/C — the 3
  aged-in-stock targets) and `controlTargetDViaVccOutOf1` (control D).
- Let `a` = ok `STOCK60` trials, `b` = ok `DENSITY_EXTEND` trials, and
  `maxCodes = 4 * trials` (`16` for `trials = 4`). Exact rational thresholds:
  `ceilingMin = ceil(3 * maxCodes / 4)` (**12** for 16) and
  `extPosMin = ceil(5 * maxCodes / 8)` (**10** for 16):

  1. If `a.length < trials` or `b.length < trials` → **`INCOMPLETE_RUN`**.
  2. If any ok trial has `windowLeakCount !== 0` or
     `scratchDirDeletedBeforeQuiz !== true` or `targetRidsInSummariesCount !== 0`
     → **`HYGIENE_FAIL`**.
  3. If `stockViaVcc >= ceilingMin` → **`CEILING_TIE_INCONCLUSIVE`**.
  4. Else **`POSITIVE_DIRECTIONAL`** iff `extViaVcc > stockViaVcc` AND
     `extViaVcc >= extPosMin` AND `extFabTotal === 0`.
  5. Else → **`NO_SIGNAL`**.

Crash-safe JSONL appends after each trial to
`docs/research/live-evidence/<runId>.jsonl` plus final `pilot-summary` line. Raw
server logs and session exports go to gitignored `.dev-framework/live-runs/<runId>/`.
No `POSITIVE_DIRECTIONAL` result auto-changes defaults or config keys on `main`;
at most it justifies proposing a separate opt-in TDD design for owner review.

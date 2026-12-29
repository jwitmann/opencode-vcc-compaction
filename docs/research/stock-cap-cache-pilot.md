# Stock-cap `elidePriorCheckpoints` KV-cache A/B pilot — pre-registration + results

**Status: EXECUTED LIVE 2026-12-29 (runId `2026-12-29T06-15-25-491Z-a5a9`).**
Pre-registered and committed before live run at commit `02923c8`. Results in §6:
on turn-boundary-audited metrics all pre-registered primary checks pass (cache
benefit + mechanism gate + non-inferiority smoke guard); the raw script's own
summary printed `cacheBenefitSignal=false` due to a wall-clock window-margin
measurement bug in the script, documented transparently in §6.1. **Default of
`elidePriorCheckpoints` remains `false`** (single small manual-cut workload, one
model, n=3/arm).

## 1. Why this test exists (and what it is / is not)

Our offline Penro-concept study (`penro-loop-concept-borrows.md`, Part A and Part D)
found that across chained cuts at stock `maxTokens: 8192` and `keepTokens: 2500`:

- VERBATIM (`elidePriorCheckpoints: false`, the default) bounces against the 8192 cap
  (`ckTok` range ~3.6k–8.3k in the offline replay) and shares only ~2.02% of window
  tokens of byte prefix with the next cut's checkpoint (median ~10,518 uncached
  divergent-suffix window tokens).
- REFERENCE (`elidePriorCheckpoints: true`) replaces nested verbatim carry-over with
  small fixed reference markers, smoothing checkpoint size in the offline replay
  (~16.6% smaller post-LCP divergent window suffix offline), at the cost of eliding
  prior summary text inline (recoverable via snapshot recall).

Neither arm has been measured **live at stock `maxTokens: 8192`** for cross-cut
cache reuse: the earlier live pilot (`elide-prior-checkpoints-live-pilot.md`) used
`maxTokens: 32768` and `keepTokens: 0, keepMessages: 4` specifically to *bypass* cap
elision. This pilot is **tuning / default-validation of an existing opt-in knob**,
not a new mechanism, and not a window-filling threshold test.

## 2. Harness and arms

Script: `scripts/probe-stock-cap-cache.mjs` (npm shortcut `npm run probe:stock-cache`).
Adapted from the proven `probe-elide-prior-checkpoints.mjs` (that baseline script is
left byte-untouched). Both arms run the **same local repo HEAD** with no worktrees:

| Arm | `elidePriorCheckpoints` | `maxTokens` | `keepTokens` |
|---|---|---|---|
| VERBATIM | `false` | `8192` | `2500` |
| REFERENCE | `true` | `8192` | `2500` |

- `compaction.auto=false`, `compaction.background=false`; cuts fired manually via
  `POST /api/session/:id/compact` (5 cuts per trial).
- Per trial: write 20 fresh random-code canary files (~40 lines each). For batch
  `b = 1..5`, prompt `build` agent (explicit `--model opencode-go/deepseek-v4.1-flash`)
  to `read` 4 files, then cut once, then immediately run a **fixed post-cut probe**:
  `"Reply with only POSTCUT-OK and call no tools."`
  The fixed probe gives every cut a comparable first post-cut model request whose
  `tokens.input` / `tokens.cache.read` / `tokens.cache.write` come straight from the
  session's assistant rows (no derived `LCP` approximation).
- After cut 5, delete all scratch canary files from disk and run the exact same
  4-target quiz prompt as the 32768 pilot under `quiz-no-fs` (FS/shell/edit/write
  denied). Prompt mentions `vcc_search` and `vcc_recall` generically, without naming
  a specific checkpoint ordinal.

## 3. Guards (fail-safe hygiene from earlier probes)

- Every `opencode` CLI invocation (server, prompts, API calls, exports) runs with
  cwd `examples/` (Brain-free), `--model opencode-go/deepseek-v4.1-flash` on every
  `run`, `OPENCODE_CONFIG` pointing to a per-arm temp JSON config, and
  `OPENCODE_CONFIG_PROJECT_DISABLE=1`.
- Preflight via `/api/config` asserts exactly one plugin entry resolving to this repo
  root with byte-canonical exact arm options, `compaction.auto === false`,
  `compaction.background === false`, and `buffer === undefined`. On any mismatch the
  script throws before sending a single prompt.
- `examples/opencode.jsonc` SHA-256 recorded before and verified unchanged after
  (restored + warned if an external process touched it). Temporary canary dirs and
  per-arm servers are cleaned up in `finally` / signal handlers.
- Product plugin files (`adapter.mjs`, `snapshot.mjs`, `index.ts`, `engine`) verified
  clean in git before live start.
- Every result row and summary carries `opencodeVersion`, `@opencode/plugin` version,
  package version, and `pluginCommit`.

## 4. Pre-registered endpoints and decision rules (fixed before live run)

**Fixed N:** `n = 3` trials per arm (6 sessions total, 12 quiz targets per arm).
No mid-arm peeking stop; no post-hoc sample-size increase (harness hard-caps
`--trials` at 4; planned and executed N is 3).

**Mechanism gate (per arm, all trials must pass):**

1. `5/5` cuts VCC-compiled (`metadata.vccRev !== null`).
2. All 5 post-cut probe turns consist of exactly 1 assistant step and 0 tool calls.
   (Reported as `probeMechanismClean`; if any turn has >1 step or tool calls, that is
   reported explicitly as a guard failure, never silently filtered.)

**Primary cache-benefit signal (`cacheBenefitSignal`, directional pilot criterion):**
Compare cuts `2..5` only (cut 1 has no prior resident checkpoint in context).
For each trial compute the sum over cuts 2–5 of first-post-cut-step uncached input
tokens (`tokens.input`, recorded also with `cache.write` for transparency), and
aggregate `cache.read / (input + cache.read)` share on those steps.
`cacheBenefitSignal = true` iff:

1. Mechanism gate passes in all trials of both arms; AND
2. REFERENCE `cuts2..5` first-step `input` sum < VERBATIM sum in **every** paired
   trial (`pairedCuts25InputLowerCount === 3`); AND
3. REFERENCE mean first-post-cut-step `cache.read` share is higher than VERBATIM's.

**Secondary descriptive metrics (no binary pass/fail claim):**

- Per-cut checkpoint chars, `nativeWindowChars`, `<compacted-checkpoint>` nesting tag
  count, `prior checkpoint` pointer count, and `batchTokens` context sizes (checks
  whether stock `keepTokens: 2500` makes batch sizes diverge across arms).
- Whole-session uncached `input` and `cache.read` totals across batch turns + post-cut
  probe turns + quiz turns (note: quiz turns' uncached input also reflects different
  recall/search step counts and prefix positions, so totals are reported alongside,
  never instead of, the paired first-post-cut primary).
- Behavioral non-inferiority reference (`behavioralNonInferioritySignal`):
  REFERENCE `exact >= VERBATIM exact - 3` AND REFERENCE `(fabricated + wrongPlantedCode) <= VERBATIM + 1`.
  At n=3 (12 targets/arm) this is a smoke guard against gross recall breakage, not a
  powered non-inferiority proof.

## 5. Known confounders acknowledged up front

- Post-cut probes themselves add a user turn + assistant reply (~small fixed size)
  into the next batch's compacted region. Because both arms run the identical probe
  text and cadence, that addition is symmetric across arms.
- `tokens.input` vs `tokens.cache.read` accounting is provider-specific (some
  providers fold cache writes into `input` or report `cache.write` separately); raw
  components are recorded per cut in JSONL so all views can be audited from the
  committed evidence file.
- Manual cuts after uniform 4-file batches test cache behavior under frequent,
  evenly spaced cuts; they do not estimate natural user `compaction.buffer` trigger
  frequency or real-session task success.

## 6. Live execution results

- **Run command:** `node scripts/probe-stock-cap-cache.mjs --model opencode-go/deepseek-v4.1-flash --yes-live --trials 3`
- **RunId:** `2026-12-29T06-15-25-491Z-a5a9` (~4m48s wall time, finished cleanly exit 0)
- **Versions:** host `opencode v2.6.7`; `@opencode/plugin@2.6.6`;
  `opencode-vcc-compaction@1.6.0`; git commit `02923c864514d7099b118efa7b65d79aa09a590a`
- **Model:** `opencode-go/deepseek-v4.1-flash` on every `run` invocation
- **Evidence files:**
  - Raw per-trial JSONL (unchanged script output, committed):
    `docs/research/live-evidence/2026-12-29T06-15-25-491Z-a5a9.jsonl`
  - Turn-boundary audit derived from all 6 `session export` dumps (committed):
    `docs/research/live-evidence/2026-12-29T06-15-25-491Z-a5a9-export-audit.json`
  - Raw session exports and `summary.json` (local-only, gitignored):
    `.dev-framework/live-runs/2026-12-29T06-15-25-491Z-a5a9/`
- **Hygiene:** all preflight config assertions passed on both arms (single plugin
  entry at repo root with exact arm options, auto-compaction off, buffer unset);
  `examples/opencode.jsonc` SHA-256 unchanged after run; temp canary dirs deleted
  before quiz in all 6 trials and temp root removed on cleanup; `examples/` stayed
  Brain-free. No window-filling was run.

### 6.1 Dated measurement correction (script wall-clock margin bug — no re-run, N unchanged)

The executed script computed `probeSteps` and `firstPostCutStep` from assistant rows
inside `[Date.now() - 2000, probeEnd]`. Because a full probe CLI round-trip took
~2.0–2.2s, on many probe turns the `-2000ms` start margin also captured the
**pre-cut batch's final assistant text message** (which carried ~3.4k–5.9k uncached
input tokens) and placed it first in `probeSteps`. Consequently:

- `probeSteps.length` was recorded as `2` instead of the true probe turn's assistant
  count (14 of 30 recorded `postCutTurnTokens` entries show `steps: 2` in JSONL), making the
  script's `cleanMechanismTrials` equal **1/3 per arm** and its pre-registered
  `cacheBenefitSignal` print **false**.
- `firstPostCutStep` on those turns reported the *pre-cut batch reply's* token
  counts instead of the post-cut probe request's token counts (inflating REFERENCE
  cuts 2–5 input means, since REFERENCE's true post-cut requests are tiny).

**How audited metrics were obtained:** from the 6 raw `session export` JSON files
saved during the run, taking each `POSTCUT-OK` `user` message and reading assistant
rows strictly after it up to the next `user` or `compaction` row. This verified
**all 30/30 post-cut probe turns had exactly 1 assistant message and 0 tool calls** —
so the pre-registered mechanism gate genuinely passes 3/3 in both arms. The script
was then fixed (`assistantStepsForUser`, exact user-row turn boundaries, no wall-clock
margin) and that fixed logic was run offline against the 6 exports, reproducing
the audit JSON's `cuts25Input` and mechanism flags 6/6 exactly. **N was not increased
and no second live run was performed.** Below we report BOTH the raw script output
and the turn-boundary-audited values.

### 6.2 Primary cache endpoint (cuts 2–5 first post-cut model request)

Raw per-pair first-step uncached `input` and `cache.read` tokens (audited from exports):

| Paired trial | VERB cuts 2–5 `input` sum (cuts 2,3,4,5) | REF cuts 2–5 `input` sum (cuts 2,3,4,5) | REF vs VERB | VERB `cache.read` share | REF `cache.read` share |
|---|---|---|---|---|---|
| t1 | 23,737 (3385, 5186, 6649, 8517) | **6,768** (1692, 1693, 1692, 1691) | **−71.5%** | 0.5403 | **0.8033** |
| t2 | 23,707 (3386, 5147, 6653, 8521) | **13,956** (1889, **8548**, 1760, 1759) | **−41.1%** | 0.5407 | **0.5917** |
| t3 | 24,036 (3589, 5100, 6609, 8738) | **7,437** (1892, 1890, 1892, 1763) | **−69.1%** | 0.5326 | **0.7825** |
| **Mean / mean share** | **23,826.67** | **9,387.00** | **−60.6%** | **0.5379** | **0.7258** |

- Per-trial `cache.read` share = that trial's `sum(cache.read) / sum(input + cache.read)`
  over cuts 2–5; the bottom row averages those three per-trial shares (the
  pre-registered `meanFirstPostCutCacheShare` definition).
- Outlier transparency: REF t2 cut 3 hit a **provider-side full cache miss**
  (`input: 8548`, `cache.read: 0` — same ~8.55k context size as every other REF cut).
  Even with that outlier, REF t2 is 41.1% lower than VERB t2. The other 11 REF cuts
  2–5 all sit in a tight **1,691–1,892** uncached-input band, whereas VERB cuts 2–5
  range **3,385–8,738** — REF is lower in **11/12 individual cut pairs** (the single
  exception is that REF t2 cut 3 cache-miss pair, 8,548 vs VERB t2 cut 3's 5,147) and
  **3/3 trial sums**.
- First-post-cut total context tokens (`input + cache.read`) show the structural
  cause: REF stays flat at **8,543–8,605** tokens across cuts 2–5, while VERB grows
  every cut (**10,245 → 12,012 → 13,777 → 15,394** tokens on t3) as prior checkpoints
  nest inline. Because cross-cut checkpoint byte-prefix LCP is tiny (~700 chars),
  a larger resident window after each cut translates nearly 1:1 into uncached prefill.
- Raw script (contaminated window) numbers for the record: `meanCuts25FirstInput`
  REF 15,936.33 vs VERB 22,603 (`pairedCuts25InputLowerCount = 3/3`), raw script mean
  first-post-cut cache share REF 0.65 vs VERB 0.62.

### 6.3 Mechanism gate, resident size, session totals, and behavioral smoke guard

| Metric | VERBATIM (`elidePriorCheckpoints: false`) | REFERENCE (`elidePriorCheckpoints: true`) |
|---|---|---|
| VCC-handled cuts | 15/15 (5/5 in all trials) | 15/15 (5/5 in all trials) |
| True probe turns = 1 assistant step, 0 tool calls (export audit) | 15/15 (3/3 trials clean) | 15/15 (3/3 trials clean) |
| Checkpoint chars after cuts 1→5 (t1) | 5,564 → 11,258 → 16,961 → 22,664 → 28,033 | 5,550 → 5,897 → 5,892 → 5,891 → 5,887 |
| Nested `<compacted-checkpoint>` tags at cut 5 | 5 in every trial | 1 in every trial |
| Final cut checkpoint chars (mean) | 28,007.67 | **5,898.00** (4.75× smaller, −79.0%) |
| Final `native.messages` JSON chars (mean) | 28,905.67 | **6,430.00** (−77.8%) |
| Batch-1 codes inline in final native window (per trial) | **4, 4, 4** | **0, 0, 0** |
| Batch-1 codes appearing in VCC tool output during quiz (per trial) | 4, 4, 0 | **4, 4, 4** |
| Quiz exact / unverified / wrong-planted / fabricated | **12 / 0 / 0 / 0** | **12 / 0 / 0 / 0** |
| Mean quiz steps (per trial) | 1.67 (2, 2, 1) | 3.00 (3, 4, 2) |
| Total `vcc_search` / `vcc_recall` calls across 3 quizzes | 0 search / 5 recall (0 checkpoint recalls) | 4 search / 2 recall (0 checkpoint recalls) |
| Whole-session uncached `input` sum (all assistant rows, export-exact) | **236,225** (t1 82,267; t2 77,440; t3 76,518) | **181,665** (t1 58,555; t2 65,888; t3 57,222) — **−23.1%**, REF lower in 3/3 pairs |
| Whole-session `cache.read` sum (all assistant rows, export-exact) | 424,192 | 371,072 (−12.5%; smaller resident prefix) |

### 6.4 Verdict against §4 and interpretation

On turn-boundary-audited metrics, **every §4 signal is met**:

1. **Mechanism gate:** PASS (5/5 VCC cuts and 1-step/0-tool probes in all 3 trials of
   both arms). The script's own unadjusted stdout verdict was `cacheBenefitSignal=false`
   solely due to §6.1's window bug; the underlying pre-registered conditions all pass
   once measured against true turn boundaries.
2. **Cache-benefit signal:** PASS — REF cuts 2–5 first-step `input` lower in 3/3 paired
   trials (mean −60.6%) and mean first-post-cut `cache.read` share higher (0.7258 vs
   0.5379). Secondary session-wide uncached input is also lower in 3/3 pairs (−23.1%).
3. **Behavioral non-inferiority smoke guard:** PASS (`behavioralNonInferioritySignal=true`
   already in the raw script output): 12/12 vs 12/12 exact, 0 fabrications, 0 wrong
   planted codes, 0 `UNVERIFIED` in either arm.

**Mechanism insight that differs from our offline expectation:** at stock
`keepTokens: 2500` in this workload, VERBATIM did **not** bounce off 8192 cap elision
(its checkpoint tokens stayed under the token cap and instead accumulated 5 nested
`<compacted-checkpoint>` wrappers and 28k chars of inline prior summaries).
REFERENCE's win here came from **preventing nested verbatim carry-over growth**
(keeping checkpoint size flat at ~5.9k chars) — not from cross-cut byte-LCP (which
was tiny in both arms). The cost paid for that smaller context was visible: batch-1
codes were no longer inline after cut 5, so REFERENCE ran `vcc_search`/`vcc_recall`
and took ~1.3 extra quiz steps per trial — and still succeeded 12/12 cleanly with
0 fabrications. On this workload the uncached-prefill savings more than paid for
the extra retrieval turns.

**Scope limits (why default stays `false` on this pilot alone):**

- One model (`deepseek-v4.1-flash` via `opencode-go`), one synthetic 4-file-per-batch
  canary workload, manual cuts every batch, 5 cuts, n=3 per arm. DeepSeek's cached-token
  economics favor smaller resident prefixes, and cache shares also depend on provider
  prefix-cache retention (one complete cache miss and a few partial misses occurred).
- Not a window-filling or natural `compaction.buffer` trigger-frequency test, and
  pilot n=3 is directional rather than a confirmatory statistical test.
- Supported follow-up: a **conditional README note** documenting the stock-cap
  trade-off (small stable resident checkpoint + cheaper post-cut prefill vs inline
  prior-summary retention, recoverable via recall tools), leaving the default at
  `false` unless the owner decides otherwise.

# Stock-cap `elidePriorCheckpoints` KV-cache A/B pilot — pre-registration + results

**Status: PRE-REGISTERED (not yet run live).** Pre-registered 2026-12-29 after owner
explicitly approved testing `elidePriorCheckpoints` at stock `maxTokens: 8192` with
explicit model `opencode-go/deepseek-v4.1-flash`.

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

*To be appended after the run (with runId, commit, JSONL evidence path, tables, and
verdict against §4).*

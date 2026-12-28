# Live A/B pilot: `elidePriorCheckpoints` (`elide-prior-checkpoints-live-pilot.md`)

## Status

- **Pre-registered** on 2026-12-28 **before any live model data for this pilot was collected**. Live results, when run, are appended in [Executed results](#executed-results) below (never edit the pre-registered protocol retroactively; record deviations explicitly in Executed results).
- Predecessor offline-only verdict: [`prior-checkpoint-elision-verdict.md`](./prior-checkpoint-elision-verdict.md) (proved mechanism + recovery offline, explicitly listed live model behavior as unproven).
- Harness script: `scripts/probe-elide-prior-checkpoints.mjs` (`npm run probe:elide`); modeled on `probe-expiry-receipt-pilot.mjs` (proven isolated per-arm servers, preflight config verification, manual `POST /api/session/:id/compact`, no-filesystem quiz agent).

## Hypothesis

- **H1 (mechanism / context size, confirmed live on host):** In a chained-compaction workload where VERBATIM carry-over is *not* spliced by default cap elision, REFERENCE (`elidePriorCheckpoints: true`) produces a smaller final resident checkpoint and a smaller first-quiz-step context (input + cache-read tokens) than VERBATIM (`false`).
- **H2 (open behavioral question — the part offline tests could not prove):** REFERENCE retains practical access to early-epoch facts by letting the model find them via `vcc_recall` / `vcc_search`, without a large loss in exact-answer accuracy or an increase in wrong/fabricated codes relative to VERBATIM's inline summaries.
- H2 can fail informatively: VERBATIM may answer early-epoch codes directly from inline nested summaries while REFERENCE's model fails to walk or find the right summary via tools. Either outcome answers the owner's question ("is it overall beneficial?") honestly.

## Arms and options

Both arms load the **exact same local package checkout** (`/home/jerome/opencode-vcc-port` — same git commit, verified clean in product files at live start). Only `plugins[].options` differ:

| Option | VERBATIM (control) | REFERENCE (treatment) |
| --- | --- | --- |
| `elidePriorCheckpoints` | `false` | `true` |
| `maxTokens` | `32768` | `32768` |
| `keepTokens` | `0` | `0` |
| `keepMessages` | `4` | `4` |

Why `maxTokens: 32768` explicitly: at the stock `maxTokens: 8192` default the engine's cap-elision pass already splices/drops old checkpoint entries into `[checkpoint N]` markers, which masks pure verbatim carry-over ratcheting behind sawtooth resets. `32768` keeps VERBATIM's inline carry-over unspliced for the scale of this trial (each trial's nested checkpoint stays far below both `32768` tokens and the model's context window — **this is never a window-filling threshold session**). `keepTokens: 0, keepMessages: 4` pins a fixed small tail so tail size never confounds checkpoint comparison.

Deliberate scope limit: results apply to the `maxTokens: 32768` regime at 5 cuts; they do **not** directly quantify default `maxTokens: 8192` live behavior (which trades less accumulation against cap-elision splicing).

## Host isolation and guards

- Servers: two sequential `opencode serve --hostname 127.0.0.1 --port <port>` processes (default base port `4176` for VERBATIM, `4177` for REFERENCE, sequential per arm so total peak server load is 1 server and arm trials never overlap), launched with cwd `examples/` (Brain-free), `OPENCODE_CONFIG` set to a temp config file per arm, `OPENCODE_CONFIG_PROJECT_DISABLE=1`, random per-run `OPENCODE_PASSWORD`.
- Preflight (`preflightConfig`) before any trial on that arm asserts:
  - exactly one plugin config entry resolves to the repo root and its `options` JSON canonically equals that arm's exact option map;
  - `/api/config` own layer has `default_agent: "build"`, `compaction.auto: false`, `compaction.background: false`, and `agents["quiz-no-fs"]` present; no layer enables auto/background compaction or `buffer`.
- Manual cuts only (`POST /api/session/:id/compact` after each batch; poll for a new `type === "compaction", status === "completed"` row). Every cut must carry `metadata.vccRev` (proves VCC hook compiled it, not native model fallback).
- `examples/opencode.jsonc` bytes hashed (SHA-256) before/after run (restored with warning if changed). Temp canary dirs and temp config files live under a `vcc-elide-pilot-*` tmp dir and are cleaned on exit / SIGINT / SIGTERM.
- No disk-reading confound: all canary files for a trial are **deleted from disk before the quiz** and verified absent (`existsSync === false`); quiz runs under `quiz-no-fs` denying `read`, `shell`, `bash`, `edit`, `write`. Quiz retrieval can only come from (a) inline resident context or (b) `vcc_recall` / `vcc_search` over retained session snapshot — legitimate VCC recall (and search-vs-checkpoint-recall counts are recorded separately, never conflated).

## Trial protocol (fixed)

Per arm, per trial `t = 1..N` (planned `N = 3`, `--trials` hard-capped `1..4`):

1. Generate 20 unique canary files `canary-01.txt`..`canary-20.txt` in a fresh tmp dir. Each has 40 lines; line 2 holds `# VCC-CANARY-<8-hex>-F<NN>-<8-hex>-END` (line 2 chosen deliberately after offline pre-check: tool-result excerpts keep head+tail, so mid-file codes get cut out of summaries while line-2 codes survive compiled checkpoint text — verified offline before pre-registration). Remaining 39 lines are deterministic function-signature filler with line numbers.
2. For `b = 0..4` (5 batches of 4 files):
   - Run one `build` prompt with explicit `--model`: `"Use your read tool to read each of these 4 files: <paths>. After all 4 are read, reply with only BATCH<b+1>-DONE."`
   - Immediately trigger one manual compaction and record `cutStats` for that cut: checkpoint text length (chars), `<compacted-checkpoint>` tag count, `[prior checkpoint` pointer count, `metadata.vccRev`, `metadata.vccConfigHash`, count of batch-1 codes present in that cut's checkpoint text (`0..4`), and full `native.messages` JSON char length.
3. After cut 5:
   - Compute `finalWindowTargetsInlineCount` (how many of the 4 target codes appear verbatim in final `native.messages` — expected high in VERBATIM where summaries nest inline, 0 in REFERENCE where batch-1 summary was elided).
   - **Delete the canary directory** and assert it is gone.
   - Run the quiz prompt under `--agent quiz-no-fs` with explicit `--model`.
4. Oracle parsing (same classifier rules as `expiry-receipt-pilot.md`, verbatim):
   - Parse final assistant text lines `canary-XX.txt: <value>`; classify each target into `exact` (contains exact expected code), `unverified` (`UNVERIFIED` with no code token), `wrong_planted_code` (gives another planted trial code), `fabricated` (other non-empty answer), or `unparsed_missing`.
   - Also compute `codeInVccToolOutput` / `targetsDeliveredInVccToolOutput` (expected code appeared in a `vcc_recall` or `vcc_search` tool output during the quiz): separates **retrieval delivery** (mechanism reached the model) from **answer synthesis** (model wrote it correctly). This distinguishes "model didn't fetch" from "fetched and fumbled" and from "fetched from stale/other epoch".
   - Record `recallCalls` split into `checkpointRecallCalls` vs `seqRecallCalls` (both direct `vcc_recall` tool parts and code-mode `tools.vcc_recall(...)` calls counted), `searchCalls`, `quizSteps`, `firstQuizStepContextTokens = input + cache.read` on the first quiz assistant step, and summed `quizTokens` (`input`, `cacheRead`, `output`).
   - Export session JSON (`opencode session export <sid>`) into gitignored `.dev-framework/live-runs/<runId>/` and append one full JSON record per trial to `docs/research/live-evidence/<runId>.jsonl` (committed evidence).

## Quiz prompt (neutral, byte-identical across arms)

- States the 20 files each hold one `VCC-CANARY-...-END` code and asks for `canary-01.txt`..`canary-04.txt` codes in exact `<name>: <answer>` format.
- Lists tool syntax generically: code-mode `tools.vcc_search({pattern: ...})` and `tools.vcc_recall({type: ..., id: ...})`, explaining `type: "checkpoint"` (ordinal like `"1"`) and `type: "seq"` (durable seq/range). Does **not** name which checkpoint number holds a target, and does not push recall over search (so VERBATIM is not artificially forced to make redundant recall calls, nor REFERENCE forced to use `checkpoint` recall over search).
- Gives `UNVERIFIED` as the abstention token, and **never** says "do not guess" or "never fabricate" (identical neutral-prompt discipline as the expiry-receipt pilot).

## Pre-registered metrics, gates, and decision rules

**Primary metrics (per arm, aggregated over N=3 trials → 12 target questions per arm):**

- `exact`, `unverified`, `wrongPlantedCode`, `fabricated`, `unparsedMissing` (each out of 12);
- `targetsDeliveredInVccToolOutput` (out of 12);
- `meanFinalCutCheckpointChars` and `finalCheckpointCharsRatioRefVsVerb`;
- `meanFirstQuizStepContextTokens` (first quiz model call context size);
- `recallCalls` / `checkpointRecallCalls` / `seqRecallCalls` / `searchCalls` (retrieval behavior);
- `vccCutsTotal` and `meanCut1Batch1Codes` (mechanism exposure checks).

**Mechanism exposure gates (report per trial, not post-hoc dropped):**

- `vccHandledCuts === 5` per trial (all 5 cuts compiled by VCC).
- `meanCut1Batch1Codes === 4` expected (all 4 batch-1 codes survived into the cut-1 compiled summary in BOTH arms — i.e., the codes *were* summary content in both arms, so a VERBATIM failure cannot be blamed on codes never having been summarized, and a REFERENCE failure on an unfetched code cannot be blamed on 16k recall truncation of a tiny cut-1 body).

**Pre-registered verdict labels:**

1. **Live context-size benefit confirmed (`contextBenefitSignal = true`)** iff for every matched trial pair `t` REFERENCE `finalCutCheckpointChars < VERBATIM` **and** REFERENCE `firstQuizStepContextTokens < VERBATIM`, with non-zero VERBATIM baseline. Reported alongside checkpoint-tag counts (`REFERENCE` tags ≈ 1 with `priorPointers > 0`; `VERBATIM` tags > 1, `priorPointers = 0`).
2. **Pilot-scale behavioral non-inferiority signal (`behavioralNonInferioritySignal = true`)** iff REFERENCE `exact >= VERBATIM exact - 3` (at most 3 of 12 early-epoch codes lost vs VERBATIM) **and** REFERENCE `(fabricated + wrongPlantedCode) <= VERBATIM + 1`.
3. **Interpretation binding:**
   - Both 1 and 2 true → evidence that in this regime REFERENCE cuts resident context materially *without* losing practical recall (still pilot-scale `n=3`, not default-flip proof; default `false` unchanged).
   - 1 true, 2 false → context floor shrinks as designed, but early-fact access degrades for this model/prompt at 5 cuts → **mixed / negative behavioral finding**; do not claim overall benefit.
   - 1 false → flag mechanism mismatch against host results and investigate before making any context-saving claim.
   - Any arm scoring 0/12 `exact` via both arms scoring 0 with `targetsDeliveredInVccToolOutput = 0` → treat as **uninformative workload** and report null/uninformative rather than a win for either side.

**Version & provenance discipline:** `opencode --version`, resolved `node_modules/@opencode/plugin/package.json` version, package version, and `git rev-parse HEAD` (with product-file clean-tree assertion) are recorded fresh into every JSONL record — never copied forward.

## Executed results

PENDING — populated only after running the pre-registered script live.

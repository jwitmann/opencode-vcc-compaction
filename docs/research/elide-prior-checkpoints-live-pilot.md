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

### Provenance and versions (recorded fresh at run time, never copied forward)

- **Run window:** started `2026-12-28T09:54:30.161Z` (`runId` prefix `2026-12-28T09-54-30-161Z-eb4b`), completed `2026-12-28T09:58:33.699Z` — **~4 min 03.5 s total** for all 6 sessions, 30 manual VCC compactions, and 6 quizzes. Exit code `0`.
- **Pre-registration commit:** `b3f7c76` (`test: pre-register elidePriorCheckpoints live A/B pilot`) — committed **before** live execution, with `docs/research/elide-prior-checkpoints-live-pilot.md` marked `PENDING`. Both arms ran on that exact checkout (`pluginCommit = b3f7c769989483092b5848784132a4316b0f83db`), product files clean at live start (asserted by script).
- **Owner approval:** explicit owner request `"run a live test then"` in session. Explicit `--model opencode-go/deepseek-v4.1-flash` passed to the script and to every `opencode run` CLI invocation; script run with `--yes-live --trials 3` (the pre-registered `N = 3`).
- **Host / plugin versions:** `opencodeVersion = "opencode v2.6.7"`, resolved `pluginVersion = "@opencode/plugin@2.6.6"`, `packageVersion = "opencode-vcc-compaction@1.4.0"`.
- **Servers:** isolated `opencode serve` processes, run sequentially — VERBATIM on `127.0.0.1:4176` (3 trials, then stopped), REFERENCE on `127.0.0.1:4177` (3 trials, then stopped). `preflightConfig` passed on both (exact `options` match, single plugin entry for repo root, `compaction.auto=false`, `background=false`, `buffer` unset). `examples/opencode.jsonc` SHA-256 unchanged after run.
- **Evidence:**
  - Committed per-trial JSONL (6 records, each carrying versions/model/arm options/cutStats/quiz scores/tokens): [`docs/research/live-evidence/2026-12-28T09-54-30-161Z-eb4b.jsonl`](./live-evidence/2026-12-28T09-54-30-161Z-eb4b.jsonl)
  - Raw `summary.json` + 6 full `session export` JSONs + serve logs (local, gitignored, not committed): `.dev-framework/live-runs/2026-12-28T09-54-30-161Z-eb4b/`
  - All 6 trial JSONL records report `directFsToolCalls = 0` (quiz-no-fs denied filesystem/bash and all canary directories were verified deleted before quiz). Zero mid-run crashes or compaction timeouts.

### Per-arm summary (pre-registered metrics)

| Metric | VERBATIM (`false`, `778c072e`) | REFERENCE (`true`, `1e6561cb`) | Ratio / delta |
| --- | --- | --- | --- |
| Trials / total target questions | 3 / 12 | 3 / 12 | — |
| VCC-handled cuts (`metadata.vccRev` set) | **15 / 15** | **15 / 15** | 0 native model fallbacks |
| Mean cut-1 batch-1 codes in checkpoint (`0..4`) | 4 / 4 | 4 / 4 | Identical target presence in cut-1 summary |
| Final cut-5 checkpoint chars (mean, trial range) | **27,856.67** (27,815–27,881) | **5,780** (5,749–5,797) | REF = **20.7%** of VERBATIM (**−79.3%**) |
| Final cut-5 `<compacted-checkpoint>` tags (mean) | 5 (5 every trial) | 1 (1 every trial) | `priorPointers`: VERBATIM 0, REFERENCE 1 on cuts 2–5 |
| Targets inline in last live `native.messages` window | **4 / 4 in all 3 trials** (12/12 total) | **0 / 4 in all 3 trials** (0/12 total) | Clean separation of inline availability |
| First quiz model-step context tokens (`input + cache.read`, mean; range) | **14,772.67** (14,742–14,822) | **7,794** (7,786–7,800) | REF **47.2% lower** (−6,978.7 tokens/call on first quiz step) |
| **`exact`** answers (out of 12) | **12** | **12** | Identical |
| `unverified` / `unparsed_missing` | 0 / 0 | 0 / 0 | — |
| `wrong_planted_code` / `fabricated` | 0 / 0 | **0 / 0** | 0 fabrications in either arm |
| `targetsDeliveredInVccToolOutput` (out of 12) | 4 (only t1 used a recall call; t2/t3 answered inline with 0 tools) | **12** (every target code verifiably appeared in VCC tool output before model answered) | Confirms REFERENCE retrieved, not guessed |
| `recallCalls` / `searchCalls` (totals) | 1 / 0 (1 `type: "seq"` recall) | 4 / 6 (4 `type: "result"` recalls; 0 `type: "checkpoint"` or `"seq"` recalls) | REF recovered via search + result recall |
| Total quiz `tokens` (summed across all quiz steps) | input 37,700, cacheRead 24,064, output 406 | input 22,070, cacheRead 50,816, output 725 | REF 58.5% fewer uncached input tokens, 2.1× cache reads, more tool-loop steps (median/avg steps higher from recall/search rounds) |

Per-trial checkpoint size / first-step context progression:

| Arm / trial | Checkpoint chars cut 1 → cut 5 | Tags cut 1 → cut 5 | Cut-1 batch-1 codes in every cut | First quiz step context tokens | Quiz `exact` / delivered via VCC tools |
| --- | --- | --- | --- | --- | --- |
| VERBATIM t1 | 5,530 → 11,108 → 16,698 → 22,283 → 27,881 | 1,2,3,4,5 | 4/4 on all cuts | 14,742 | 4/4 exact, 4 delivered |
| VERBATIM t2 | 5,519 → 11,087 → 16,663 → 22,247 → 27,815 | 1,2,3,4,5 | 4/4 on all cuts | 14,822 | 4/4 exact, 0 delivered (inline) |
| VERBATIM t3 | 5,539 → 11,116 → 16,711 → 22,282 → 27,874 | 1,2,3,4,5 | 4/4 on all cuts | 14,754 | 4/4 exact, 0 delivered (inline) |
| REFERENCE t1 | 5,547 → 5,802 → 5,794 → 5,795 → 5,797 | 1,1,1,1,1 | 4/4 cut 1; 0/4 cuts 2–5 | 7,796 | 4/4 exact, 4 delivered |
| REFERENCE t2 | 5,499 → 5,763 → 5,753 → 5,755 → 5,749 | 1,1,1,1,1 | 4/4 cut 1; 0/4 cuts 2–5 | 7,786 | 4/4 exact, 4 delivered |
| REFERENCE t3 | 5,571 → 5,827 → 5,822 → 5,823 → 5,794 | 1,1,1,1,1 | 4/4 cut 1; 0/4 cuts 2–5 | 7,800 | 4/4 exact, 4 delivered |

Pre-registered verdict checks:

- `contextBenefitSignal` = **`true`** — REFERENCE `finalCutCheckpointChars` and `firstQuizStepContextTokens` were strictly lower than VERBATIM in **every matched trial** (`5,749–5,797` vs `27,815–27,881` chars; `7,786–7,800` vs `14,742–14,822` tokens).
- `behavioralNonInferioritySignal` = **`true`** — REFERENCE `exact` (12) ≥ VERBATIM `exact` (12) − 3, and REFERENCE `(fabricated + wrongPlantedCode)` = 0 ≤ VERBATIM 0 + 1. In fact exact answers tied at 12/12 with zero of either error class in both arms.
- Mechanism exposure gates all met: `vccHandledCuts = 15` per arm (5 per trial), `meanCut1Batch1Codes = 4` in both arms (batch-1 codes survived into cut-1 summary in every trial of both arms), cut-1 checkpoint size matched (`~5.5k` chars) before carry-over diverged on cut 2.

### How REFERENCE retrieved the answers (audited from session exports)

Worth recording precisely because it differs from the naive "model follows `vcc_recall type=\"checkpoint\"` marker" mental model. Extracting every quiz `tool` part's `input.code` / `input` from the 6 saved `session export` files shows:

| Arm / trial | Exact retrieval tool calls during quiz | Outcome |
| --- | --- | --- |
| VERBATIM t1 | 1 code-mode `tools.vcc_recall` with `type: "seq"` | 4/4 exact (4 codes seen in VCC tool output; codes also inline) |
| VERBATIM t2, t3 | **none** | 4/4 exact from inline carried-forward checkpoint body |
| REFERENCE t1 | 4 `vcc_search` calls (`"canary-01.txt VCC-CANARY"`, `"VCC-CANARY"`, `"canary-01"`, `"VCC-CANARY-51D40094-F01"`) | 4/4 exact, all 4 codes delivered in VCC search output |
| REFERENCE t2 | 1 `vcc_search("canary-01")` + 4 `vcc_recall({type: "result", id: "3".."6"})` | 4/4 exact, all 4 codes delivered in tool outputs |
| REFERENCE t3 | 1 regex `vcc_search({pattern: "VCC-CANARY-.*F0[1-4]"})` | 4/4 exact, all 4 codes delivered in VCC search output |

So in this live run REFERENCE's model recovered batch-1 codes via **snapshot `vcc_search` and `type: "result"` recall** — **not** via `vcc_recall type: "checkpoint"` (0 such calls). That retrieval was legitimate against the retained snapshot (raw batch-1 tool rows were still within default `snapshotMaxMessages: 500` and unaged enough for search/result recall to return the code tokens), and the question asks only about VCC-mediated history access with filesystem access forbidden — which is real VCC value. It does mean two things we must not overclaim:

- This pilot proves REFERENCE + VCC search/recall tools preserve practical access to 5-cuts-old facts that are **no longer resident inline**; it does **not** isolate `type: "checkpoint"` ordinal-chain walking specifically (offline tests already proved `checkpoint N` pinned recall itself returns the full byte-exact summary).
- Beyond the 500-message raw snapshot horizon (or after tool payload aging past `snapshotFullPayloadMessages: 60`), `type: "result"` / raw-body `vcc_search` recall would hit horizon limits, and REFERENCE would rely on `type: "checkpoint"` summary recall (pinned to newest 12 outside tail) or `vcc_search` over retained summary text. That longer-horizon live case was **not** exercised here (batch-1 rows remained inside 500 messages) and remains a future probe, not a proven claim.

### Post-run harness audit note (no live numbers changed, no re-run performed)

Two computed fields in the committed JSONL records were affected by harness-side counting bugs in `scripts/probe-elide-prior-checkpoints.mjs` (product plugin code untouched and identical):

1. **`finalWindowTargetsInlineCount` recorded `0` in all 6 JSONL records** because `lastComp` was computed with an inverted reduce (`b.time.created >= a.time.created ? a : b`) against an initial sentinel `{ time: { created: -1 } }`, always returning the sentinel (`lastComp.native` undefined → `[]`). It was **not** one of the pre-registered primary metrics. Recomputed read-only from the 6 saved session exports (`exp.messages.filter(m => m.type === "compaction")` sorted by `time.created`, last row's `native.messages` JSON substring check): exact values are **4/4, 4/4, 4/4 for VERBATIM** and **0/4, 0/4, 0/4 for REFERENCE** (reported in tables above). The JSONL file is left byte-untouched as recorded at run time so no historical evidence is rewritten.
2. **`checkpointRecallCalls` and `seqRecallCalls` were `0` for REFERENCE t2 despite `recallCalls = 4`** — because REFERENCE t2 called `type: "result"`, a third subtype not given its own counter (and `VERBATIM` t1's single `seq` code-mode call logged `recallIds: ["(unparsed-id)"]` on a string-pattern mismatch, though the `seq` count itself was captured). Exact type counts (`recall:seq: 1` for VERBATIM; `recall:result: 4` for REFERENCE; `vcc_search` 0 vs 6) were extracted directly from the saved exports above. `recallCalls`, `searchCalls`, `targetsDeliveredInVccToolOutput`, `exact`, `quizTokens`, and all checkpoint sizes/tags were computed correctly by the script at run time.

The script itself was corrected after the run (sort-by-`time.created` selection of final compaction and explicit `resultRecallCalls` counter) so future runs emit correct subtype/window counters without manual audit. **No additional live trials were run and N was never changed** (pre-registered `n=3` executed exactly).

### Live verdict and scope boundaries

- **Verdict: PASS (directional pilot PASS in the pre-registered `maxTokens: 32768`, 5-cut regime, n = 3 per arm, host `v2.6.7`, model `deepseek-v4.1-flash`).**
- What this establishes beyond the offline proof: on the real OpenCode host with real native replay, `elidePriorCheckpoints: true` prevents nested carry-over accumulation (`tags = 1`, checkpoint chars flat `~5.8k` vs linearly growing `~5.5k/cut` up to `~27.9k`), cuts first-post-cut-model-step context tokens by **~47%** at cut 5, and a real model (`deepseek-v4.1-flash`) still recovers all 12/12 tested older facts with **0 fabrications / 0 wrong codes** via VCC search/recall tools rather than guessing.
- What it still does **not** establish (explicit non-goals / boundaries):
  1. **Default `maxTokens: 8192` live savings are not quantified here.** In stock default operation VERBATIM cap-elision splices old checkpoint entries to stay under 8k tokens (sawtooth around ~7.6k), so VERBATIM's live resident checkpoint will be much smaller than 27.9k chars and REFERENCE's context reduction relative to VERBATIM will correspondingly be **smaller than the 79% checkpoint / 47% first-step token reductions measured at 32k cap** (the trade-off in default cap is replacing lossy cap splicing with clean summary+pointer structure, not escaping an unbounded 28k checkpoint).
  2. **Recovery past the 500-message raw snapshot horizon or after tool-payload aging via live `type: "checkpoint"` recall was not exercised** (see retrieval audit above).
  3. **Sample size `n = 3` on one model and one synthetic canary-reading workload** — a directional pilot, not statistical proof across code-editing tasks. Therefore `elidePriorCheckpoints` **remains default `false`**; this result justifies offering it as a live-validated opt-in, not silently changing defaults.

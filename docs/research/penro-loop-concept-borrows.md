# Penro Loop concept borrows — mechanism audit and offline research

- **Status:** Offline concept research complete (2026-12-29). **No product code, shipped
  defaults, checkpoint framing, or runtime behavior changed.** Adds only the standalone
  research script `scripts/study-penro-concepts.mjs` (`npm run research:penro`) and this
  document. Verdicts are offline mechanism evidence, not live task-quality or billing proof.
- **Repo / toolchain context:** `opencode-vcc-compaction` `1.6.0` at base commit `77c419d`
  (`v1.6.0`), `opencode --version` = `v2.6.7` (re-checked at run time), resolved
  `@opencode/plugin` = `2.6.6`, Node `v24.22.3` (`node:sqlite` built in).
- **Execution boundary:** zero model calls, zero live OpenCode sessions, zero network
  mutations. The local OpenCode SQLite corpus pass opened the DB `readOnly: true` with
  `PRAGMA query_only = ON` and is **aggregate-only** (file paths were used transiently in
  memory as grouping keys and are never serialized; script prints no paths, session IDs,
  or message text). Simulation parts run twice per invocation and must serialize
  byte-identically (asserted, exit 1 on mismatch).

## 1. Question and sources

Prompt: which *concepts* from [Penro Loop](https://github.com/Tranquillitatis-Lab/dsh-penro-loop)
are worth borrowing for `opencode-vcc-compaction` — explicitly **not** a faithful port of
its agent-written-summary loop. Earlier repo discussion established that wholesale adoption
is a poor fit (LLM-written summaries vs our deterministic LLM-free engine; mid-loop history
rewrites vs cut-boundary `native.messages`; plugin pressure scheduler vs VCC Brain's owned
lane). This study tested the narrower transferable ideas with primary-source reading and
offline measurement.

Primary sources read (retrieved 2026-12-29, branch `main`):

- DSH adaptation [README](https://github.com/Tranquillitatis-Lab/dsh-penro-loop/blob/main/README.md)
  and [ADAPTATION.md](https://github.com/Tranquillitatis-Lab/dsh-penro-loop/blob/main/ADAPTATION.md)
  — Apache-2.0 adaptation by Nicholas023 of upstream `muzhi-xie/penro-loop` `1.1.0`
  (upstream commit `0df6baf21df9`; adaptation tested commit `e1bb6dc`, acceptance tree
  `123b380bcf50`) on DSH `0.3.0-rc.4`.
- Paper abstract, [arXiv:2612.27532v1](https://arxiv.org/abs/2612.27532) (Xiangjin Xie,
  submitted 2026-12-16).
- Source files: [`src/context-policy.ts`](https://raw.githubusercontent.com/Tranquillitatis-Lab/dsh-penro-loop/main/src/context-policy.ts),
  [`src/policy-estimators.ts`](https://raw.githubusercontent.com/Tranquillitatis-Lab/dsh-penro-loop/main/src/policy-estimators.ts),
  [`src/presets.ts`](https://raw.githubusercontent.com/Tranquillitatis-Lab/dsh-penro-loop/main/src/presets.ts),
  [`src/policy-types.ts`](https://raw.githubusercontent.com/Tranquillitatis-Lab/dsh-penro-loop/main/src/policy-types.ts),
  [`src/prompts.ts`](https://raw.githubusercontent.com/Tranquillitatis-Lab/dsh-penro-loop/main/src/prompts.ts).

Evidence caveats from Penro's own documents (do not treat its README benchmark table as
DSH-verified or `latest`-verified):

- README states paper numbers come from upstream and predate `latest`; the roadmap
  explicitly **defers a paired live `latest` vs `experimental` vs `paper-v1` benchmark
  report** pending live validation.
- ADAPTATION.md reports 114 unit tests and two offline policy replays passing, and states
  the validation boundary explicitly: **real-model summary quality and actual cost were
  not validated**; on DSH replacements persist and disabling the plugin does not undo them.

## 2. Verified Penro mechanisms (beyond README paraphrase)

| Penro concept | Verified mechanism in source | Transferable kernel for VCC |
| --- | --- | --- |
| Cost-equivalent accounting | `computeFixedCompactionCost`: `max(1, round(inputAfter + kOut*compactOut + kRewrite*suffixRewrite))` with `kOut = rOut/rC`, `kRewrite = max(0, (rIn*cw - rC)/rC)`. `computeReworkCost` prices one extra round trip plus reloading `itemTokens` at `kIn = rIn*cw/rC`. Built-in cards: DeepSeek flash `[0.15, 0.003, 0.6]` → `kIn = 50`, `kOut = 200` (at `cw=1`); GPT-5.4 `[2.5, 0.25, 15]` → `kIn = 10`, `kOut = 60`. | Measure cut quality by **post-divergence suffix re-prefill** (`suffixRewriteTokens`), not just tokens removed — and recognize price-card ratios are model-specific (50× cache-read discount on that DeepSeek card vs 10× on GPT/Claude). |
| Reuse horizon `tau` learned from *actual re-reads* | `POLICY_PRIORS.INIT_REUSE_TAU = 10` (comment: measured p50 = 6–7 steps, `exp(-7/10) ≈ 0.5`), clamped `[4, 40]`. `observeReuse(distanceSteps)` maps distance to `min(TAU_MAX, distance)/ln(2)` and EWMA-updates with α = 0.25 and step damping ±8. In `experimental`, an archive miss (`isArchiveMiss`) boosts `tau` target by `1.35` and feedback decays by `0.9`/turn (half-life ≈ 7 turns). | Learn retention from **observed archive read-backs and misses**, not from prose keyword mentions alone. |
| Active-work protection as prefix optimum | In `PolicyController.decide`, for active-work nodes it scans prefix length `k` maximizing `tau*netCumD(k) - E_rework(k)` where reuse probability decays as `q = exp(-stepsAgo / tau)`. `inventoryContext` partitions into `done` (before latest user message), `active` (after latest user message), and `summary`; latest request stays protected. Physical `hardUrgent` braking valve overrides economics. | Non-positional retention driven by steps-since-last-reuse (for fixed budget `B`, keeping top-`B` by smallest `stepsAgo` is mathematically identical to top-`B` by `exp(-stepsAgo/tau)` for any `tau > 0`). |
| Ingress offload gating | `shouldOffloadMeasuredIngress` compares `D*carryFactor` against `qOffload * reworkCost`, where `qOffload` is a Beta-Binomial posterior (`alpha=1, beta=9` cold prior → `q0=0.10`, effective sample cap 20, bounded by uncertainty floor and `OFFLOAD_Q_MAX=0.85`). | Previews + expected re-read probability, not raw size alone, decide whether offloading a big tool output pays. Belongs to context-request/TRIM lane (VCC Brain on OpenCode), not our compaction hook. |
| Explicit fidelity contract | `fidelityContract` (5 lines, quoted below) + `lightModel = { preset: 'latest', lambda: 2, fidelityContract: true }`. | A short, stable statement of what summary entries must preserve and when to check original evidence. |
| Contiguous-span & pool boundary guards | `validateDeletionBoundary` accepts only contiguous slices within authorized `summary` / `work` slices (or valid piggyback); cannot interleave arbitrary holes or split work groups. `experimental` adds tail `correction: true` (append a correction instead of rewriting long cached prefix) and non-shrinking `override: true`. | Analogous in spirit to our existing tool-pair closure (`adapter.mjs:770-787`) and append/new-checkpoint-at-cut model: never rewrite already-issued history mid-loop. |

`fidelityContract` verbatim (Apache-2.0, © Penro Loop contributors, from `src/presets.ts`):

```text
Preserve the latest request and all binding constraints.
Keep exact names, numbers, units and source references.
Distinguish observations from assumptions and proposals.
Record unresolved questions, failures and next actions.
Check original evidence before correcting a fact.
```

Note that `lightModel` is **not** a cheaper summarizer model call — it is a policy preset
(`lambda: 2` conservatism multiplier plus the five-line contract).

## 3. Constraints inherited from this repo (prior decisions and specs)

- **Pressure/TRIM lane stays out of this plugin.** `docs/research/pressure-policy-design.md:41-60`
  records that pressure-ratio scheduling by a second plugin is unwanted under VCC Brain
  coexistence and that Phase 5 closed cache-cost gating as "measured and not justified"
  (OpenCode live corpus 93.64% exact cache hit share; cut-penalty uncached prefill 2.22%).
- **Payload horizon counts message slots, not tool results.** `.vcc-brain/specs/recall-horizon.md`
  and `snapshot.mjs:797` (`ageSnapshotPayloads`): `keepFull` counts all cleaned message rows
  (default `snapshotFullPayloadMessages: 60` ≈ 35 tool bodies on 7-slot turns), ages ONLY
  `tool-result` parts to `result: null, aged: true`, and is **monotonic** (`part.aged !== true`
  guard — aged parts never un-age). Text parts never age.
- **`keepTokens` precedence.** `adapter.mjs:489-500`: default `keepTokens: 2500` applies when
  neither knob is set; passing an explicit positive `keepMessages` disables it (`keepTokens`
  becomes `0`) unless `keepTokens` is explicitly supplied. Study Part A uses `buildConfig({})`
  defaults (`keepTokens: 2500`, `maxTokens: 8192`).
- **Sawtooth was already noted qualitatively; cross-cut prefix LCP was not.** `docs/research/prior-checkpoint-elision-verdict.md:81,96`
  noted default `maxTokens: 8192` verbatim checkpoint tags sawtooth (`1,2,3,1...`) around
  ~7.6k tokens because cap elision drops old checkpoint entries. That record measured
  resident size, not cross-cut byte-prefix alignment. Its live follow-up
  (`elide-prior-checkpoints-live-pilot.md:116-122`) ran at isolated `maxTokens: 32768` and
  measured post-cut first-quiz context (`input + cache.read` combined) and summed quiz
  `cacheRead` (`24,064` verbatim vs `50,816` reference, with reference making more
  tool-loop steps) — not cross-cut divergence point or immediate post-cut uncached prefill.
- **Checkpoint marker format is persisted identity.** Changing `frameCheckpoint` framing,
  `RECALL_GUIDE` placement, or `HEADER-LINE` format breaks shipped summary/checkpoint
  recognition expectations and requires owner approval (`AGENTS.md` Ask first). All layout
  manipulations in this study are **string-only offline counterfactuals** on emitted text.

## 4. Offline measurements (`scripts/study-penro-concepts.mjs`)

Reproduce (default `--parts 200000`; add `--skip-db` to skip the local corpus pass):

```sh
npm run research:penro
# or: node scripts/study-penro-concepts.mjs --parts 200000
```

Output is JSON (`meta`, `partA`..`partD`). In addition to the script's internal double-run
assertion on Parts A/B, two separate OS process invocations were compared with `cmp` and
produced byte-identical full JSON output (including Part C's fixed-high-water DB scan).

### Part A — cross-cut checkpoint prefix alignment (production `compileCompaction` + `retainSnapshotMessages`)

16 chained native-replay cuts, 10 tool-bearing steps per cut (plus assistant notes), `keepTokens: 2500`
(default) and `keepMessages` fallback per production config. LCP = longest common byte prefix of
consecutive emitted `out.checkpoint` strings, converted to estimated tokens with
`estimateEntryTokens`. Window tokens estimate all text, tool-input JSON, and tool-result values in
`out.nativeMessages` (checkpoint message first, then verbatim tail).

Fixed-header counterfactual replaces the header with an identical fixed 80-char padded string
in both checkpoints (equal width in both, avoiding a shorter-placeholder length artifact).

| Arm (16 cuts, 15 consecutive pairs) | Checkpoint `ckTok` range | Median window tok | Median raw LCP / window tok | Fixed-header counterfactual LCP / win | Header-at-end counterfactual LCP / win | Median divergent window suffix tok (raw → header-at-end) | Median post-header common prefix chars |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Default (`maxTokens: 8192`), unique file paths | 3,624..8,293 | 10,740 | **2.02%** | 2.09% | 1.86% | 10,523 → 10,540 | 4 |
| Default (`maxTokens: 8192`), recurring 24 paths | 3,623..8,293 | 10,735 | **2.02%** | 2.09% | 1.86% | 10,518 → 10,535 | 4 |
| `elidePriorCheckpoints: true` (`maxTokens: 8192`), recurring paths | 6,429..6,451 | 9,001 | **2.54%** | 2.57% | 2.30% | 8,772 → 8,794 | 29 |
| Uncapped (`maxTokens: 64000`), recurring paths | 3,624..61,425 | 31,734 | **2.80%** | 2.80% | 2.73% | 30,847 → 30,869 | 2,206 |

Mechanism (all numbers below are emitted in the script's JSON — `rawLcpChars*` and `cutDetails`):

1. **The volatile header line is NOT the main blocker — fixing or moving it gives negligible
   gain (negative result).** Constant checkpoint preamble + `<compacted-checkpoint>` +
   `RECALL_GUIDE` end around char ~680. Raw LCP char min/median/max is **707 / 722 / 722** in
   default arms, stopping inside the header line
   `[opencode-vcc-compaction ...: N messages -> M entries]` (`adapter.mjs:851`). Replacing it
   with an equal-width constant header nudges median LCP from **2.02% to only 2.09%** (moving
   it to the end gives 1.86%). Reason: immediately after the header, only **4 characters**
   (`\n\n[`) are common at the median cut pair (`postHeaderLcpCharsMedian = 4`).
2. **Why the first entry differs — verbatim default (`elidePriorCheckpoints: false`):** at
   default `maxTokens: 8192`, `cutDetails` shows cap elision varying per cut. Cut 1 is uncapped
   (`inputTokens: 3,803`, `regionTokens: 3,854`, `capped: false`) and starts its body with
   `\n\n[user]\nsession kickoff...`. Cut 2 (`inputTokens: 10,144` → `regionTokens: 8,065`,
   `capped: true`, 14 tool rows elided, `ckTok: 8,293`) starts its body with
   `\n\n[14 tool/result entries elided: seqs 23-44]\n\n[system]...`. Cut 3 (`inputTokens: 14,391` →
   `regionTokens: 3,381`, `capped: true`, 19 tool rows elided, `ckTok: 3,624`) starts with
   `\n\n[1 earlier entries elided: seq 69]\n[checkpoint 2]\n\n[19 tool/result entries elided:
   seqs 57-87]...`. Cut 4 swings back to `[12 tool/result entries elided: seqs 91-109]` before
   `[system]`. Every cut's opening elision-marker types, counts, and seq ranges differ, breaking
   byte-prefix identity right after `\n\n[`, while `ckTok` swings across 3,623..8,293.
3. **Why it ALSO stops early in reference mode (`elidePriorCheckpoints: true`):** this arm
   stays uncapped and flat (`regionTokens` 6,248–6,250, `capped: false`), and raw LCP char
   min/median/max is **707 / 762 / 763** (char 707 is the cut-1→cut-2 transition from a plain
   first body to a checkpoint-marker first body). From cut 2 onward, `postHeaderLcpCharsMedian`
   is exactly **29 chars** = `\n\n[system]\n[prior checkpoint` — divergence hits the changing
   ordinal digit (`prior checkpoint 1` vs `prior checkpoint 2`, with `id="1"` vs `id="2"`
   ~40 chars later). Past the marker line, each cut also compiles a different epoch's delta.
4. **Scope of the % metric:** this is common prefix of the **conversation message window**
   (checkpoint + tail), not total provider request cache hit share — the invariant
   system/tools preamble sent ahead of messages remains prefix-cacheable across cuts. Still,
   because `nativeMessages[0]` IS the checkpoint and the verbatim tail follows it, divergence
   at ~2% of window tokens means the remaining ~8.8k–10.5k tokens of the post-cut message list
   sit *after* the first changed character and cannot be served from prior KV cache position.

### Part B — positional vs causal reference-aware payload aging at equal budget

- **Policies:** `pos K` calls production `ageSnapshotPayloads(stored, K)` on a running list
  (K = 20, 60, 100). `reference-aware` keeps an unaged `tool-result` row unaged iff it is in
  the current top-`B` by smallest `stepsAgo = i - lastSignalIndex` (ties → newer birth);
  otherwise it is aged (`result: null, aged: true`) **permanently** (monotonic, same rule as
  production). As noted in §2, top-`B` by smallest `stepsAgo` equals top-`B` by
  `exp(-stepsAgo/tau)` for any `tau > 0`.
- **Causal signal and budget parity:** policy sees only `PAYLOADKEY-n` tags appearing in text
  of messages at index `<= i` (never future demand events); an item's default signal index is
  its birth index. `refBudget` is set to the mean unaged tool-result count of positional-60 on
  the same trace and rounds to `12` in all three workloads — measured mean unaged counts are
  **11.85 vs 11.85** and mean retained body text **11.8 KB vs 11.8 KB** for pos-60 and
  reference-aware respectively.
- **Ground-truth demand oracle:** each of the tool outputs carries a unique tag; a later
  scheduled demand query at index `atIndex` checks whether *that exact historical tagged body*
  is still unaged in the store (not merely whether a newer read of the same file exists).
- **Three workload regimes:** (1) maintained working set (30% hot items get 3–7 touches
  spaced 15–39 message slots apart, demand 5–34 slots after last touch; 70% cold items have
  0 touches and demand at birth+40..540); (2) stale-signal boundary (same touch chains, but
  demand 150–300 slots AFTER last touch); (3) memoryless null where mention count/timing
  and birth-anchored demand lag (`birth + lag`) are drawn **independently** — `atIndex` never
  references mention times in the null arm. Each regime has 480 demands split into mentioned
  vs cold-unmentioned cohorts (column `n` below).

| Workload | Policy | Overall demand coverage | Mentioned cohort coverage (n) | Cold unmentioned coverage (n) | Mean unaged results / KB |
| --- | --- | --- | --- | --- | --- |
| Maintained working set | pos `fullPayloadMessages: 20` | 0.83% | 0.00% (111) | 1.08% (369) | 3.98 / 4.0 KB |
| Maintained working set | pos `fullPayloadMessages: 60` | 6.88% | 2.70% (111) | 8.13% (369) | 11.85 / 11.8 KB |
| Maintained working set | pos `fullPayloadMessages: 100` | 18.75% | 27.03% (111) | 16.26% (369) | 19.59 / 19.5 KB |
| Maintained working set | **reference-aware top-12** | **12.71%** | **35.14%** (111) | **5.96%** (369) | **11.85 / 11.8 KB** |
| Stale-signal boundary | pos `fullPayloadMessages: 20` | 0.83% | 0.00% (120) | 1.11% (360) | 3.98 / 4.0 KB |
| Stale-signal boundary | pos `fullPayloadMessages: 60` | 4.79% | 0.00% (120) | 6.39% (360) | 11.85 / 11.8 KB |
| Stale-signal boundary | pos `fullPayloadMessages: 100` | 9.17% | 0.00% (120) | 12.22% (360) | 19.59 / 19.5 KB |
| Stale-signal boundary | reference-aware top-12 | 3.54% | 0.00% (120) | 4.72% (360) | 11.85 / 11.8 KB |
| Memoryless null | pos `fullPayloadMessages: 20` | 0.83% | 0.00% (356) | 3.23% (124) | 3.98 / 4.0 KB |
| Memoryless null | pos `fullPayloadMessages: 60` | 11.87% | 10.11% (356) | 16.94% (124) | 11.85 / 11.8 KB |
| Memoryless null | pos `fullPayloadMessages: 100` | 27.50% | 25.56% (356) | 33.06% (124) | 19.59 / 19.5 KB |
| Memoryless null | reference-aware top-12 | 12.50% | 10.96% (356) | 16.94% (124) | 11.85 / 11.8 KB |

Interpretation and limits (do not overclaim from synthetic workloads):

- **Where reference-awareness genuinely works:** for actively maintained working sets whose
  demand follows a recent touch within ~34 message slots, reallocating the SAME unaged budget
  lifts mentioned-item coverage from **2.70% → 35.14%** (13×) and overall coverage from
  **6.88% → 12.71%**. It pays for that by retaining fewer never-mentioned cold items
  (8.13% → 5.96%).
- **Where it fails:** once the last touch is 150–300 message slots before demand, mentioned
  coverage is **0% for every policy** (an item cannot stay in a 12-item top-B budget through
  150–300 silent message slots — ~30+ newer tool outputs displace it first), and reference-aware
  overall coverage drops below positional (3.54% vs 4.79%). On the memoryless null, separation
  is noise-scale (12.50% vs 11.87% = 60 vs 57 hits out of 480, ~3 demands difference).
- **Not a free substitute for horizon size:** simply widening positional `60 → 100` reaches
  18.75% overall on maintained working set, beating reference-aware top-12 (12.71%) — at
  **1.65×** the unaged budget (19.59 vs 11.85 bodies). Reference-aware is a budget reallocation
  lever for a specific reuse regime, not a strictly dominant policy.
- **Real-world caveats:** (a) text mentions of a tag are a *proxy* signal; Penro's estimator
  learns from **actual archive read calls**, which are much stronger signals. (b) For plain
  `read` of an unchanged file on disk, a fresh `read` puts a fresh unaged body in the tail, so
  losing the OLD body rarely hurts — our exact-tag oracle is most relevant to non-reproducible
  outputs (e.g. one-off `bash`/test/build logs) or changed files. (c) Absolute coverage numbers
  are artifacts of this synthetic lag mix and must not be quoted as expected recall rates.

### Part C — bounded local OpenCode DB aggregate audit (reuse gaps and tool mix)

Newest-first rowid scan of 200,000 parts (with a fixed initial `max(rowid)` high-water mark),
read-only `query_only = ON`:

| Metric | Value |
| --- | --- |
| Parts scanned / tool parts (`type: "tool"`) | 200,000 / 46,624 |
| `read` tool calls (completed with string output: 13,504) | 14,350 (30.78% of tool parts) |
| `bash` tool calls | 12,563 (26.95% of tool parts) |
| Non-`read` share of tool parts (includes edit/write/etc.) | 69.22% |
| Repeat-`read` events of the same `filePath` within a session (in scan window) | 11,116 |
| Position distance in newest-first distinct-message order (adjacent distinct messages = gap 1; strictly-between messages = gap−1; same-message repeats with gap 0 excluded) between consecutive reads of same `filePath` (counted over all `read` calls with `filePath`, not only the completed-output subset): p10 / p25 / p50 / p75 / p90 / p95 | 1 / 1 / 5 / 36 / 134 / 271 |
| Share of repeat reads with gap > 20 / > 60 / > 100 message slots | 32.06% / **18.67%** / 12.89% |

Interpretation and limits:

- Median inter-read gap (`p50 = 5` message rows) is tiny, but a heavy right tail means
  **18.67%** of repeat reads happen more than 60 message rows after the previous read — so a
  strictly positional 60-slot payload horizon ages the earlier body before the next touch
  in roughly 1 in 5.4 repeat-read cases (and 20/60 slot values are *cleaned message* slots in
  VCC vs *distinct DB message IDs with parts in scan* here — comparable magnitude, not an
  exact 1:1 mapping).
- **Crucial non-equivalence:** a repeat `read` gap is NOT a `vcc_recall` miss. The model can
  and usually does re-read from disk (exactly the disk-read confounder documented in Tier A /
  `recall-horizon.md`), which refreshes the tail regardless of snapshot aging. And 69.22%
  non-`read` parts is NOT a count of non-reproducible outputs (edit/write results also point
  at files on disk); only `bash` (26.95%) and similar command outputs are clearly not
  refreshable by one plain file read.
- This scan measured **tool-call events, not `vcc_recall`/`vcc_search` invocations** — it
  bounds neither true recall miss rates nor true recall-age demand.

### Part D — Penro cost-accounting sensitivity on Part A divergence

Uses Penro's `computeFixedCompactionCost` on Part A arm 2 (`default recurring-24-paths`):
`inputAfter = median window tok (10,735)`, `suffixRewriteTokens = median divergent window tok
(10,518 raw vs 10,535 header-at-end)`, `compactOut = 400` tokens (assumed summary-turn output
proxy — VCC itself runs no summary LLM turn, so this is only to instantiate Penro's formula).

| Model card | `cw` | `kIn` | `kRewrite` | `kOut` | Penro fixed cost raw (cached-tok equiv) | Penro fixed cost header-at-end | Delta (raw − end) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `deepseek-v4.1-flash` `[0.15, 0.003, 0.6]` | 1.00 | 50.0 | 49.0 | 200.0 | 606,117 | 606,950 | **−833** |
| `deepseek-v4.1-flash` | 1.25 | 62.5 | 61.5 | 200.0 | 737,592 | 738,638 | −1,046 |
| `gpt-5.4` `[2.5, 0.25, 15]` | 1.00 | 10.0 | 9.0 | 60.0 | 129,397 | 129,550 | −153 |
| `gpt-5.4` | 1.25 | 12.5 | 11.5 | 60.0 | 155,692 | 155,888 | −196 |
| `claude-sonnet-4-6` `[3, 0.3, 15]` | 1.00 | 10.0 | 9.0 | 50.0 | 125,397 | 125,550 | −153 |
| `claude-sonnet-4-6` | 1.25 | 12.5 | 11.5 | 50.0 | 151,692 | 151,888 | −196 |

- Confirms quantitatively that **moving the header to the end is a negative/side-effect-free
  non-improvement** (negative delta = header-at-end is slightly *more* expensive, because its
  LCP is 17 estimated tokens shorter).
- Shows why Penro's controller is conservative on its DeepSeek card: `kRewrite` is 49–61.5
  cached-token equivalents per divergent suffix token vs 9–11.5 for OpenAI/Claude cards, and
  suffix rewrite (`~10.5k × 49 ≈ 515k`) dominates its fixed cost (~85% of 606,117).
- **Units warning:** these are Penro abstract cached-token-equivalent list-price units, NOT
  USD savings and NOT measured cache behavior. Phase 5 (`pressure-policy-design.md:96-98`)
  found strict-cohort shadow USD moved `+6.32%` opposite to main-cohort prompt savings, and
  live provider cache granularity/TTL/block alignment are not modeled here.

## 5. Concept-by-concept verdicts

1. **Cross-cut prefix stability — REAL phenomenon measured, header-relocation hypothesis
   falsified; best near-term lever is testing an existing opt-in flag on cross-cut cache.**
   - Cross-cut common prefix of `native.messages` is only ~2.0% of conversation window tokens
     under default settings because the first entry after `RECALL_GUIDE` changes every cut
     (cap-sawtooth alternating layouts in verbatim mode; incrementing ordinal in reference mode).
   - Moving or constant-izing the header does NOT help (Part A/D negative result). Do not
     pursue header relocation, and do not touch checkpoint framing for this.
   - What DID measurably reduce post-cut divergent suffix without any code change is the
     already-shipped `elidePriorCheckpoints: true` option: it eliminates the 8192 cap sawtooth
     (`ckTok` range narrows `3,623..8,293 → 6,429..6,451`), lowers median window tokens
     (`10,735 → 9,001`), and cuts median post-LCP divergent window tokens from **10,518 to
     8,772 (−16.6%)** in this 16-cut replay. Caveat: that comes with the known reference-mode
     trade-off (prior checkpoint bodies live in snapshot markers rather than inline — see
     `specs/prior-checkpoint-carryover.md` chain semantics and its live pilot).
   - **Recommended next research step (requires explicit owner approval + `--model` + cwd
     `examples/`):** a small pre-registered live A/B of `elidePriorCheckpoints: false` vs
     `true` at **stock `maxTokens: 8192`** (the prior pilot ran `32768` specifically to avoid
     cap elision, so stock-8192 sawtooth behavior is unmeasured live) measuring per-cut
     immediately-following-step `cache.read` vs uncached `input` and `cache.write` tokens,
     plus recovery exactness. Uses only existing code — no new feature needed to test it.
2. **Reference-aware (`tau`-style) tool-payload retention — mechanism proven in one regime,
   NOT ready to build; next step is measuring real recall demand, not text mentions.**
   - Works at fixed budget only when reuse touches are frequent and demand follows the last
     touch within tens of message slots (Part B maintained working set); loses its advantage
     when signals go stale and adds monotonic-policy complexity to `ageSnapshotPayloads`.
   - Before any implementation proposal, collect the Penro-style ground truth Penro itself
     uses: **observed archive accesses and misses**. For us that means target `vccSeq` / age
     distribution at real `vcc_recall` calls, `vcc_search`→`vcc_recall` chains, and
     aged-payload / expired receipts (aggregate-only counts first, no content logging).
     Only if aged/expired misses cluster shortly after prior touches on non-reproducible
     outputs would reference-aware retention be worth a TDD prototype behind a default-off
     flag. Any change stays compatible with the monotonic `aged: true` invariant.
3. **Fidelity contract — conceptually compatible, low expected marginal gain right now.**
   - Our checkpoints already carry `RECALL_GUIDE` and `(seq N)` pointers telling the model to
     recall exact log entries. Penro's five-line contract's most transferable line for
     summaries is "Check original evidence before correcting a fact" — but VCC summaries are
     compiled deterministically, not authored by the model from memory, so the contract's
     main job (stopping a model-written summary from drifting) mostly does not apply.
   - Where it could apply is model *behavior after* a cut (distinguishing verified facts
     recovered via `vcc_recall` from assumptions; preferring windowed `vcc_recall` `query`/`offset`
     over re-running side-effectful commands). However our pre-registered expiry-receipt
     wording pilot (`expiry-receipt-pilot.md`) found a **null behavioral effect** of receipt
     wording (0 fabrications in both arms). Hold prompt tweaks unless #2's real-demand audit
     shows a concrete failure mode; and never edit `RECALL_GUIDE` or marker text casually
     because they sit inside the persisted checkpoint body.
4. **Online economic cut scheduling / ingress offloading / mid-loop `replace` — REJECT for
   this plugin (stays rejected by architecture and prior decision).**
   - Model-authored fold summaries and `compaction/prune` surface rewrites contradict our
     deterministic LLM-free checkpoint contract and mutate history mid-loop.
   - Ingress offload gating and pressure scheduling belong to VCC Brain's `context` TRIM lane
     on OpenCode (coexistence locked by user decision; Phase 5 closed cache-cost gating).
   - Penro's contiguous-span guard and active-user-request protection are already represented
     in our lane by tool-pair closure (`adapter.mjs:770-787`) and the `keepTokens`/`keepID` tail.

## 6. Summary ledger of falsified vs supported hypotheses

| Hypothesis | Verdict | Evidence |
| --- | --- | --- |
| Moving or constant-izing volatile checkpoint header materially raises cross-cut LCP | **Falsified offline** (equal-width fixed header gives negligible 2.02% → 2.09%; header-at-end is lower at 1.86% and higher Penro fixed cost) | Part A (`fixedLcpWindowFrac` 2.09%, `endLcpWindowFrac` 1.86% vs raw 2.02%; post-header common prefix 4 chars) + Part D negative delta |
| Cross-cut conversation-window byte-prefix alignment is small under stock defaults | **Supported offline** (~2.02% median under default; ~2.54% with `elidePriorCheckpoints: true`) | Part A LCP char inspection (707–762 chars) and cap sawtooth `3.6k..8.3k` tokens |
| `elidePriorCheckpoints: true` reduces post-cut divergent suffix tokens on stock 8192 cap | **Supported offline** (median 10,518 → 8,772 window tok, −16.6%; sawtooth flattened); **not yet measured live for post-cut cache tokens at 8192** (superseded by live follow-up below, 2026-12-29) | Part A + prior live pilot scope (`elide-prior-checkpoints-live-pilot.md`) |
| Reference-aware payload retention dominates positional at equal budget | **Rejected as general claim**; supported ONLY for maintained working set with short touch→demand lag; worse on stale-signal boundary | Part B three-workload comparison at identical 11.85 unaged bodies / 11.8 KB |
| Penro's live/benchmark results validate its DSH summary quality and dollar savings | **Unestablished by sources read** (upstream paper numbers; `latest` live paired report deferred; ADAPTATION.md explicitly excludes real-model quality/cost) | README roadmap, ADAPTATION.md validation boundary |

## Live follow-up (2026-12-29, post-publication note)

The owner approved testing the stock-`maxTokens: 8192` `elidePriorCheckpoints` cache
A/B; protocol, live results, and a measurement correction note are in
`stock-cap-cache-pilot.md`. Headline: live `REFERENCE` cut cuts-2–5 first-post-cut
uncached input by **60.6% mean** (turn-boundary export audit; −71.5% / −41.1% / −69.1%
paired) and final checkpoint chars by **79%**, with 12/12 quiz exact in both arms —
but the driver was **preventing nested verbatim checkpoint growth** (VERBATIM grew
to 28k chars with 5 nested tags under stock `keepTokens: 2500` and never hit the 8192
cap-elision sawtooth in that workload), not cross-cut byte-LCP. Default unchanged.

## Cross-project provenance: Live Compact ≥1.3.0 DID incorporate Penro Loop (2026-12-29 note)

Added after owner asked whether Live Compact had borrowed from Penro — checked against
the unpacked `dsh-live-compact@1.3.5` release tarball (`/tmp/lc-1.3.5-audit/package`,
SHA-256 provenance recorded in `live-compact-135-audit.md`):

- **Explicit attribution:** tarball `NOTICE` states *"DSH Live Compact 1.3.0 incorporates
  portions of Penro Loop v1.2.0 by Xiangjin Xie (向近) ... Penro Loop: The Endless Ascent
  Inside a Finite Context Window, arXiv:2612.27532"* and lists `LICENSE-PENRO` (Apache-2.0)
  alongside MIT. `NOTICE` credits adaptation of Penro's *policy, estimators, presets,
  read-target grammar, transcript formatting, tool schema and DSH integration*, plus
  session controls, composer dock, Shadow storage and indexed recall.
- **Changelog v1.3.0 (2026-12-24):** heading explicitly aligns to Penro Loop v1.2.0's full
  Tier-1 feature set, shipping Penro presets `latest` (default / `vnext`, `lambda=2` on
  DeepSeek Flash), `paper-v1` (fixed `lambda=1`, activeWorkHysteresis 2) and `experimental`
  (tail `correction` appends, `override` non-shrinking in-place rewrite, `archive-miss`
  feedback decay and quiet-turn `tau` recovery), plus `text: null` fold-to-archive deletion.
- **Scale in 1.3.5:** 28 `penro-*.js` modules, with `index.js` importing `penro-route.js`,
  `penro-ingress.js`, `penro-host.js` (`installHybrid`), `penro-evidence.js`,
  `penro-tables.js`, `penro-controls.js`, `penro-history.js`, and `penro-economics.js`
  (`observeBatch`/`observeUsage`). The `penro-*.js` filenames in our
  `live-compact-135-audit.md` (`penro-vault`, `penro-evidence`, `penro-inheritance`,
  `penro-tables`) come from this integration — an attribution link we recorded the
  license header of in that audit but did not connect to Penro Loop in the Penro review.
- **Why it works there and not here:** Live Compact is a **DSH** plugin
  (`dsh-live-compact`) combining Penro's LLM-driven fold/replace tool loop and cache-rewrite
  economics with its own Shadow disk archive, L1/L2/L3 compaction and native-compaction
  coexistence (`penro-history.js`, `installHybrid`, and yielding to standalone `penro-loop`
  and other compressors in `gate.js`). That requires DSH surface-mutation seams and
  mid-turn LLM-authored folds — unlike our OpenCode boundary-only, deterministic engine.
- **Benchmark numbers in LC's changelog are vendor self-reported** (e.g. v1.3.0 front/back
  52-question pass 42/52→45/52, KV hit 90.61%→94.47%, uncached input −49% vs baseline;
  paper-aligned 128K LongDS 53/94→61/94). Treat as upstream claims, not independently
  reproduced evidence (consistent with `live-compact-135-audit.md`'s benchmark caution).
- **What we already took from that lineage:** only host-agnostic retrieval mechanics
  (match-centered long-line windows and windowed recall, clean-room implemented in
  `snapshot.mjs`). We still reject the Penro fold/policy runtime for OpenCode.

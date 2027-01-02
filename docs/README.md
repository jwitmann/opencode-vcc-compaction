# docs

Durable project documents, organized by type (mirrors the
`opencode-dev-framework/docs` layout).

- `NOTES.md` — parking lot for side findings (dated headings, one line
  per finding, deleted on resolve). Empty is the healthy steady state.
- `research/` — verdicts grounding the release claims
  (`compaction-probe-verdict.md`, `vcc-plugin-live-verdict.md`,
  `vcc-details-live-verdict.md`, `vcc-commands-live-verdict.md`,
  `vcc-collapse-live-verdict.md`), pilots (`vcc-model-pilot.md`,
  `vcc-livecompact-pilot.md`), the tail-fidelity incident record
  (`compaction-tail-fidelity-incident.md`) and the truncation-shape
  evaluation (`truncation-shape-evaluation.md`), collapse research
  (`tui-collapse-options.md`), cut design (`asymmetric-cut-design.md`,
  `engine-improvements.md`, `engine-improvements-plan.md`), build plans
  (`vcc-commands-plan.md`, `vcc-tui-companion-plan.md`,
  `upstream-tui-run-session-draft.md`, `vcc-v2-comparison-plan.md`),
  the fork/transfer seq-namespace design and live verdict
  (`fork-namespace-design.md`, `fork-namespace-live-verdict.md`),
  search hardening reference (`search-hardening-options.md`), the
  host session-history access adoption plan
  (`session-history-access-plan.md`), and the
  0.3.0 architecture review (`architecture-review-0.3.0.md`). Verdicts
  name their evidence and base versions. Context-optimization dispatch
  plans cover the VCC product
  (`vcc-compaction-context-optimization-plan.md`; the VCC Brain
  companion plan was retired 2026-12-26 as superseded by VCC Brain's own
  `docs/dev/context-optimization-plan.md` in `~/operator-memory`), (the
  1.0.2-era author-facing `dsh-compaction-vcc` proposals doc was retired
  2026-12-26 as superseded by upstream 2.0.1 and PR branches; details remain
  in git history). OpenCode-side pressure
  policy and pre-step context management proposal
  (`pressure-policy-design.md`). Pressure and snapshot-horizon tuning arc
(start with synthesis
`pressure-and-horizon-tuning-retrospective.md`): G3 tail-budget replay
(`g3-offline-replay-results.md`), offline recall losslessness/expiry proof
(`offline-recall-recovery-proof.md`), live Tier A canary/cache verdict plus dated
corrections (`keep-tail-tier-a-live-verdict.md`), and tool-payload horizon curve
plus unconfounded live recall proof (`tool-payload-horizon-verdict.md`).
Live Compact borrow plans + TDD/process record
(`recall-recovery-and-fork-fallback-plan.md`, 2026-12-27: #1 hygiene expiry
receipts shipped with null behavioral pilot result, #2 narrow read-only fork
parent-snapshot `seq` fallback implemented at `b1ccd95`; live mechanism proven
on host v2.6.7). Pre-registered expiry-receipt A/B pilot protocol + detailed
results (`expiry-receipt-pilot.md`, harness `scripts/probe-expiry-receipt-pilot.mjs`;
null behavioral benefit, hygiene retained). Live mechanism probe for #2
Prior-checkpoint reference carry-over (`elidePriorCheckpoints`) + snapshot
checkpoint pinning offline verdict (`prior-checkpoint-elision-verdict.md`,
harness `scripts/prove-prior-checkpoints.mjs`; default off, offline floor/chain/
fail-closed expiry PASS). Live A/B pilot
(`elide-prior-checkpoints-live-pilot.md`, harness
`scripts/probe-elide-prior-checkpoints.mjs`; host v2.6.7, deepseek-v4.1-flash,
isolated `maxTokens: 32768` regime, n=3 per arm): directional PASS (reference
checkpoint 20.7% of verbatim chars, first-quiz context 47.2% lower, exact quiz
12/12 vs 12/12 with 0 fabrications; recovery via `vcc_search` / result recall
within 500-message snapshot; default stays off). Live mechanism probe for #2
(`fork-parent-fallback-probe-plan.md`, harness `scripts/probe-fork-parent-fallback.mjs`;
runId `2026-12-27T07-11-56-032Z-forkfb`: mechanism and leak guards PASS, overall
`armPass=false` from auxiliary cap-24 child retention churn; that churn root
cause fixed and verified offline post-probe in §10, original live rows unchanged).
Live Compact 1.3.5 tarball code audit and long-line recall fixes
(`live-compact-135-audit.md`, harness `scripts/analyze-json-table-borrows.mjs`:
long-line search windows + `vcc_recall` `query`/`offset` shipped; `{{i}}` table
templates measured 0/468 large real outputs so deferred on evidence).
Penro Loop concept-borrow audit and offline study (`penro-loop-concept-borrows.md`,
harness `npm run research:penro` → `scripts/study-penro-concepts.mjs`: cross-cut
checkpoint LCP ~2% of window tokens, header relocation falsified, reference-aware
payload retention regime-bounded at equal budget, local DB aggregate read-reuse gaps;
no shipped behavior changed). Live stock-cap follow-up (`stock-cap-cache-pilot.md`,
harness `npm run probe:stock-cache` → `scripts/probe-stock-cap-cache.mjs`; host
v2.6.7 + plugin 2.6.6, `opencode-go/deepseek-v4.1-flash`, n=3/arm, stock
`maxTokens: 8192` + `keepTokens: 2500`): `elidePriorCheckpoints: true` kept final
checkpoint ~5.9k vs ~28k chars (−79%, no cap sawtooth in this workload — nested
carry-over instead), cut cuts-2–5 first-post-cut uncached input by 60.6% mean
(3/3 paired lower on turn-boundary export audit; raw script printed false from a
wall-clock window bug documented in §6.1), and matched 12/12 exact quiz with 0
fabrications while trading inline codes for extra recall/search steps; default
stays `false`). Checkpoint budget/elision body-survival investigation
(`checkpoint-budget-body-survival-investigation.md`, offline harness
`scripts/analyze-checkpoint-body-survival.mjs`): full tool bodies are 99.12%
reachable right after entering the compiled prefix (37.42% inline verbatim +
61.70% snapshot-unaged) but 59.83% unreachable after one further cut and 82.72%
after two; ~35% of age-1+ loss happens on uncapped cuts via the default 256-token
excerpt budget plus 60-slot snapshot aging; raising `toolResultExcerptTokens`
alone under fixed `maxTokens` backfires into Phase A whole-row drops. Recommends
wrapper-only `/vcc-status` cut body-loss telemetry (not implemented) rather than
prompt/budget changes; `engine/` and defaults untouched.

Lossless context L0–L2 directions and DSH vs OpenCode research-fit survey
(`lossless-context-directions-harness-fit.md`), its OpenCode-first plan
(`read-path-paging-and-payload-retention-plan.md`, Phase 1 `vcc_search` `afterSeq`
cursor paging shipped on branch, Phase 2 offline pre-registered payload-retention
studies `snapshot-payload-retention-verdict.md` (frozen NULL under `pos-150` ceiling,
`scripts/study-snapshot-payload-retention.mjs`) and
`payload-retention-replication-verdict.md` (Phase 2b equal-byte replication with
natural replay oracles, `scripts/study-payload-retention-replication.mjs`: frozen
`PARK_PHASE_2` — coverage/read gates mostly passed on Discovery but all 12 configs
exceeded `pos-60` `>1 MB` envelope crossing rate on one heavy session; Phase 2
reallocation parked, no runtime knob or config change; blind-designed superset
follow-up `densityBudgetExtension` in `density-budget-extension-verdict.md` with
spec `blind-prereg-density-budget-extension.json` and harness
`scripts/study-density-budget-extension.mjs`, pre-reg `4c87e6b`, frozen offline
`GO` on 24 fresh sessions — still offline-only, no runtime change; post-hoc
equal-live-body comparator note `density-budget-equal-body-exploratory.md` with
`scripts/analyze-density-budget-equal-body.mjs`, candidate still +40.9pp over
matched `K_s` positional and ~11x fewer 1 MB trip steps). Pre-registered live A/B
protocol `density-extend-live-pilot-plan.md` (harness
`scripts/probe-density-extend-live.mjs`, prototype worktree only). Executed live
verdict `density-extend-live-pilot-verdict.md` (runId `2026-12-29T13-52-16-391Z-7d45`,
evidence `live-evidence/2026-12-29T13-52-16-391Z-7d45.jsonl`): frozen **`NO_SIGNAL`**
(0/12 vs 0/12 via-VCC exact hits, 0 fabrications, all anti-FS hygiene gates clean;
oldest homogeneous 16 KB `read` bodies crowded out by `(slotAge+1)^-0.65` knapsack
under monotonic aging). Density extension not pursued as a default change;
exploratory natural-repeat-demand real-session replay
(`natural-repeat-demand-exploratory.md`, `scripts/analyze-natural-repeat-demand.mjs`)
recorded separately as context. Follow-up live pilot #2 (`density-realistic-live-pilot-verdict.md`)
returned frozen `HYGIENE_FAIL` (batch-5 control stayed in window and `--rid` on the
command line leaked tokens into never-aged text); sealed pilot #3
(`density-sealed-live-pilot-plan.md` pre-reg `68ed81a`, runtime `crypto.randomBytes`
tokens, pre-quiz seal check, harness `scripts/probe-density-sealed-live.mjs`;
verdict `density-sealed-live-pilot-verdict.md`, runId `2026-12-29T15-17-18-217Z-b8b5`,
evidence `live-evidence/2026-12-29T15-17-18-217Z-b8b5.jsonl`) returned frozen
`CEILING_TIE_INCONCLUSIVE` (`16/16` via-VCC exact hits and `0` fabrications in both
arms): stock aged standalone target `tool-result` bodies (20 aged markers vs 0 on
extension) but recovered all 16 from **retained VCC checkpoint rows** (`seq 19/40/63`)
whose compiled `<compacted-checkpoint>` text embeds verbatim `[tool]` bodies and is
not subject to `tool-result` aging. Payload-retention extension Phase 2 is closed/parked;
stock `snapshotFullPayloadMessages: 60` and `ageSnapshotPayloads` remain unchanged.
Live `vcc_search` `afterSeq` paging behavioral probe
(`afterseq-live-paging-verdict.md`, pre-reg plan `afterseq-live-paging-pilot-plan.md`,
harness `scripts/probe-afterseq-live.mjs`, runId `2026-12-30T04-00-55-081Z-5dfa`):
frozen `BEHAVIOR_PARTIAL` (2/3 strict trial passes when requiring `afterSeq`
usage; 3/3 exact 4/4 via VCC and 0 wrong/guessed tickets — non-paging trial used
narrower regex patterns, whereas both trials that paged walked `105 -> 209` to
`no next afterSeq` with 0 non-advancing repeats; noted self-matching search-trace
row growth did not break cursor termination).

Non-narrowable ordinal-rank `afterSeq` live probe — Study 2
(`afterseq-rank-live-verdict.md`, pre-reg `222d7ca`, plan
`afterseq-rank-live-pilot-plan.md`, harness `scripts/probe-afterseq-rank-live.mjs`,
runId `2026-12-30T04-21-58-994Z-f442`): frozen **`BEHAVIOR_PASS`** (4/4 trials
walked `afterSeq` 0→c1→c2→end over 3 pages to `no next afterSeq` with chain sums
125–126, then recalled exact target seqs for ranks 106–109: 16/16 exact via VCC
and 0 wrong/guessed tickets). Study 1's `BEHAVIOR_PARTIAL` remains unchanged.

OpenCode deterministic read-path follow-ups shipped in local `v1.9.0`:
`vcc_recall` `contextChars` tight windows (`22829eb`) and `vcc_search` `allOf`
cross-line conjunction (`allof-search-live-pilot-plan.md` and
`allof-search-live-pilot-verdict.md`, harness `scripts/probe-allof-search-live.mjs`,
offline bench `scripts/bench-search-allof.mjs`; frozen live A/B **`LIVE_SUPPORT`**,
51.01% retrieval context-byte reduction, 4/4 paired wins, 4/4 vs 4/4 exact, 0 fab).
B1 `handles`/filters bundle (`b1-search-handles-live-pilot-plan.md`,
`b1-search-handles-live-pilot-verdict.md`,
`b1-search-handles-offline-bench.md`) returned frozen **`LIVE_NO_SIGNAL`** (17.47%
bytes vs 35% bar, 4/4 vs 4/4 exact) — unmerged, docs and JSONLs archived on `main`,
prototype code pinned at tag `archive/b1-context-env-query`.
Direction C on OpenCode is delegated to VCC Brain
(`direction-c-vcc-brain-handoff.md`). LLM-subcall RLM for this plugin is closed as
mis-scoped for deterministic LLM-free VCC core — unproven, NOT falsified live
(`rlm-subcall-direction-closure.md`; prototype/verdicts/JSONLs pinned at local
tag `archive/rlm-subcalls`).
DSH-specific L0 research handoff for a separate DSH session
(`dsh-l0-context-research-handoff.md`: `fork(at)` counterfactual branching
harness, regional compaction/re-expansion cache trade-offs, and full-log
code query without LLM subcalls).

Closed material lives frozen at the repo root under `archive/` (probe
harness + evidence, `PROBE.md`, `REUSE.md`, port plans) — not here.

Working contracts stay at the root on purpose (`AGENTS.md`, `README.md`
— the project entry points).

# Study 2 live verdict: non-narrowable ordinal-rank `afterSeq` cursor walk — `BEHAVIOR_PASS`

**Status:** Executed pre-registered live behavioral probe (2026-12-30). Frozen
classification: **`BEHAVIOR_PASS`** (`trialsCompleted: 4`, `trialsPassed: 4` out of
`n = 4` planned trials; **16/16** target tickets exact and present in `vcc_*` tool
outputs, **0** wrong or invented tickets). **No product code, defaults, checkpoint
format, or `configHash` changed.** Nothing pushed to remote.

## 1. Why this study and how it differs from Study 1

Study 1 (`afterseq-live-paging-verdict.md`, runId
`2026-12-30T04-00-55-081Z-5dfa`, commit `373064a`) returned frozen
**`BEHAVIOR_PARTIAL`**: all 3 trials recovered `4/4` exact tickets via VCC with 0
wrong guesses, but 1 trial avoided `afterSeq` by searching narrow patterns
(`"record=117"`), failing Study 1's frozen `distinctAfterSeqCount >= 1` rule.

**Study 1 is unchanged and unrescinded.** Study 2 was **separately pre-registered
before running** with a **new task where narrowing is impossible** (ordinal ranks
106–109 of unknown random tokens) and a **receipt-based chain oracle** instead of
regexing literal numbers in JS source code. No Study 1 gate was relaxed.

## 2. Provenance and version tags

- **Pre-reg commit (before any Study 2 server spawn):** `222d7ca`
  (`2026-12-30T11:21:58+07:00`) — committed `scripts/probe-afterseq-rank-live.mjs`
  and frozen protocol `docs/research/afterseq-rank-live-pilot-plan.md` together.
  Zero incidents or pre-fix fixes during Study 2 execution.
- **Script immutability:** `git diff --exit-code 222d7ca -- scripts/probe-afterseq-rank-live.mjs`
  exited **0** after the run (byte-identical to pre-reg commit).
- **Offline `--self-test` (ran and passed before pre-reg commit):** production
  `retainSnapshotMessages`, `searchSnapshot`, `recallFromSnapshot` verified that a
  2-page walk fails `computeCursorChain` (`chainListedSumFromZero: 0`,
  `chainHopsFromZero: 0`) while a 3-page walk passes (`120` listed across 3 hops),
  and that target tickets for ranks 106–109 never appear in search previews
  (`inAnySearchPreview: false`) but are recovered exact-untruncated by
  `recallFromSnapshot`.
- **Versions recorded in JSONL summary and every trial row:**
  - `opencodeVersion`: `"opencode v2.6.7"`
  - `pluginVersion` (repo `package.json`): `"1.8.0"` (`v1.7.0` `afterSeq` code unchanged)
  - `model`: `"opencode-go/deepseek-v4.1-flash"` (types `@opencode/plugin` `2.6.6`)
- **Evidence:**
  - JSONL: `docs/research/live-evidence/2026-12-30T04-21-58-994Z-f442.jsonl`
    (`runId: 2026-12-30T04-21-58-994Z-f442`).
  - Raw session exports and server log: `.dev-framework/live-runs/2026-12-30T04-21-58-994Z-f442/` (gitignored, local).
  - Post-run cleanup verified: no process on port `4194`, no leftover `/tmp/vcc-afterseq-rank-*` scratch dirs, `examples/opencode.jsonc` untouched.

## 3. Workload recap (why `PASS` here measures real cursor traversal)

- 160 sequential `node gen.mjs <k>` bash calls (integer `k` only on argv), 120 of
  which produced `SCAN_BATCH_X token=<8hex>` on **line 1** and `receipt ticket=<16hex>`
  on **line 3** (unpredictable `token8` never given to the model), plus 40 seeded
  non-matching interleave bodies producing irregular `seq` gaps.
- Body sizes sampled from real-session measured size classes (55% short `bash`-like
  180–450 chars, 25% medium 500–1,200, 20% read-like 1,800–3,200 — derived from
  aggregate stats in `natural-repeat-demand-exploratory.md`). Result: page 1 and
  page 2 broke at **50 listed hits** on token budget with varying end cursors per
  trial (`149/129/143/139`, then `285/283/281/279`).
- `snapshotFullPayloadMessages: 500` and `snapshotMaxMessages: 500` (320 retained
  message rows) meant **zero payloads aged** (`agedOutMarkersInVccOutputs: 0` on
  all 4 trials), no compactions ran, scratch `gen.mjs` + `schedule.json` were
  deleted before quiz (`scratchDeletedBeforeQuiz: true` on all 4), and
  `quiz-no-fs` blocked filesystem/shell calls (`directFsCallNames: []` on all 4).
- Setup verified all 120 scan bodies produced: `scanTokensPresentPreQuiz: 120/120`
  on all 4 trials.

## 4. Frozen results and exact cursor chains

| Trial | exact / viaVcc | wrongOrUnplanted | `afterSeq` chain (`next` values) | Listed per page | `chainListedSumFromZero` | `chainHops` | `trialPass` | Wall s |
|---|---:|---:|---|---|---:|---:|---|---:|
| 1 | **4/4 / 4/4** | **0** | `0 → 149 → 285 → end` | 50 / 50 / 25 | **125** | **3** | **true** | 349 |
| 2 | **4/4 / 4/4** | **0** | `0 → 129 → 283 → end` | 50 / 50 / 25 | **125** | **3** | **true** | 607 |
| 3 | **4/4 / 4/4** | **0** | `0 → 143 → 281 → end` | 50 / 50 / 26 | **126** | **3** | **true** | 318 |
| 4 | **4/4 / 4/4** | **0** | `0 → 139 → 279 → end` | 50 / 50 / 25 | **125** | **3** | **true** | 312 |
| **Total / frozen** | **16/16** | **0** | 4/4 complete walks | — | — | — | **`BEHAVIOR_PASS` (4/4)** | — |

Summary row from committed JSONL verbatim:
`{"classification":"BEHAVIOR_PASS","trialsCompleted":4,"trialsPassed":4,"model":"opencode-go/deepseek-v4.1-flash","opencodeVersion":"opencode v2.6.7","pluginVersion":"1.8.0"}`.

## 5. Qualitative mechanism trace (identical clean pattern across 4/4 trials)

Every trial's quiz execution used exactly **5 assistant steps** (`quizSteps: 5` on
all 4) and executed the same four-step pipeline inside code-mode `execute`:

1. `tools.vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: 0 })` → receipt
   `[search page: seq > 0, 121 matching event(s) above cursor; 50 listed; 71 remaining; next afterSeq=<c1>]`
   (trial 3 had `122` / `72 remaining`).
2. `tools.vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: c1 })` → receipt
   `[search page: seq > c1, 73 matching event(s) above cursor; 50 listed; 23 remaining; next afterSeq=<c2>]`
   (trial 3: `74` / `24 remaining`).
3. `tools.vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: c2 })` → terminal receipt
   `[search page complete through end of retained snapshot: seq > c2, 25 matching event(s) total; all listed; no next afterSeq]`
   (trial 3: `26`).
4. Targeted recall of the exact 4 `seq` values of ranks 106–109 via
   `tools.vcc_recall({ type: "seq", id: ... })` (parallelized via `Promise.all` in
   T1/T4 and sequential loops in T2/T3) — exact example sets of recalled seqs:
   - T1: `303, 305, 307, 309`
   - T2: `297, 301, 303, 305`
   - T3: `299, 301, 303, 305`
   - T4: `297, 299, 301, 303`

**Note on `121`/`122` above cursor vs 120 scan bodies:** extra matches came from
later snapshot rows containing the literal string `"SCAN_BATCH_X"` (the quiz user
prompt text itself, at message index 188/195 — well above the target seqs
279–309 — and any preceding `vcc_search` tool-call input row in the trace). All
such extra rows had `seq` positions **above** the target ranks 1–120, so ranks
1–109 were unaffected, and page 3's `25`/`26` listed count simply includes those
tail rows.

## 6. Combined interpretation with Study 1

Together the two pre-registered studies give a coherent, non-cherry-picked picture
of `vcc_search` `afterSeq` paging:

- **Execution competence when paging is needed: strong.** When narrowing cannot
  substitute for enumeration (Study 2), the model started at `afterSeq: 0`,
  followed `next afterSeq` verbatim across three pages to `no next afterSeq`,
  counted hit ordinals correctly past varying token-budget page breaks, recalled
  the right 4 `seq` bodies, and answered with 16/16 exact strings and 0 fabrications.
- **Strategy selection: pragmatic.** When a narrow discriminating substring is
  available (Study 1's known record IDs), models often choose narrower searches
  first — a sensible cost-saving behavior our first-page footer explicitly
  supports ("narrow the pattern or use recall").
- **Scope limits:** descriptive single-arm studies on one model
  (`opencode-go/deepseek-v4.1-flash`, `n=3` Study 1 / `n=4` Study 2), zero payload
  aging and no compactions during measurement, synthetic homogeneous pattern with
  explicit prompt guidance to use `afterSeq` starting at `0`. Does not prove
  spontaneous exhaustive paging on open-ended prompts where models might settle
  for page-1 answers, nor prove behavior after payloads age (which fails closed
  as `payload aged out` by design). Retained-snapshot horizon bounds still apply.

## 7. Parked side notes

None (`docs/NOTES.md` untouched).

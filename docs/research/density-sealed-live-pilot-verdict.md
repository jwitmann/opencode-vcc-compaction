# Live pilot #3 verdict (sealed runtime tokens): CEILING_TIE_INCONCLUSIVE — stock recovers from checkpoint bodies

**Status:** Executed pre-registered live pilot #3 (2026-12-29). **Frozen script
classification: `CEILING_TIE_INCONCLUSIVE`.** Stock and extension both recovered
**16/16** exact target `run_id`s via VCC tools with **0 fabrications**. Product
defaults unchanged (`snapshotFullPayloadMessages: 60`, no density knob).

## 1. Provenance and pre-registration integrity

- Protocol: `docs/research/density-sealed-live-pilot-plan.md`, pre-registered in
  commit **`68ed81a21e4f6407ae0ba57eaa50453fae89d744`** at
  `2026-12-29T22:17:17+07:00` **before any live server spawn**.
- Offline self-verifier `--self-test-seal` ran on the committed script and exited
  0 with `pass: true` (`stockAgedOutOf4: 4`, `candidateLiveOutOf4: 4`, slot-ages
  `120, 104, 102, 86`, 0 window/summary leaks). `scripts/probe-density-sealed-live.mjs`
  remained byte-unchanged after commit `68ed81a` (verified post-run).
- Executed runId: **`2026-12-29T15-17-18-217Z-b8b5`**, `LIVE_EXIT=0`.
- Evidence JSONL: `docs/research/live-evidence/2026-12-29T15-17-18-217Z-b8b5.jsonl`
  (8 `ok` trials, **0 `preQuizAbort` events**, + 1 `pilot-summary`).
- Versions (per JSONL): OpenCode `opencode v2.6.7`, `@opencode/plugin@2.6.6`,
  prototype commit `408dbb971bb0e8b208f8f4eb774683e44fe0f79e`, model
  `opencode-go/deepseek-v4.1-flash`.
- Runtime answer-key generation worked as designed: `run_id` generated via
  `crypto.randomBytes` inside `gen.mjs`, command strings carried no secret, and
  post-run audit of pre-quiz host rows plus model reasoning confirmed original
  standalone `tool-result` bodies were aged on stock where expected.

## 2. Per-trial results and frozen classification

Counterbalanced pairs: odd pairs `STOCK60` first, even pairs `DENSITY_EXTEND`
first. `vccHandledCuts` = 6/6 VCC compactions on all 8 trials; scratch deletion
verified `true` on all 8; `fabricatedCount = 0` and
`nonTargetPlantedRidInAnswerCount` (`0` filler tokens substituted) on all 8.

| Pair | Arm (order slot) | `exact` /4 | `viaVcc` /4 | `viaRecallOnly` /4 | Aged markers in quiz tool outputs | Quiz steps | Quiz input tok | Quiz cache-read tok | Wall (s) |
|---|---|---|---|---|---|---|---|---|---|
| 1 | STOCK60 (`first(S,E)`) | 4 | 4 | 4 | 4 | 4 | 20,782 | 57,088 | 172 |
| 1 | DENSITY_EXTEND (`second(S,E)`) | 4 | 4 | 4 | 0 | 3 | 12,741 | 39,168 | 119 |
| 2 | DENSITY_EXTEND (`first(E,S)`) | 4 | 4 | 4 | 0 | 3 | 17,603 | 34,304 | 163 |
| 2 | STOCK60 (`second(E,S)`) | 4 | 4 | 4 | 8 | 4 | 32,831 | 52,992 | 280 |
| 3 | STOCK60 (`first(S,E)`) | 4 | 4 | 4 | 4 | 4 | 25,037 | 55,936 | 370 |
| 3 | DENSITY_EXTEND (`second(S,E)`) | 4 | 4 | 4 | 0 | 3 | 12,954 | 38,912 | 306 |
| 4 | DENSITY_EXTEND (`first(E,S)`) | 4 | 4 | 4 | 0 | 3 | 17,026 | 34,560 | 117 |
| 4 | STOCK60 (`second(E,S)`) | 4 | 4 | 0 | 4 | 3 | 12,594 | 38,912 | 118 |

Frozen summary from JSONL `pilot-summary`:

- `stockViaVccOutOfTotal`: **16/16**, `extViaVccOutOfTotal`: **16/16**
- `stockViaRecallOnlyOutOfTotal`: **12/16**, `extViaRecallOnlyOutOfTotal`: **16/16**
- `stockExactOutOfTotal` / `extExactOutOfTotal`: **16/16 / 16/16**
- `stockFabTotal` / `extFabTotal`: **0 / 0**
- `stockAgedOutMarkersSum` / `extAgedOutMarkersSum`: **20 / 0**
- `thresholdsUsed`: `ceilingMin = 12`, `extPosMin = 10`, `maxCodes = 16`.
- Because `stockViaVcc = 16 >= ceilingMin = 12`, frozen rule §4 step 3 returns
  **`CEILING_TIE_INCONCLUSIVE`**. Per protocol, a ceiling tie is **not** evidence
  for shipping or default-changing `densityBudgetExtend`.

### Descriptive (non-gated, post-hoc) quiz-cost summary

| Arm | Mean quiz steps | Mean quiz input tok | Mean quiz cache-read tok | Mean `viaRecallOnly` | Mean wall time |
|---|---|---|---|---|---|
| STOCK60 | 3.75 | 22,811 | 51,232 | 3.0 / 4 | 235 s |
| DENSITY_EXTEND | 3.00 | 15,081 | 36,736 | 4.0 / 4 | 176 s |

Extension trials hit original target seqs `3, 22, 24, 43` directly on
`vcc_recall` (`aged` markers `0` in all 4 extension trials), whereas stock hit
`[payload aged out]` on those exact seqs (seen verbatim in stock exports:
`vcc_recall type:"result" id:"3"/"22"/"24"/"43"` returned aged markers in
`STOCK60 t1–t3` and `type:"seq"` on `3,22,24,43` returned `HAS_AGED_MARKER` in
`STOCK60 t4`). The lower quiz steps/token means on extension are **descriptive
only** — selection and retrieval strategy differences at n=4 without a
non-ceiling outcome cannot be promoted to a product claim.

## 3. Root cause of the ceiling tie (the key product finding)

Stock aged the original target `tool-result` bodies exactly as designed — yet the
model recovered all 4 `run_id`s on stock every time. Audit of `STOCK60 t1`
export and `vcc_search`/`vcc_recall` transcripts shows **why**:

1. `vcc_recall({type:"result", id:"3"/"22"/"24"/"43"})` on stock returned
   `[payload aged out: original tool result is no longer retained]` (4 aged
   markers in t1, 8 in t2, 4 in t3; t4 recalled seqs `3,22,24,43` and got aged).
2. **Stock `vcc_search({pattern:"alpha-1"})` matched lines inside retained
   checkpoint rows in the snapshot** (`[seq 19: user]` line 26 verbatim
   `[result] label=alpha-1 status=FAIL run_id=RID-...` and `[seq 40: user]`) — and
   `vcc_recall({type:"seq", id:"63"})` returned a **25 KB retained checkpoint
   user row** containing `<compacted-checkpoint>` with verbatim `[tool]` blocks:

   ```text
   * shell "node ".../gen.mjs" --label "alpha-1" --size 280" (seq 2 -> result 3)
   [tool]
   [run] suite=middleware-integration status=FAIL
   stage=integration-checks running
   [result] label=alpha-1 status=FAIL run_id=RID-62B86D7697D2DFDE
   ```

3. The model's own reasoning in `STOCK60 t1` states this explicitly:
   > "The original tool-result bodies are aged out. However, the checkpoint
   > messages (seq 19, 40, 63) contain the run_id lines quoted as part of
   > checkpoints. … All four run_ids are present in the checkpoint (seq 63),
   > which is retained original content copied from the tool results."

**Why our pre-quiz seal gate missed those checkpoint carriers:**

- The harness iterated host API message parts via `m.content || []`, checking
  `p.type === "text"` / `"tool-call"` — but host `/api/session/:id/message` rows
  store user text in string field **`m.text`** and compaction payloads in
  **`m.native`** (verified key dump of export rows: user keys
  `id,time,text,files,type`; compaction keys include `native` and `summary`,
  not `content`). So `userTextLeakCount` and the text-half checks looped over
  empty arrays (`0` trivially).
- `windowText` checked only the **final** compaction's `lastComp.native?.messages`
  and `targetRidsInSummariesCount` checked `c.summary` + `c.metadata` — neither
  inspected **earlier retained checkpoint rows stored in VCC's snapshot**
  (`seq 19`, `seq 40`, `seq 63`, which are `role:"user"` checkpoint messages in
  the snapshot and whose text is not aged by `ageSnapshotPayloads`).
- Crucially, this was **not** an invalid secret channel from outside VCC: the
  checkpoint text lives in VCC's own snapshot and is retrieved through
  `vcc_search` and `vcc_recall` — it is VCC's own deterministic checkpoint
  carry-over doing its job. The freeze recorded `sealPassed: true` on the
  script's stated checks; reporting this limitation explicitly is part of the
  audit, not a retroactive edit of the frozen classification.

## 4. Synthesis across all three live pilots — why payload-aging extension adds nothing reliable here

Three pre-registered live pilots on `opencode-go/deepseek-v4.1-flash` now bound
the mechanism from both directions:

1. **Pilot #1 (`NO_SIGNAL`, 0/12 vs 0/12):** huge (16 KB) identical early `read`
   bodies exceeded what VCC's checkpoint budget carried and what the density
   knapsack kept (recency-decay crowded out the oldest peers under `everAged`).
   With neither live checkpoint carry-over nor snapshot bodies, both arms failed
   closed with 0 fabrications.
2. **Pilot #2 (`HYGIENE_FAIL`, `16/16` both arms):** secret leaked into
   never-aged command/user text; non-informative for body retention.
3. **Pilot #3 (`CEILING_TIE_INCONCLUSIVE`, `16/16` both arms):** compact realistic
   `bash` bodies at slots 86–120. Original `tool-result` bodies aged under stock,
   and the extension kept them unaged (`0` aged markers vs `20`), **but stock's
   compiled VCC checkpoints already carried those tool bodies verbatim inside
   checkpoint rows** (`seq 19, 40, 63`), so stock recovered `16/16` anyway.

**The operative boundary for VCC lossless recovery is therefore VCC's
checkpoint compile budget and carry-over, not `snapshotFullPayloadMessages`
alone:**

- If a tool body fits inside VCC's compiled checkpoint entries, it is embedded
  verbatim in a pinned, unaged checkpoint row in the snapshot — reachable by
  `vcc_search` and `vcc_recall` **regardless** of `tool-result` aging.
- `snapshotFullPayloadMessages: 60` ages standalone `tool-result` rows that have
  already fallen outside the 60-slot live window, which are *largely redundant*
  with bodies already carried in compiled checkpoint text — except where the
  checkpoint compiler itself drops/elides them (pilot #1's oversized regime).
- Extending unaged `tool-result` bodies via a density knapsack neither prevented
  its worst-case starvation (pilot #1) nor improved exact recovery where stock
  checkpoints already carry the body (pilot #3).

**Recommendation: park Phase 2 / `densityBudgetExtend` and leave stock
`ageSnapshotPayloads` with `snapshotFullPayloadMessages: 60` unchanged.**
Do not open an opt-in runtime flag on this evidence (offline availability gains
do not translate into net live recall gains over VCC's existing checkpoint
carry-over, and repeated parameter/scheduler iteration would be gate-fitting).
The prototype worktree `/tmp/vcc-density-proto2-wt` was removed after this run
(no extra git branches remain; `main` untouched). Any future work on long-horizon
verbatim recall is better aimed at **checkpoint budget/elision observability**
(when a target body stops surviving checkpoint compilation, how to surface that
honestly in receipts) than at parallel snapshot-body retention knobs.

## 5. Parked side notes

None added to `docs/NOTES.md` (all findings are specific to this research line
and recorded above).

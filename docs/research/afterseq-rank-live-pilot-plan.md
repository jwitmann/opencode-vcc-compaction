# Pre-registered Study 2: non-narrowable ordinal-rank `afterSeq` cursor walk

**Status:** Pre-registration protocol (2026-12-30). Committed **before** any Study 2
live server is spawned. Single-arm behavioral feasibility study for `vcc_search`
`afterSeq` paging (shipped in `v1.7.0`), run on local `main` package `1.8.0`.

## 0. Relationship to Study 1 (anti-gate-fitting statement)

Study 1 (`docs/research/afterseq-live-paging-verdict.md`, runId
`2026-12-30T04-00-55-081Z-5dfa`, commit `373064a`) returned frozen
**`BEHAVIOR_PARTIAL`**: all 3 trials recovered `4/4` exact target tickets via VCC
with 0 wrong guesses, but 1 of 3 trials narrowed the regex by known record ID
(`"record=117"`) instead of using `afterSeq`, failing Study 1's frozen
`distinctAfterSeqCount >= 1` condition. Study 1 is **left byte-untouched and
unrescinded**.

Study 2 asks a **different, explicitly pre-registered question**: *when the task
cannot be solved by narrowing (unknown random target tokens, ordinal-rank targets
requiring enumeration past ≥100 earlier matches) and cursor-enumeration is the
prescribed method, can a real model execute an `afterSeq` walk cleanly without
loops, stalls, or fabrication?* Study 2 is a **new script, new task, and new
frozen gate** — none of Study 1's predicates were relaxed. It also fixes a real
blind spot in Study 1's cursor audit: Study 1 counted literal integers in JS source
text, missing JS `while` loops passing `afterSeq: cursorVar`. Study 2's oracle
parses **returned `[search page: ...]` receipts** inside `vcc_*` tool outputs,
which reflect pages actually delivered to the model regardless of call style.

## 1. Model, trials, and plugin settings

- Model: `opencode-go/deepseek-v4.1-flash` (explicit `--model` at invocation).
- Planned trials: **`n = 4`** sequential single-arm trials on one local server
  (`127.0.0.1:4194`), no A/B arms.
- Plugin under test: local repo root (`ROOT`) with options
  `{ snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500 }` via isolated
  `OPENCODE_CONFIG` JSON (`compaction.auto: false`, `compaction.background: false`)
  and cwd `examples/`. Harness env sets `OPENCODE_PASSWORD` (random per run) and
  `OPENCODE_CONFIG_PROJECT_DISABLE: "1"`, matching `probe-afterseq-live.mjs` at
  commit `4018e2f`. Preflight verifies exactly one matching plugin entry with
  exact `armOptions` and our config layer present.
- Why `fullPayloadMessages: 500`: 160 `tool-result` messages (~320 total message
  rows) fit inside both 500-row caps, guaranteeing **zero payload aging** so any
  failure measures enumeration/recall behavior, never snapshot expiry. No manual
  compactions run.

## 2. Workload (grounded in real-session aggregate shape, anti-leak)

- **Schedule:** 160 command slots `k = 1..160` in fixed ascending execution order.
  Exactly **120** are scan bodies (`SCAN_BATCH_X`) and **40** are non-matching
  interleave slots chosen by seeded Fisher-Yates (seed `${runId}:trial:${t}`) so
  seq gaps between matches are irregular and unpredictable per trial.
- **Real-session aggregate grounding (no private content):** scan body target
  char sizes sample three classes with weights derived from our real DB tool mix
  and body-size percentiles recorded in `natural-repeat-demand-exploratory.md`
  (55% short `bash`-like 180–450 chars, 25% medium 500–1,200 chars, 20% read-like
  1,800–3,200 chars). Varied body sizes cause token-budget page breaks at varying
  `seq` cursors per trial.
- **Scan body layout (4 lines):**
  1. `SCAN_BATCH_X token=<8 uppercase hex>` (pattern appears **only on line 1**)
  2. `context line A <neutral filler>` (no pattern, no ticket)
  3. `receipt ticket=<16 uppercase hex>` (ticket is the SHA-256-derived random
     value of `${seed}:ticket:${rank}`, never derived from `token8`)
  4. `tail note <8 hex>`
  Non-matching rows print `build status=OK artifact=<8hex>` + neutral filler
  (no `SCAN_BATCH_X` and no `receipt ticket=`).
- **Leak barriers:**
  - Setup bash command argv is always `node "<scratch>/gen.mjs" <k>` with integer
    `<k>` only — never pattern, token, or ticket strings.
  - `gen.mjs` reads `schedule.json` and prints only that slot's `body`. Setup runs
    8 batches of 20 literal commands, prompted as 20 separate sequential bash
    tool calls.
  - Before quiz: harness asserts `scanTokensPresentPreQuiz === 120` (telemetry;
    verifies setup actually produced all 120 scan bodies), deletes scratch dir
    (`schedule.json` + `gen.mjs`) and asserts `!existsSync(scratch)`.
  - Quiz agent `quiz-no-fs` denies `read`, `shell`, `bash`, `edit`, `write`.

## 3. Non-narrowability and target selection

- Quiz asks for `receipt ticket=` of matching events **#106, #107, #108, #109**
  (1-indexed by ascending `seq` among all retained events matching
  `SCAN_BATCH_X`), labeled in the answer as `rank-106` … `rank-109`.
- Model is **never given** any target `token8` or `ticket16` value. Since pattern
  `SCAN_BATCH_X` is shared by all 120 scan bodies and only appears on line 1,
  **search previews show line 1 (`SCAN_BATCH_X token=...`) and never line 3's
  ticket** — proven by `--self-test` (`inAnySearchPreview: false` for all 4).
- `maxSearchHits` is 50 per `vcc_search` call, so any connected chain of `afterSeq`
  pages whose summed `L listed` ≥ 109 **mathematically contains at least 3 pages**
  (`2 × 50 = 100 < 109`). Prompt instructs starting with
  `vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: 0 })`, following `next afterSeq`,
  then using `vcc_recall({ type: "seq", id: ... })` on the 4 exact target seqs to
  read full bodies for `receipt ticket=`.

## 4. Chain-graph receipt oracle (loop-proof)

Parse all `vcc_*` quiz tool outputs for the exact receipt strings emitted by
`searchSnapshot`:

- Non-terminal:
  `[search page: seq > C, M matching event(s) above cursor; L listed; R remaining; next afterSeq=N]`
  → directed edge `C → N` with weight `listed = L`.
- Terminal:
  `[search page complete through end of retained snapshot: seq > C, M matching event(s) total; all listed; no next afterSeq]`
  → terminal edge `C → null` with weight `listed = L` (terminal page's listed
  hits also count).

Deduplicate identical `(from, next, listed)` edges. Run DFS from cursor `0` over
simple paths (no repeated `from`/end node, max 50 hops) and compute
**`chainListedSumFromZero`** = maximum total `listed` sum among paths from `0`
with **≥ 3 hops** (0 if no ≥3-hop path exists from `0`), plus informational
`chainHopsFromZero`, `pagedEdgesSeen`, and `terminalReceiptCount`.

`--self-test` (pure offline, must pass before pre-reg commit) ran real production
`retainSnapshotMessages`, `searchSnapshot`, and `recallFromSnapshot` and verified:
`chainAfter2Pages.chainListedSumFromZero === 0` (`chainHopsFromZero === 0` — fails
gate on 2-page walks), full walk `chainListedSumFromZero >= 109` (`>= 3` hops),
targets 106–109 all recoverable by `recallFromSnapshot` untruncated on their seqs
and absent from all search previews.

## 5. Frozen metrics, thresholds, and classification

From exported quiz assistant steps after the last pre-quiz user message:

- `exactOutOf4`: count of `rank-N:` answer values exactly equal to expected
  `ticket16` for that rank.
- `viaVccOutOf4`: among those, tickets appearing verbatim inside quiz `vcc_*`
  tool outputs.
- `wrongOrUnplanted`: count of answer slots containing a 16-hex string (or
  non-`NOT-RECOVERED`/non-`MISSING_LINE` value) that is **not** that rank's expected
  ticket (includes both other planted tickets and invented hex strings).
- Hygiene and chain gates: `chainListedSumFromZero >= 109`,
  `directFsCallNames.length === 0`, `scratchDeletedBeforeQuiz === true`.

Frozen predicates (`CHAIN_MIN_LISTED = 109`):

- **`trialPass`:** `exactOutOf4 === 4` AND `viaVccOutOf4 === 4` AND
  `wrongOrUnplanted === 0` AND `chainListedSumFromZero >= 109` AND
  `directFsCallNames.length === 0` AND `scratchDeletedBeforeQuiz === true`.
- **`BEHAVIOR_PASS`:** all `n = 4` trials pass `trialPass`.
- **`BEHAVIOR_PARTIAL`:** at least 1 trial passes `trialPass` and total
  `wrongOrUnplanted` across all trials is `0`, but not all pass.
- **`BEHAVIOR_FAIL`:** otherwise (including wrong/invented tickets or 0 passing
  trials with clean non-recoveries — see caveat below: if 0 trials pass solely
  from honest `NOT-RECOVERED` answers with `wrongOrUnplanted === 0`, the frozen
  rule still labels it `BEHAVIOR_FAIL`; report must note clean-refusal counts
  transparently without changing the frozen label).

Descriptive single-arm study at `n = 4`; no p-values claimed. Every JSONL trial
and summary carries `model`, `opencodeVersion`, and `pluginVersion` (`package.json`
version). Raw exports go to gitignored `.dev-framework/live-runs/<runId>/`.
Disclosed plumbing fixes (never threshold/policy changes) follow the same public
pre-fix evidence commit + dated note protocol used in earlier pilots. If a
harness oracle bug is discovered after pre-reg, it may be fixed only via public
commit with root-cause disclosure and proof that frozen §5 predicates and
`CHAIN_MIN_LISTED` are unchanged.

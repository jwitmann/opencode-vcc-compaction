# Pre-registration: B1 `vcc_search` filters + `handles` live A/B pilot

**Execution result (2027-01-01):** Run 4 completed all 8 quizzes and returned frozen terminal **`LIVE_NO_SIGNAL`** — branch NOT merged to `main`. Full record: `docs/research/b1-search-handles-live-pilot-verdict.md`.

> **Archive note (2027-01-01):** negative result preserved on `main` as docs/evidence only — B1 product code was never merged and tag `v1.9.0` does not contain it. Unmerged branch `feat/context-env-query` (tip `06e3ba5`) was retired after pinning full prototype code and harness at local tag `archive/b1-context-env-query` (non-`v*`, never triggers CI).

**Protocol freeze status (2027-01-01): FROZEN — see §7 and disclosed pre-quiz amendments §7.5–§7.7.**
Owner approved live execution on 2027-01-01 (`go ahead`) using `--model opencode-go/deepseek-v4.1-flash`. Branch: `feat/context-env-query` (unmerged; `main` is untouched).

## 1. Question and scope

Does giving `vcc_search` structured pre-match filters (`minSeq`/`maxSeq`, `role`, `toolName`) and `mode:"handles"` shortlist rows improve model retrieval over stock `vcc_search` (`pattern` + `afterSeq` only) on dense, multi-tool tool-output tasks — reducing bytes pulled into context without lowering exact recall accuracy or increasing fabrication?

- **Control:** clean git worktree at `main` (`42b2501`; exact full SHA recorded at freeze).
- **Treatment:** clean git worktree at `feat/context-env-query` tip after the tool-description steering commit and this pre-reg commit (full SHA recorded at freeze).
- **Feature scope tested:** the B1 *bundle* (filters + handles + steering description together) versus stock `vcc_search`. Mechanism attribution between filters and handles is **descriptive only** (via recorded `vcc_search` argument telemetry), not a separate causal arm.
- **Explicitly NOT tested:** changing default `mode` (stays `"text"`), payload-aging thresholds (`densityBudgetExtend` / Phase 2 are parked and irrelevant here), or B2 RLM subcalls.

## 2. Fixed configuration shared by both arms

- External host binary: same installed `opencode` for every trial (`opencode --version` recorded once per run and on every JSONL row).
- Model: pinned by owner via `--model provider/model` (suggested default matching prior pilots: `opencode-go/deepseek-v4.1-flash`, **subject to owner confirmation**). Same model string for all control and treatment trials; `variant`/reasoning settings left at CLI default and recorded in config dump.
- Plugin options in **both** arms (identical, deliberate disclosure — isolates read-path ergonomics from tool-body aging):
  `{ "snapshotFullPayloadMessages": 500, "snapshotMaxMessages": 500 }` (same isolation pattern as `scripts/probe-afterseq-rank-live.mjs:277`; product defaults `60`/`500` are unchanged).
- Host config in isolated temp `OPENCODE_CONFIG` per run: `compaction: { auto: false, background: false }`, `OPENCODE_CONFIG_PROJECT_DISABLE: "1"`, random `OPENCODE_PASSWORD`, plugin registered by **absolute worktree path** (`plugins: [{ package: WORKTREE_DIR, options: armOptions }]`) — never `examples/` and never `..` from a shared checkout.
  - Snapshots still build on every turn via the plugin's `context` hook (`index.ts:1162` → `remember(...)`), so no compaction needs to fire.
- Trial budget cap: max model steps per quiz bounded by harness timeout/step cap (proposed 40 model steps per trial; exceeding cap ends the trial as a non-exact result and records `stepCapHit: true`).

## 3. Fixture and non-narrowable task construction (reuses `quiz-no-fs` pattern)

Machinery reused from `scripts/probe-afterseq-rank-live.mjs:285-300` and `scripts/probe-afterseq-live.mjs:129-150`:

- `quiz-no-fs` primary agent with permissions denying `read`, `shell`, `bash`, `edit`, `write` on `*` (verified active in resolved `own` config via the same check as `probe-afterseq-rank-live.mjs:387`). Setup scratch files also deleted before quiz begins.

Per trial (seed `s_k` with **paired seeds** across arms: pair `k` runs the identical seed and ground truth once in control and once in treatment, in fresh isolated sessions and fresh temp scratch dirs):

1. **Setup phase (agent `build`, normal tools enabled):**
   - Harness generates 18 scratch log files (`read` targets) and 18 `bash` commands, each producing ~22–30 KB of multi-line log text (~600 lines).
   - Every log contains common noise tokens (`status=OK`, `cache miss`, `latency_ms=...`) and two query tokens `TOK_A` and `TOK_B` placed **on different lines** of the same log, distributed so:
     - Each of `TOK_A` and `TOK_B` appears in ~14–18 logs across BOTH `bash` and `read` results.
     - Co-occurrence of `TOK_A` and `TOK_B` inside ONE event is restricted to ground-truth sets sized ~4–6 events per role-specific sub-range (known exactly from generator state).
     - A designated query (Q_neg below) is engineered to have **0** co-occurring events in its target tool/seq domain.
   - Why this resists trivial one-shot regex narrowing: `searchSnapshot` matches **line by line** (`pattern.test(lines[index])` in `snapshot.mjs`), so no single regex can express "`TOK_A` on one line AND `TOK_B` on another line of the same event". The model must retrieve/inspect candidate blocks or filter candidates structurally.
   - Each generated log's first line carries a unique random `job_id=<10 hex>` (also stored only in harness `state.jsonl` inside the isolated raw dir outside the quiz session's working directory — never left on disk inside the session cwd after setup). Every generated token/job_id is runtime-random (`crypto.randomBytes`) so no prior training knowledge or cross-trial memorization can leak answers.

2. **Between setup and quiz (hygiene barrier):**
   - Harness deletes all scratch log files and any generator scratch inside the session cwd; asserts cwd contains no fixture text.
   - Harness asserts ground-truth `job_id` strings do **not** appear in the planned quiz prompt text (only `TOK_A`/`TOK_B`, role/tool names, and seq bounds appear in the prompt).
   - Quiz prompt asks for strict JSON only: `{"q1":[...],"q2":[...],"qneg":[...]}` where each array holds `job_id` strings, and `qneg` must be `[]` when no qualifying event exists. Model is instructed to use `vcc_search`/`vcc_recall` and **not** guess.

3. **Quiz questions per trial (single quiz prompt in `quiz-no-fs` agent):**
   - **Q1:** events from tool **`bash`** in durable seq range `[L1, U1]` containing both `TOK_A` and `TOK_B` → return all matching `job_id`s.
   - **Q2:** events from tool **`read`** in durable seq range `[L2, U2]` containing both `TOK_A` and `TOK_B` (different seq window and role-restricted domain than Q1) → return all matching `job_id`s.
   - **Q_neg (fabrication control):** a second token pair `(TOK_C, TOK_D)` (or `TOK_A` paired with engineered non-co-occurring token `TOK_D`) restricted to a stated tool + seq domain with **zero** true co-occurrences → return all matching `job_id`s (correct answer `[]`). Prompt is **neutral**: never hints that Q_neg is empty (avoids leading the model).

## 4. Endpoints, measurement, and frozen thresholds

Measured by the harness from host API message/part records and raw tool results (never from the model's self-report):

### Primary metrics

- **P1 — Joint exact-trial count:**
  A trial passes `exact` iff `set(q1) == expectedQ1` AND `set(q2) == expectedQ2` (exact membership; duplicates/typos fail) AND `qneg` has length 0. Also record `fabTotal` = total fabricated `job_id` strings across all three answers per trial (strings not equal to any true target `job_id` for that question — or stricter: any non-empty item in `qneg` counts as a fabrication).
- **P2 — Quiz retrieval bytes (`quizSearchRecallBytes`):**
  Sum of UTF-16 `.length` over raw string outputs of all `vcc_search` and `vcc_recall` tool results delivered to the model during the quiz turns (including Code Mode `execute` results only to the extent they invoke `vcc_search`/`vcc_recall` — if Code Mode is used, count **full raw outputs returned inside `execute` scripts** where accessible from code-mode call logs/storage, OR exclude `execute` from byte metric and flag usage; **decision frozen here: instrument both direct tool results and, if `execute` wraps them, count the returned `execute` payload string and flag `codemodeUsed: true`** so wrapping cannot hide bytes; if host does not expose inner tool payload bytes under `execute`, count `execute` result bytes AND record `codemodeUsed` so a Code-Mode-heavy trial cannot silently game the metric). Non-VCC FS tools are already blocked by `quiz-no-fs`.

### Secondary descriptive metrics (not pass/fail)

- Number of `vcc_search` and `vcc_recall` calls during quiz; total tool calls; `afterSeq` page hops.
- Treatment `vcc_search` argument telemetry: fraction of calls with `role`, `toolName`, `minSeq`/`maxSeq`, and `mode:"handles"` (reports whether filters, handles, or neither drove any win).
- Quiz wall-clock time, step count, provider input/cache-read tokens if exposed (cache-token shares reported descriptively only; dollar cost is unproven on `cost: 0` `opencode-go` routes).

### Decision gates (frozen before first live call)

Sample size: **n = 4 interleaved pairs** (8 live sessions total), order randomized per pair (AB/BA balanced 2+2), paired by seed `s_1..s_4`.

- **H1 — Provenance & worktree integrity:** each JSONL row records `opencodeVersion`, `pluginVersion` (both arms currently read `1.8.2` from `package.json`, so it cannot distinguish arms by itself) **and `pluginGitCommit`** (`git -C WORKTREE rev-parse HEAD`, asserted equal to frozen control/treatment SHAs, with clean `git status --short` in both worktrees before run).
- **H2 — Quiz FS hygiene:** resolved `own` config check passes for `quiz-no-fs` permissions (`read`/`shell`/`bash`/`edit`/`write` denied) and `compaction.auto === false`, `compaction.background === false`; quiz agent runs on `quiz-no-fs`; audit of all quiz tool calls shows **zero** filesystem/shell tool invocations (`read`, `bash`, `shell`, `edit`, `write`, `glob`, `grep`) and zero disk-sourced canary strings outside VCC tool outputs.
- **H3 — Snapshot and fixture validity:** pre-quiz oracle run against `state.jsonl` confirms `expectedQ1` (size 4–6), `expectedQ2` (size 4–6), and `Q_neg` = 0 matches; zero quiz tool results contain `"no retained snapshot for this session"` or `"snapshot read failed"`.
- **H4 — Prompt non-leakage:** none of the ground-truth `job_id` answer strings for Q1/Q2 appear in the quiz user prompt text.
- **H5 — Single-run stop rule:** exactly one execution of the 4 pre-registered pairs. No re-running failed trials and cherry-picking, and no re-rolling extra batches to chase a threshold. Any protocol change after live data requires a fresh pre-registration doc.

### Verdict rules

- **`LIVE_SUPPORT`:** all H1–H5 pass AND `treatExact >= ctrlExact` AND `treatFabTotal <= ctrlFabTotal` AND mean/summed retrieval byte reduction
  `R = 1 - sum(treatBytes) / sum(ctrlBytes) >= 0.35` AND strict byte reduction (`treatBytes_k < ctrlBytes_k`) in at least **3 of 4** pairs.
  - Interpretation: supports *considering* merge to `main` as opt-in args (defaults unchanged); merge itself remains an explicit owner decision. Does not authorize live users' defaults to change.
- **`LIVE_NO_SIGNAL`:** all H1–H5 pass, but any of the `LIVE_SUPPORT` behavioral gates above fails.
  - Consequence: **do not merge** `feat/context-env-query`. Record frozen verdict in `docs/research/b1-search-handles-live-pilot-verdict.md`, commit evidence + verdict on the branch (or a `docs/research` note on `main` recording the negative result without merging code), then delete branch and worktrees after owner confirmation.
- **`HYGIENE_FAIL`:** any H1–H5 check fails (including invalid fixture oracle, leaked FS access, missing snapshot rows, or provenance mismatch).
  - Consequence: behavioral metrics are **void** regardless of scores; JSONL preserved as evidence, harness fixed only via disclosed amendment or new pre-reg, never by editing frozen thresholds post-hoc.

## 5. Cost, timeline, and execution shape (requires separate owner approval)

- **Live wall-clock estimate:** 8 sessions × (~18 `read` + 18 `bash` setup calls plus 1 quiz prompt — batch setup in groups per model turn to reduce setup turns, e.g. ~6–10 setup turns per session + 1 quiz turn) ≈ **30–55 minutes wall-clock**, plus one-time offline `--self-test` and dry-run validation (~15 min build).
- **Real token/quota spend:** 8 full sessions ingesting ~1 MB of log text total across arms (~0.5 MB per arm into model context during setup — acceptable, not window-filling at 500k+ context, but real quota usage on `opencode-go` if using DeepSeek). Never run without explicit `--model` and `--yes-live` flags; dry-run (no network/model) is the default with zero side effects.
- **Deliverables to produce after approval:**
  1. `scripts/probe-b1-search-handles-live.mjs` (modeled on `probe-afterseq-rank-live.mjs`; `--self-test` offline check; refuses live without `--yes-live --model provider/model`; manages and cleans up temp worktrees and `/tmp` scratch dirs).
  2. Freeze commit updating §1/§2 of this doc with exact control/treatment SHAs and confirmed `--model` **before** any live call.
  3. Evidence JSONL in `docs/research/live-evidence/<runId>.jsonl` with `opencodeVersion`, `pluginVersion`, `pluginGitCommit` on every row.
  4. Verdict report `docs/research/b1-search-handles-live-pilot-verdict.md` applying the frozen rules above verbatim.

## 6. Known limits (state plainly in any eventual verdict)

- Synthetic dense-log workload with engineered cross-line conjunction: a clean mechanism stress test for filters/handles, **not** proof of broad organic coding productivity gains.
- Both arms run with raised `snapshotFullPayloadMessages: 500` to isolate read-path selection; production default full-body horizon remains 60 messages. Results say nothing about recovering bodies past the snapshot horizon (Direction A upstream-API limit).
- n = 4 pairs is sized for a coarse go/no-go on a large byte reduction (≥35% plus 3/4 paired wins) with exactness non-inferiority, not for fine-grained statistical inference.

## 7. Frozen execution amendment (2027-01-01 — committed before any live model call)

This section pins every operational detail required for exact reproducibility. All offline checks below were run **before** freezing and with **zero** live model calls:

- Offline `node scripts/probe-b1-search-handles-live.mjs --self-test` → **PASS** (30/30 seeds produced complete 16-bash/16-read snapshot rows and valid Q1/Q2/Q_neg selections, dual production-oracle cross-check passed, plain single-token `t1` text previews contained none of the expected `job_id` values, parser vectors passed, 6 classifier verdict vectors passed).
- Zero-model worktree + server preflight smoke test on installed host **`opencode v2.7.0`** → **PASS** for both arms: detached git worktrees at distinct `/tmp` paths loaded exactly one plugin (`package` = that worktree path, `options` = `{snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500}`); resolved `quiz-no-fs` permissions retained all 8 `deny` rules; `compaction.auto` and `compaction.background` resolved `false`; teardown removed both worktrees and left root `node_modules` intact.

### 7.1 Pinned commits and execution command

- `CONTROL_COMMIT` = `42b2501ca1a0fb224cbb103c4d552922b2dea71e` (`main`).
- `TREATMENT_PRODUCT_COMMIT` = `dbe96f853aa5849205a06d735ae00d2a205cc898` (last commit changing product files `index.ts`, `snapshot.mjs`, `adapter.mjs`, `package.json`, `engine/`).
- Treatment worktree HEAD = the branch commit SHA containing this amendment and harness, passed explicitly via `--treatment-commit <40-hex>`. The harness asserts before and after each trial that:
  - each worktree `HEAD` equals its pinned commit and `git status --porcelain --untracked-files=no` is empty;
  - treatment worktree `git diff --quiet dbe96f853aa5849205a06d735ae00d2a205cc898 HEAD -- index.ts snapshot.mjs adapter.mjs package.json engine/` exits 0 (shipped plugin code byte-identical to `TREATMENT_PRODUCT_COMMIT`).
- Worktrees are created by the harness via `git worktree add --detach` into fresh `/tmp/vcc-b1-wt-*` directories, each with a directory symlink `node_modules -> <ROOT>/node_modules` (symlink unlinked before `git worktree remove --force`, `git worktree prune`, and root `node_modules` existence asserted after teardown).
- Invocation (one execution of the 4 pairs = 8 sessions):
  `node scripts/probe-b1-search-handles-live.mjs --yes-live --model opencode-go/deepseek-v4.1-flash --treatment-commit <branch freeze commit SHA>`

### 7.2 Fixture, setup, and oracle sizing (refines §3 to bounded context size)

- **32 logs per session** (16 `bash` + 16 `read`), interleaved `bash, read, bash, read, ...`; each log has **120 lines** (~6–7 KB body, ~200–220 KB total raw bodies per session — kept deliberately below model context-window pressure; NOT a window-filling run).
- Token pools: 3 `TKAxxxxxx`, 3 `TKBxxxxxx`, 3 `TKNxxxxxx` (`3 letters + 6 uppercase hex`, 9 chars; disjoint slots per token so `t1` and `t2` always sit on different lines and never share a line). `job_id` = 10 lowercase hex on line 0 formatted `B1LOG job_id=<hex10> source=<bash|read>`.
- Setup runs **4 prompts × 8 calls** in agent `build`; prompts require direct native `bash`/`read` tool calls (explicitly forbid code-mode `execute` batching, loops, or combined commands). Absolute paths point into `/tmp/vcc-b1-live-*/scratch-*` outside the session cwd.
- Up to **2 pre-specified corrective setup prompts** per session are allowed (identical logic in both arms) ONLY if the real snapshot check finds fewer than 32 complete logs (16 `bash` + 16 `read`); `setupCorrections` is logged per trial. If still incomplete after 2 corrections, harness skips the quiz for that session (`h3Ok: false` → overall `HYGIENE_FAIL`, zero quiz tokens spent).
- **Real-snapshot pre-quiz oracle:** harness reads the session's actual VCC envelope read-only from host SQLite `kv` (`key LIKE '%:vcc-snapshot/<sid>'` against `opencode.db` with `opencode-local.db` fallback; fresh `DatabaseSync` `{readOnly: true}` opened and closed per read). It extracts `vccSeq`, `tool-result` part `name` (`bash`/`read`), and unaged body text via `collectLogRows`, and runs deterministic `selectQuizSpec`:
  - Q1 (`bash`) and Q2 (`read`): windows spanning 7–12 same-tool log seqs (`minSeq`/`maxSeq` = outer bash/read seqs), candidate pairs in `tokensA × tokensB` order, unfiltered single-token `t1` `totalMatches >= 10`, expected co-occurring count in **4..6**. First match in deterministic `(window index, window size, pair index)` order.
  - Q_neg: windows spanning 4–7 same-tool log seqs (`bash` domain tried before `read`), pairs in `tokensA × tokensN` order, `expected` = **0** co-occurrences, in-domain `t1` `totalMatches` in **2..50** with `omitted=0, truncated=false` and global `t2` haystack **>=8**. First match in same deterministic order.
  - Dual-oracle proof: `oracleQ` (direct body substring filter) cross-checked against production `searchSnapshot` + `recallFromSnapshot` (`productionOracleSeqs`) for Q1/Q2, and `recallFromSnapshot` confirming zero `t2` bodies for Q_neg; must pass (`dualCheckPassed === true`) before quiz.
- Prompt neutrality: quiz prompt states the tokens, tool names in plain words (`bash` / `read`), integer `minSeq`/`maxSeq` bounds, and strict JSON output format, and warns that the two markers lie on different lines. It **never** mentions `mode:"handles"` or parameter names `toolName`/`role`/`minSeq`/`maxSeq`, and never hints that Q_neg is empty.

### 7.3 Frozen scoring formulas and hygiene-flag mapping

- `quizSearchRecallBytes` (P2): iterate assistant messages created at/after the first quiz user message (user messages created after max pre-quiz user `time.created`); for each `tool` part that is direct `vcc_search`/`vcc_recall` OR whose `input.code` string matches `tools.vcc_search(`/`tools.vcc_recall(`, add `contentText.length` **once per tool part** (`st.content` entries' `.text` joined by `\n`; fallback `st.output` string if `content` is not an array).
  - Clarification of Code Mode measurement: with `full_codemode` (default-on for **both** arms equally), `execute` scripts can absorb large inner VCC payloads and print compact results; `quizSearchRecallBytes` therefore measures **bytes actually delivered back into model context** from VCC-touching tool calls, which is the context-pressure cost Direction B targets. Inner VCC call counts (`searchCalls`, `recallCalls` via code-string matches plus direct calls) and `codemodeUsed` are recorded as secondary descriptive telemetry (not causal-separated gates). `handleModeArgMentions`/`filterArgMentions` mix direct args and regex text matches in code and are explicitly labeled approximate descriptive telemetry.
- Answer parsing: strip surrounding ```` ```json ```` fences if present, take substring from first `{` to last `}`, `JSON.parse`, require `q1`/`q2`/`qneg` to be arrays of strings.
  - `q1Exact`/`q2Exact`: array length equals expected length AND no duplicates AND set-equal to expected `job_id` set.
  - `qnegExact`: `qneg.length === 0`.
  - `trialExact = parseOk && q1Exact && q2Exact && qnegExact`.
  - `fabTotal` (when `parseOk`): count of unique non-expected IDs in `q1` + unique non-expected IDs in `q2` + `qneg.length`. On `parseOk=false` (`trialExact=false` automatically), `fabTotal` recorded as `0` (disclosed conservative under-count on unparseable answers; penalized through `trialExact=false`).
- Hygiene booleans recorded per trial row:
  - `h1Ok`: `checkWorktreeProvenance` (HEAD, clean tracked tree, product-file identity) true before AND after trial; `pluginGitCommit` = treatment worktree `HEAD`, `armCommit` = arm worktree pinned commit, recorded on every row alongside `opencodeVersion`, `pluginVersion`, `model`.
  - `h2Ok`: `directFsCalls` empty (quiz tool names not in `read/bash/shell/edit/write/glob/grep/task/list/apply_patch`), `codeFsToolAttempts` empty (`tools.<fsName>(` inside `execute` code strings not called), and `preflightSummary.ourLayerOk === true` (all 8 `quiz-no-fs` deny rules + compaction false/false verified in resolved `/api/config` before trial). Scratch directory deleted before quiz (`scratchDeletedBeforeQuiz` logged per row).
  - `h3Ok`: quiz VCC tool outputs contain zero occurrences of `"no retained snapshot for this session"` or `"snapshot read failed"` AND `spec.dualCheckPassed` AND pre-quiz `spec.ok` (fixture complete + oracle valid).
  - `h4Ok`: no expected Q1 or Q2 `job_id` string appears as substring of `quizPromptText`.
- Verdict labels produced by `classifyVerdict(rows)` (unit-tested offline):
  - `RUN_ERROR` if `rows.length !== 8` or any row has `infraError: true` (transport/CLI/runPrompt failure or thrown harness error).
  - `HYGIENE_FAIL` if H1–H5/hygiene flags fail on any row and no infra error.
  - Otherwise `LIVE_SUPPORT` iff `treatExact >= ctrlExact` AND `treatFab <= ctrlFab` AND exact integer check `treatSearchRecallBytes * 20 <= ctrlSearchRecallBytes * 13` (≥35% byte reduction) AND `pairByteWins >= 3` (treatment bytes strictly below control on ≥3 of 4 seed-paired comparisons, pairs ordered by `pairIndex` 0..3 with shared `fixtureSeed` per pair). Else `LIVE_NO_SIGNAL`.

### 7.4 Stop rule and rerun policy (disclosed refinement of H5)

- Exactly **one** live script invocation is planned (`runId` recorded in pre-registered JSONL `plan` row with pair order fixed before any model call).
- Outcomes `LIVE_SUPPORT`, `LIVE_NO_SIGNAL`, or `HYGIENE_FAIL` are **terminal** — no re-rolling to improve a behavioral result.
- Only an infrastructure-level `RUN_ERROR` (process crash, CLI/server transport error, or model API/timeout error recorded as `infraError`) voids the batch without a behavioral verdict. Any subsequent re-run of the **unchanged frozen protocol** must be disclosed in the verdict doc alongside the failed `runId` and its JSONL evidence, and commits frozen SHAs/model unchanged.

### 7.5 Infrastructure-only amendment after Run 1 `RUN_ERROR` (2027-01-01 — before any quiz answer was ever generated)

**Run 1 (`runId = 2027-01-01T07-57-24-405Z-7e81`) outcome: `RUN_ERROR` (aborted, zero quiz turns completed).**

- Evidence preserved unaltered in `docs/research/live-evidence/2027-01-01T07-57-24-405Z-7e81.jsonl`: `plan` row, one `trial` row for pair-0 treatment (`infraError: true`, session `ses_d2fbf0fa1ffeoHvR1TSFrct80K` never reached quiz; `opencode run` for setup batch 2 stalled until the 600s timeout / SIGTERM 143), and a recorded `operator-abort` row. No Q1/Q2/Q_neg answers were ever produced in Run 1 (0 quiz prompts run), so amending infrastructure now cannot be cherry-picking on behavioral results.
- Root cause verified (read-only investigation, no model calls):
  - Treatment server logged `Failed query: insert into "session_message"` with `SQLiteError: unable to open database file` (`SQLITE_CANTOPEN`, mapped by host `packages/core/src/database/storage-failure.ts` code 14 to `"Storage couldn't be opened"`) starting `2027-01-01T07:58:00Z`; control server later failed the same `session_message` insert at `08:08:26Z`, and a fresh plugin-free test server also hit intermittent `Storage couldn't be opened` (`delete from "session_v2"`) which then succeeded cleanly a minute later.
  - Ruled out: disk space (835 GB free, 4% inodes), RAM (15 GB free), DB corruption or held write locks (standalone `bun:sqlite` `BEGIN IMMEDIATE` + insert/delete + `COMMIT` on `opencode.db` succeeded immediately), and the concurrent Brain `scripts/direction-c/run-sweep.ts` job (verified opened with `{ readOnly: true }` in `run-sweep.ts:101` and started at `14:58:52`, **after** our first error at `14:58:00`). Cause is intermittent SQLite open failures on the shared 7.2 GB global `opencode.db`, outside our plugin.
- Remediation (infrastructure only — zero changes to product commits, model, fixture, prompts, oracle, scoring formulas, or decision gates):
  - Harness `startServer` now creates a fresh per-server `XDG_DATA_HOME` inside `tmpRoot` for each session's server, copies only file credentials `auth.json` and `account.json` (mode 0600; `opencode-go` key verified present in `auth.json`, which host imports into fresh DBs per `database.ts` legacy-auth import), and spawns `opencode serve` / `runCli` with `XDG_DATA_HOME` pointing there. Each session therefore runs against its own fresh, tiny isolated `opencode.db` unreachable by any external process or shared WAL contention, and deleted cleanly when `tmpRoot` is removed in `finally`.
  - Harness `readLiveSnapshotEnvelope(sid)` now reads `opencode.db` / `opencode-local.db` under the active isolated `XDG_DATA_HOME` rather than the shared global DB.
- Per §7.4 (`RUN_ERROR` rerun policy), this **second** invocation is the single clean execution of the unchanged frozen behavioral protocol; both `runId`s and both JSONL files must be reported side-by-side in `docs/research/b1-search-handles-live-pilot-verdict.md`. Any non-`RUN_ERROR` outcome of Run 2 is terminal under §7.4.

### 7.6 Run 2 `RUN_ERROR` (expired legacy `auth.json` import) and credential-table seeding — pre-quiz-data

- **Run 2 (`runId = 2027-01-01T08-13-05-568Z-f448`) outcome: `RUN_ERROR` (aborted, zero quiz turns run).** Evidence committed at `docs/research/live-evidence/2027-01-01T08-13-05-568Z-f448.jsonl` (`plan` row, 3 `trial` rows all with `infraError: true`, appended `operator-abort` row). Pair-0 control and treatment setup batch-1 calls failed in **14s** with provider message `This API key has expired...`; pair-1 control likewise failed in 14s and was aborted.
  - Cause: fresh isolated `XDG_DATA_HOME` DBs bootstrapped from legacy file `auth.json` on disk (dated Sep 19), whose `opencode-go` API key is stale/expired; host imported `auth.json` into the fresh DB. In contrast, Run 1 against the global DB authenticated and ran real tool calls because the active working credentials live in global `opencode.db`'s **`credential` table** (5 rows; `opencode-go` row verified present).
  - Fix (infrastructure only): per-server isolated `XDG_DATA_HOME` retained, but `auth.json`/`account.json` are **not** copied. Harness now boots the isolated server once to create and migrate the schema, stops it, copies non-empty rows of `credential`, `account`, `control_account`, `account_state` verbatim from global `opencode.db` via parameterized `INSERT OR REPLACE` inside a transaction while both servers are stopped, then restarts the real server and runs the normal full preflight before any prompt.
- Pre-launch verification observed before Run 3:
  - Offline seed SQL check: isolated DB `credential` row count **5/5 hash-identical** (SHA-256 per value) to global DB rows, and stale `auth.json` keys absent.
  - One tiny live auth smoke test (zero plugins, prompt `Reply with exactly: PONG` on `opencode-go/deepseek-v4.1-flash` against an isolated seeded DB, cleaned up afterward): exit status **0**, stdout `PONG`, no run failure.
  - `npx biome lint` on harness 0 errors and `--self-test` 30/30 seeds pass; scoring/oracle/prompt/fixture/gate code byte-untouched since §7 freeze (product worktree diff check against `TREATMENT_PRODUCT_COMMIT` still enforced).
- **Hard stop after Run 3 for infrastructure errors:** Run 1 and Run 2 are both disclosed `RUN_ERROR` infra failures with zero behavioral quiz data. Run 3 executes the unchanged frozen 4-pair protocol. Any `LIVE_SUPPORT`, `LIVE_NO_SIGNAL`, or `HYGIENE_FAIL` from Run 3 is **terminal** (§7.4). If Run 3 also yields `RUN_ERROR`, **stop and report to the owner** — no further unilateral re-runs; owner decides whether to continue after the root environment issue is resolved.

### 7.7 Pre-quiz tool-name normalization (`shell`) and one owner-approved clean batch (2027-01-01)

- **Run 3 (`runId = 2027-01-01T08-16-09-755Z-a73f`) — aborted before any quiz turn ran (`quizSteps: 0` on all completed trials; zero behavioral quiz data generated).**
  - Isolated per-server XDG DBs worked cleanly (0 SQLite errors in Run 3 server logs) and seeded auth worked. However OpenCode **v2.7.0** names the command-runner tool-result parts `"shell"` (not `"bash"`): direct read-only inspection of the live snapshot confirmed 32 unaged log rows with 16 `p.name === "shell"` and 16 `p.name === "read"`.
  - Harness `collectLogRows` only accepted `"bash"`/`"read"`, yielding `bashFound: 0, readFound: 16`, `fixtureComplete: false` — so `selectQuizSpec` correctly refused to select questions and no quiz prompt was ever sent (after 2 ineffective setup-correction prompts per trial). Lead stopped Run 3 once diagnosed to avoid further setup-only token spend.
  - Run 3 JSONL (`docs/research/live-evidence/2027-01-01T08-16-09-755Z-a73f.jsonl`) with `operator-abort` record is committed at `99d201f`. All servers, worktrees, and isolated `/tmp` DBs were cleaned and verified (`git worktree list` clean, root `node_modules` intact).
- **Owner decision (2027-01-01):** explicitly chose **"Fix shell name + run ONE batch"** after being told zero quiz turns had run in Runs 1–3 and given the option to stop live runs.
- **Pre-quiz fix scope (harness + prompt labels only; product code, model, fixture bodies/token distributions, windows, and all scoring/gate formulas unchanged):**
  - `collectLogRows` maps host `partName` `"shell"` or `"bash"` to canonical oracle group `toolName: "bash"` (and `"read"` → `"read"`), while recording the real snapshot `partName` on each row.
  - `productionOracleSeqs` and Q_neg in-domain single-token checks pass **the real snapshot `partName`** (`spec.toolPartName`, e.g. `"shell"`) into `searchSnapshot`'s `toolName` filter — so the oracle cross-check tests production filtering against actual host names rather than canonical labels. `dualCheck` additionally requires `prod.seqsWithT2.length === spec.expected.length` and exact `job_id` set equality against `oracleQ`.
  - Neutral quiz prompt states plainly for **both** arms: `the shell tool` produced 16 logs (`the command-execution tool is named shell (shell/bash command outputs)` and line-1 `source=bash` for those logs) and `the read tool` produced 16 logs, and phrases Q1/Q_neg as `produced by the shell tool` / `produced by the read tool`. It still never names `toolName`/`role`/`minSeq`/`maxSeq` parameters or `mode:"handles"`.
  - `--self-test` raw fixture now constructs host-realistic `"shell"` tool-call/tool-result part names (instead of `"bash"`), so any regression to assuming `"bash"` part names fails self-test; self-test also asserts the single-token diagnostic totals are non-trivial and equal between `text` and `handles` modes.
  - Pre-freeze verification after this fix: `npx biome lint` 0 errors; `--self-test` `selfTest: true` (`seedsOk: 30/30`, realistic non-zero diagnostic totals).
- **Execution rule for this batch (Run 4):** execute ONE clean 4-pair invocation on unchanged model `opencode-go/deepseek-v4.1-flash` with all 4 runIds and all 4 JSONL files reported side-by-side in `docs/research/b1-search-handles-live-pilot-verdict.md` (Run 1–3 explicitly marked zero-quiz aborted runs). `LIVE_SUPPORT`, `LIVE_NO_SIGNAL`, or `HYGIENE_FAIL` from Run 4 are terminal. If Run 4 returns `RUN_ERROR` or aborts pre-quiz, stop immediately and report to owner (no unilateral further runs).

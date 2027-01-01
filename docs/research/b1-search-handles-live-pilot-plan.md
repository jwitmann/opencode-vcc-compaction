# Draft pre-registration: B1 `vcc_search` filters + `handles` live A/B pilot

**Status (2027-01-01): DRAFT PRE-REGISTRATION — NOT FROZEN FOR EXECUTION; NO LIVE RUNS APPROVED OR EXECUTED.**
Branch: `feat/context-env-query` (unmerged; `main` is untouched). Written before any live run or harness execution against a live model, per owner selection of the "Steer description + write pre-reg plan" path. Execution still requires:

1. Owner approval of this protocol, an explicit `--model provider/model`, and explicit live-run approval.
2. A committed harness (`scripts/probe-b1-search-handles-live.mjs`) plus an offline `--self-test` of fixture/oracle/pair-scoring logic passing before any live spend.
3. Freezing the exact control and treatment commit SHAs in this document (or a committed freeze amendment) **before** the first live API call.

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

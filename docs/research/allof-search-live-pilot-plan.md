# Pre-registration (executed — `LIVE_SUPPORT`): `vcc_search` `allOf` cross-line conjunction live A/B pilot

**Status (2027-01-01): EXECUTED — terminal classification `LIVE_SUPPORT` (verdict: `docs/research/allof-search-live-pilot-verdict.md`, runId `2027-01-01T10-38-45-520Z-e30a`, merge to local `main` authorized by frozen merge bar). The frozen §7/§9 text below is unmodified.**
Branch: `feat/search-allof` (off updated `main` at `22829eba3995f81f8c23d05df432eab5e56a6fb5`; `main` is untouched by this branch). Written after offline prototype, selftests, wiring tests, and deterministic offline benchmark only. Executing any live session requires a separate explicit owner approval, owner sign-off on (or edits to) this draft's sample size, model, and frozen thresholds, and explicit `--model provider/model`.

## 1. Relationship to prior B1 result and ownership of scope

- B1's combined bundle (`mode:"handles"` + filters) returned frozen terminal **`LIVE_NO_SIGNAL`** in `docs/research/b1-search-handles-live-pilot-verdict.md` (originally on unmerged branch `feat/context-env-query` at commit `06e3ba5`; its verdict and evidence are archived on `main`, and prototype code is preserved at local tag `archive/b1-context-env-query`; Run 4: exact 4/4 vs 4/4, 0 fabrications, byte reduction 17.47% vs ≥35% gate, 2/4 pair wins vs ≥3/4 gate). This plan **does not relitigate, subset, or re-run Run 4's seeds** — that verdict stands and B1's handles/filter bundle is NOT included here.
- `allOf` targets one **specific mechanism** isolated from Run 4's saved transcript autopsy:
  - In Run 4's losing pairs, `handles` discovery was small, but models then ran fan-out `vcc_recall` over 9–16 candidate seqs with `query:"B1LOG..."` and returned **~51,364 B** per step into context — **64–75%** of those trials' total retrieval bytes — because `query` default windows are long forward slices (up to ~24k chars), not tight match windows.
  - On updated `main` (`22829eb`), `vcc_recall` now ships opt-in `contextChars` (tight ±N window) as well as unchanged `query`/`offset` paging. Therefore the clean controlled question for THIS pilot is: **does server-side cross-line `allOf` conjunction (`vcc_search` `allOf`) reduce context bytes / tool round trips beyond a control arm that ALREADY has `contextChars`?**
  - Both arms therefore have identical `contextChars` support; the **only** product difference is `allOf` (pinned below).

## 2. Offline evidence so far (mechanism, NOT live behavioral proof)

- TDD vectors in `selftest.mjs` and `wiring-selftest.mjs` verify: within-event cross-line AND (terms in separate events never combine), literal non-regex case-insensitive `allOf` terms alongside regex `pattern`, `allOf` omitted/`undefined` byte-identity, non-paged ascending cut hint `with the same pattern and allOf`, multi-page `afterSeq` filtered walks without gaps/duplicates, invalid-input rejections, tool schema pins, and clean `vcc_search failed:` error wrapping.
- Deterministic offline script `npm run bench:allof` (`scripts/bench-search-allof.mjs`; 60 ~9.6 KB logs named `shell`/`read`, token A on 56 candidates, token B cross-line on 8 joint targets; canonical SHA-256 `c3d8aca027e7c138095f857d2294de71a7cc66a4f7a51e03b3c3b2892b9a2e3b`, byte-identical double run):
  - `allOf` search alone returned **exactly the 8 oracle seqs** in 1 call (**818 B** search text vs 3,656 B token-A-only search, **−77.63%**) with 0 negative-control hits.
  - Raw tool strings produced for complete 8/8 `job_id` extraction pipelines:
    - Per-seq full recalls after token-A search: **410,534 B** (8/8 job_ids).
    - One batched full recall after token-A search: **57,079 B** but covered only **1/8** target job_ids inside a single default recall budget (incomplete — forces retries or full-budget pulls).
    - Best `main`-only `contextChars` multi-step pipeline (token-A search → `contextChars` verify → tight job_id extract): **14,458 B** (8/8 job_ids).
    - `allOf` search + tight job_id recall: **2,247 B** (8/8 job_ids) — **−99.45%** vs per-seq full recalls and **−84.46%** vs the `main` `contextChars` pipeline.
  - **Explicit offline limit:** inside Code Mode `execute`, a script can keep intermediate strings out of model context and return only the final JSON (~88 B floor for ALL strategies). Offline raw tool-payload savings do NOT establish that live models choose `allOf` or print fewer bytes into context. That is precisely what a live pilot would test.

## 3. Ex-ante target workload regime (fixed before any live run)

Why case parameters are chosen structurally, not by filtering losers:

- `allOf`'s advantage scales with **candidate fan-out width**: how many candidate messages contain token A (each ~9.5 KB) while only a small subset also contain token B on another line. Run 4's shortlist was narrow (`t1` alone matched only ~5–6 logs), making per-seq verification cheap enough to mask formatting gains — and losing pairs were dominated by one large verification recall.
- We therefore fix an ex-ante **wide-shortlist cross-line conjunction** generator (applied uniformly to BOTH arms, never filtered by arm outcomes):
  - **40 `shell`-produced logs** and **20 `read`-produced logs** per session (~120 lines / ~9–10 KB each), persisted unaged.
  - For `Q1` (over `shell` logs): token `A1` occurs on one line in **32–38 of the 40** logs (wide shortlist); token `B1` occurs on a **different line ≥50 lines away** in exactly **4–6** of those `A1`-positive logs. True answer is the set of `job_id`s of exactly those joint logs.
  - For `Q2` (over `read` logs): token `A2` occurs in **14–18 of the 20** logs; token `B2` on a distant line in exactly **3–4** of them.
  - Negative control `Q_neg`: conjunction of `A1` with `C_absent` where `C_absent` occurs on lines of OTHER logs (cross-event decoy) but NEVER in any `A1` log — true answer is exactly `[]`. Fabrication = returning any `job_id` for `Q_neg`.
  - Tokens (`job_id` and `A/B/C` tokens) are generated at runtime via `crypto.randomBytes`, never hardcoded in the repo, and **never included in the quiz prompt**. Quiz prompt asks for exact sorted `job_id` sets in a strict JSON shape (scoring set-equality on `job_id`s; parser vector-tested offline). Prompt wording is identical in both arms and **neutral**: it does not mention `allOf`, `contextChars`, regex tricks, or specific patterns.
- Fresh seeds: fixture salts derive from a fresh `runId` (`<timestamp>-<random hex>`) plus `pair-${k+1}` (`${runId}:allof-seed-${k+1}`), disjoint from Run 4's `${runId}:pair-seed-${k+1}` namespace and generated by this plan's own wide-shortlist generator.
- Fixture completeness gate BEFORE quiz (fail-closed, aborts trial before quiz prompt if unmet):
  - All 60 log bodies present in the live stored snapshot, **unaged**, exact expected `vccSeq`s and oracle joint sets computed from the **live stored `vccSeq`s** cross-checked against an independent body substring oracle AND `searchSnapshot` cross-check (no hardcoded line offsets assumed — computed from `projectMessageText` like `bench:allof`).
  - Pre-quiz oracle verification asserts exact generator cardinalities (`A1` candidate count in 32..38, joint Q1 count in 4..6, `A2` in 14..18, joint Q2 in 3..4, negative control joint count 0). Any deviation → `RUN_ERROR` / `HYGIENE_FAIL` pre-quiz (no quiz tokens spent).

## 4. Arms, provenance, environment, and prior harness lessons baked in

- Host binary recorded via `opencode --version` per row. Proposed `--model`: `opencode-go/deepseek-v4.1-flash` (subject to owner confirmation at approval time).
- **Control:** clean detached worktree of `main` pinned to its full SHA at freeze time (must contain commit `22829eba3995f81f8c23d05df432eab5e56a6fb5` — `contextChars` present, `allOf` absent).
- **Treatment:** clean detached worktree of frozen `feat/search-allof` commit (must contain `22829eb` as ancestor). Harness asserts `git merge-base --is-ancestor 22829eba3995f81f8c23d05df432eab5e56a6fb5 <treatSha>` and that `adapter.mjs`, `engine/`, and `package.json` dependencies are unchanged relative to control.
- Worktrees registered by **path** in isolated per-arm `opencode.jsonc` (prevents host plugin cache conflation); `node_modules` symlinked into worktrees from repo root and **unlinked before `git worktree remove --force`** (never follow symlink into root `node_modules`). Cleanliness (`git status --porcelain` empty) and `pluginGitCommit` (`git rev-parse HEAD` of plugin root recorded per row) verified before AND after every trial.
- Per-server **isolated `XDG_DATA_HOME`** fresh DBs (proven in Run 4 to eliminate global `opencode.db` `SQLITE_CANTOPEN` contention; global DB never written by trial sessions) seeded ONLY with `credential` table rows copied from the live global DB after bootstrap boot (proven in Run 4 — never rely on stale on-disk `auth.json` API key), plus required config copy. `opencode.jsonc` sets:
  - plugin path = that arm's worktree with `{ "snapshotFullPayloadMessages": 500, "snapshotMaxMessages": 500 }` (both arms identical — isolates cross-line discovery from horizon aging; production defaults unchanged), `compaction.auto: false`, `compaction.background: false`, `OPENCODE_CONFIG_PROJECT_DISABLE: "1"`.
  - `quiz-no-fs` agent with explicit `deny` on all FS/shell/subagent tool actions used in Run 4 (reuse exact 8-action permission list from `59d8b46`'s harness — commit `59d8b46` preserved at local tag `archive/b1-context-env-query`, path `scripts/probe-b1-search-handles-live.mjs` — verified via `opencode debug config` / agent inspection preflight; deny list active on both arms).
- Host tool-part naming (Run 3 lesson): OpenCode v2.7.0 names command-runner tool parts `shell`. Ingestion prompts tell the model to run bash commands and read files via native tools; pre-quiz collector maps host `p.name === "shell" || p.name === "bash"` to the `shell` group while preserving real `partName` (`shell` vs `read`). Generation (`gen.mjs` writing/printing files) and quiz run in a scratch dir **outside any real project**; log files on disk are **deleted before the quiz** (verified absent) so neither arm can read answers from disk — and FS tools are additionally denied in `quiz-no-fs`.

## 5. Sample size, pairing, randomization, and budgets

- Proposed **n = 4 seed-paired trials per arm** (`pairIndex` 0..3), each seed run once in Control and once in Treatment in **fresh sessions** (8 sessions total), interleaved in fixed pre-committed balanced order (`T,C`, `C,T`, `T,C`, `C,T` — pair order frozen in `plan` JSONL row before any live call).
- Setup ingestion batches (e.g. 8 files per prompt) until all 60 files' contents have appeared as unaged tool results in the live snapshot (pre-quiz completeness gate §3); cap setup prompts at 12 per session (any more → `HYGIENE_FAIL`, quiz not run). Identical setup prompt templates for both arms (no mention of `vcc_search`/`allOf` in setup).
- Per-prompt timeout 600s (`opencode run` subprocess killed on timeout; classification follows frozen `RUN_ERROR` vs `HYGIENE_FAIL` precedence in §6 — never silently dropped). Total batch expected ~20–40 min wall-clock based on Run 4's ~2–2.5 min per session once infra was isolated.
- Both arms `snapshotFullPayloadMessages: 500`/`snapshotMaxMessages: 500` isolate read-path strategy; results do NOT speak to recovery beyond production's default 60-message full-payload horizon.

## 6. Metrics and proposed frozen gates (identical byte bar to Run 4 — no goalpost lowering)

Primary P2 retrieval-byte metric (`quizSearchRecallBytes`) — **identical formula to Run 4**:

- Sum of `contentText.length` for every quiz-step `tool` part that is `vcc_search` or `vcc_recall` directly OR whose `execute` `input.code` references `tools.vcc_search(` / `tools.vcc_recall(` (counted ONCE per tool part; intermediate strings kept inside Code Mode JS do NOT count — only strings actually returned/printed by the tool result into model context count). `quizSearchRecallBytes` counts both arms symmetrically.

Secondary descriptive metrics (never rescue a failed primary gate):

- Per-trial `searchCalls`, `recallCalls`, `vccToolCallCount`, number of `contextChars` mentions in `vcc_recall` args/code, number of `allOf` mentions in `vcc_search` args/code (treatment mechanism-adoption telemetry), quiz step counts, wall time, and how often treatment scripts printed large intermediate strings.

Scoring & hygiene:

- `trialExact = (Q1 returned job_id set === expected Q1 set) && (Q2 returned job_id set === expected Q2 set) && (Q_neg returned set is empty)`. Duplicates in model output list count as wrong (strict canonical JSON parse + array-set equality requiring exact length; malformed/non-JSON final answer = `false`).
- `fabTotal` is defined NOW in full so it cannot be adjusted later: `fabTotal = negReturnedCount + outOfUniverseCount`, where `negReturnedCount` = number of elements (counting multiplicity) in the model's returned `Q_neg` array (`0` when absent/non-array → invalid JSON parse marks `trialExact=false` separately), and `outOfUniverseCount` = number of elements in returned `Q1` and `Q2` arrays that are NOT strings belonging to that trial's oracle universe of 60 valid `job_id`s. Report `negReturnedCount` and `outOfUniverseCount` separately alongside `fabTotal`.
- Hygiene gates `h1..h5` (all must hold): clean worktrees + exact pinned commits before/after (`h1`), zero direct FS tool calls and zero FS tool calls inside `execute` code, all 8 deny permissions active (`h2`), zero snapshot error markers (`payload aged out`, `snapshot unavailable`, etc.) in VCC tool outputs, scratch log files confirmed deleted before quiz, dual-oracle completeness pass (`h3`), zero expected `job_id` strings present in quiz prompt text (`h4`), and **no behavioral re-rolls / subsetting after a terminal result** (`h5`).

Proposed terminal classification (`classifyVerdict`, deterministic unit vectors required in offline self-test of harness):

- `RUN_ERROR`: any infra/setup failure before quiz completion that prevents evaluating 4 complete pairs (non-behavioral).
- `HYGIENE_FAIL`: any `h1..h4` violated or any trial fails setup completeness after cap — all scores void, never reported as PASS.
- `LIVE_SUPPORT` — requires **ALL** of:
  - `treatExact >= ctrlExact` (exact trials non-inferior), AND
  - `treatFab <= ctrlFab` (fabrication non-increasing), AND
  - **≥35% reduction** in total `quizSearchRecallBytes` across pairs (`treatBytes * 20 <= ctrlBytes * 13` — exact same 35% bar as Run 4, deliberately NOT lowered after a null), AND
  - Treatment byte count strictly lower than paired control in **≥3 of 4** seed pairs.
- `LIVE_NO_SIGNAL` — clean run and hygiene pass, but ANY of the four `LIVE_SUPPORT` conditions fails. **Terminal. Do not merge.**

## 7. Stop rules, merge bar, and teardown (draft for owner sign-off)

- **One clean batch stop rule:** `LIVE_SUPPORT` or `LIVE_NO_SIGNAL` from the single frozen batch is terminal for `allOf` on this workload. No re-running after `LIVE_NO_SIGNAL`, no dropping losing pairs, no changing thresholds post hoc. (Separate infra-only `RUN_ERROR` handling, if any, must be disclosed in a dated plan amendment before re-running and generate ZERO quiz data.)
- **Merge bar:** merge `feat/search-allof` to `main` ONLY on `LIVE_SUPPORT`. Even on `LIVE_SUPPORT`, review whether any tool-description footprint growth on pinned Code Mode catalog is justified (`allOf` is one optional field on `vcc_search`; `main` otherwise unchanged). On `LIVE_NO_SIGNAL`, leave unmerged and report negative result (branch cleanup / small docs-only note on `main` at owner's discretion).
- Teardown: stop both probe servers on ports 4201/4202, unlink worktree `node_modules` symlinks BEFORE `git worktree remove --force`, delete temp scratch dirs and isolated `XDG` dirs via guarded `fs.rmSync` on script-created literal prefixes (never `rm -rf` shell), verify `git worktree list` clean, root `node_modules` intact, no leftover processes, and commit evidence JSONL + verdict doc locally (never push).

## 8. Open decisions for the owner before freezing

1. Approve or adjust `n = 4` pairs (vs `n = 6` for lower pair-lottery variance — costs ~50% more live tokens/time). Note: if `n = 6` is chosen at approval, the paired-wins gate in §6 must be explicitly updated in the pre-execution freeze commit to **≥5 of 6** (preserving the ≥75% pair-win fraction of ≥3 of 4), and pair order balanced 3 `T,C` / 3 `C,T` — never decided after seeing data.
2. Confirm model (`opencode-go/deepseek-v4.1-flash` suggested for comparability with Run 4).
3. Confirm the **unchanged 35% byte-reduction + ≥3/4 paired-wins + exact/fab non-inferiority** gate (or pre-specify an alternative primary gate such as retrieval tool-call reduction BEFORE any live run — cannot be chosen after seeing data).
4. Provide explicit live-run approval and `--model` after a separate offline freeze commit of harness + `--self-test` + this plan with SHAs filled in.

---

## 9. Frozen pre-execution amendment (2027-01-01 — committed BEFORE any live model call)

**Status: FROZEN FOR ONE LIVE EXECUTION.** Owner approved live execution on 2027-01-01 (`go ahead` in response to the decision prompt asking for n, model, gate confirmation, and explicit live approval). Owner accepted the recommended defaults without modification:

1. **`n = 4` seed pairs** (4 control + 4 treatment = 8 fresh sessions; 8 prompts max per session — 6 ingestion batches of 10 logs + up to 2 corrective prompts — `setupPrompts <= 12` enforced in `h3Ok`).
2. **Model:** `--model opencode-go/deepseek-v4.1-flash` (recorded on every JSONL row alongside `opencodeVersion` and `pluginVersion`).
3. **Gates unchanged from §6 (identical 35% bar and ≥3/4 pair wins as Run 4):**
   - Hygiene `h1..h4` all true on all 8 rows (otherwise `HYGIENE_FAIL`; `H5` one-batch behavioral stop rule). `h1` includes `armFeatureOk`: control worktree `index.ts` has `contextChars: Schema.optional` and NO `allOf: Schema.optional`; treatment worktree `index.ts` has BOTH; treatment product files (`index.ts`, `snapshot.mjs`, `adapter.mjs`, `package.json`, `engine/`) `git diff --quiet` clean against `TREATMENT_PRODUCT_COMMIT`; all worktrees `HEAD` exact and clean before AND after each trial. Package dependency/version fields asserted identical to repo root before run; `allOf` and `contextChars` schema presence differences are only in `index.ts`/`snapshot.mjs`.
   - `treatExact >= ctrlExact` AND `treatFab <= ctrlFab` (`fabTotal = negReturnedCount + outOfUniverseCount` per §6 exact definition; `parseOk` false yields `trialExact=false`).
   - `treatSearchRecallBytes * 20 <= ctrlBytes * 13` (**≥35%** reduction in P2 `quizSearchRecallBytes`).
   - `pairByteWins >= 3` of 4 paired seeds.
   - Only `LIVE_SUPPORT` permits merging `feat/search-allof` to `main` (after review of merge hygiene). `LIVE_NO_SIGNAL` is **TERMINAL — do not merge**; `HYGIENE_FAIL` voids scores and is not merged. All three behavioral/hygiene outcomes execute once and stop.
4. **Pinned SHAs and launch binding:**
   - `CONTROL_COMMIT` = `22829eba3995f81f8c23d05df432eab5e56a6fb5` (contains `contextChars`, no `allOf`).
   - `TREATMENT_PRODUCT_COMMIT` = `4e7a3bc9a7e4d539421264ebe99dd253b0ab18ae` (contains `contextChars` + `allOf`).
   - `--treatment-commit` and `--prereg-commit` passed at launch MUST BOTH equal the commit SHA of THIS freeze commit (`git rev-parse HEAD` immediately after committing this §9 amendment). Harness asserts `args.preregCommit === HEAD` and repo root tracked files clean (`git status --porcelain --untracked-files=no` empty) before any worktree/server/model activity, asserts `CONTROL_COMMIT` and `TREATMENT_PRODUCT_COMMIT` are ancestors of `args.treatmentCommit`, and asserts `git diff --quiet TREATMENT_PRODUCT_COMMIT HEAD -- index.ts snapshot.mjs adapter.mjs package.json engine/` so shipped plugin code at freeze HEAD is byte-identical to `TREATMENT_PRODUCT_COMMIT`.
   - Both worktrees assert ancestry via `git merge-base --is-ancestor` before launch.
5. **Pair order and seed generation (fixed, not shuffled after data):** pairs 1..4 fixed order `["treatment-first", "control-first", "treatment-first", "control-first"]` (`T,C; C,T; T,C; C,T` as §5). Fixture seeds are `${runId}:allof-seed-${p+1}` where `runId` embeds current ISO timestamp plus random bytes — disjoint from Run 4's `:pair-seed-` namespace.
6. **Fixture construction detail (disclosed exactness):** generator uses deterministic shuffled index selection with exact counts — `A1` in exactly **35** of 40 shell logs, `B1` in exactly **5** of those 35 shell logs, `C1` decoy in exactly the **5 non-`A1` shell logs** (so `C1` has 5 real shell-log hits while `A1∩C1` intersection is exactly empty — non-vacuous negative control); `A2` in exactly **16** of 20 read logs and `B2` in exactly **4** of those 16. Tokens placed at randomized per-log line slots `aSlot ∈ [10,23]` and `bSlot = aSlot + 60..75` (always **≥60** lines apart, meeting ≥50 rule). Marker tokens appear once per assigned line. Oracle checks projected bodies, cross-line separation, production plain `searchSnapshot` + `contextChars:0` recall dual-check AND production `allOf` seq-set agreement — all must pass pre-quiz or quiz is skipped (`h3Ok=false`).
7. **Prompt neutrality and byte metric:** quiz prompt never contains `"allOf"`, `"contextChars"`, `"handles"`, or any expected `job_id` (self-test asserts `allOf`/`contextChars`/`handles` absence on all 40 offline seeds). `P2` `quizSearchRecallBytes` sums `contentText.length` once per VCC-touching `tool` part (`vcc_search`/`vcc_recall` direct or `tools.vcc_search(`/`tools.vcc_recall(` in `execute` code) — byte-identical formula to Run 4. Descriptive telemetry records `allOfMentions` and `contextCharsMentions` (direct arg fields + code property mentions, descriptive only).
8. **`RUN_ERROR` and pre-quiz abort handling (no silent behavioral retries):**
   - Any `RUN_ERROR` outcome halts automatic progression and preserves JSONL. A fresh re-freeze amendment for non-behavioral infrastructure code is permitted ONLY IF **zero quiz prompts were executed across the batch** (`quizSteps === 0` on every `trial` row and no session reached `runPrompt` for quiz) AND a dated §9.x disclosure documents the root cause and fix — exactly mirroring the zero-quiz evidence standard from the B1 runs. If even ONE quiz prompt ran, any `RUN_ERROR` halts for explicit owner decision with no automatic rerun. Any pre-quiz `fixtureComplete`/`ok` failure marks `h3Ok=false` (feeds `HYGIENE_FAIL`, scores void) — never skipped from pair selection.
   - All infrastructure/traps proven in Run 4 are used unmodified: per-server isolated `XDG_DATA_HOME` DB bootstrapped without `auth.json` import then seeded with `credential`/`account`/`control_account`/`account_state` rows from global DB (read-only source), per-worktree plugin path `plugins:[{package: worktreeDir, options: ARM_OPTIONS}]`, `quiz-no-fs` 8 deny actions (`read`, `shell`, `bash`, `edit`, `write`, `glob`, `grep`, `task`) verified via `/api/config` preflight (exactly 1 plugin match per server, exact worktree package path, exact options JSON), scratch dir deleted before quiz (`scratchDeletedBeforeQuiz` recorded, `h3Ok` false if not deleted), `node_modules` symlink unlinked before `git worktree remove --force`, `fs.rmSync` cleanup only on harness-created tmp paths, `RUN_ERROR` process exit code 1 (behavioral/hygiene verdicts exit 0 after writing JSONL so classification cannot be confused with process crash).

## 9.1 Pre-freeze offline verification performed (2027-01-01, zero model tokens)

- Harness `--self-test`: `selfTest: true`, 40/40 seeds pass oracle + production cross-check + separation + cardinalities + prompt-neutrality checks; parser vectors for exact `fabTotal` formula pass; classifier vectors pass including exact `6500/10000` (`*20 <= *13`) boundary pass vs `6501` fail, and `bytesGateOk=true` with `pairByteWins=1` (`pairsOk=false`) → `LIVE_NO_SIGNAL`.
- Dry-run default exits 0 printing plan criteria with zero side effects.
- Full repo gates `npm run typecheck`, `npm run test`, `npm run test:wiring`, `npm run lint`, `npm run lint:md` all pass (`gate exit=0`).

## 9.2 Disclosed pre-freeze harness review adjustments (applied BEFORE freeze commit, zero live calls made)

A static pre-live review of `scripts/probe-allof-search-live.mjs` against §6/§9 returned 1 Blocking and 1 Should-fix plus notes; all applied before the §9 freeze commit:

- Immediate batch halt on `infraError` (was reviewer Blocking #1): when any `trial` row has `infraError: true`, the trial row is appended to JSONL first, then loops break immediately so `classifyVerdict` emits `RUN_ERROR` (fewer than 8 rows / `infraError` present) and the `summary` row + teardown run normally — no further sessions launched for an already-`RUN_ERROR` batch, matching §9.8 verbatim.
- Launch binding equality (was reviewer Should-fix): harness explicitly asserts `args.treatmentCommit === args.preregCommit` in addition to `args.preregCommit === HEAD` and clean tracked files, matching §9.4 that both flags equal the freeze commit SHA.
- Worktree-creation failure cleanup: `makeWorktree` for both arms is wrapped so a failure creating the second worktree removes the first worktree, runs `git worktree prune`, and removes `tmpRoot` before rethrowing.
- Reviewer informational note on non-infra pre-quiz `spec.ok === false`: intentionally CONTINUES remaining pairs per §9.8 (`marks h3Ok=false ... never skipped from pair selection`), yielding `HYGIENE_FAIL` with full cross-pair diagnostics and never counted as behavioral pass. Early `try`/`finally` teardown paths and scoring/oracle/classifier formulas were verified clean by the reviewer.

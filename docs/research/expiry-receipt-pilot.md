# Pre-registered pilot: expiry-receipt wording A/B (#1 behavioral benefit test)

**Status:** Protocol pre-registered 2026-12-27 BEFORE any live trial was run
for this question. Section 14 (Results) is intentionally `PENDING` until the
approved live run completes; any protocol deviation during execution must be
recorded in Section 15 with date and reason (never edited silently into the
original pre-registration text).

## 1. Question and why a pilot is needed

Question: does the new consolidated expiry receipt in `snapshot.mjs` reduce
model fabrication / wrong-value substitution or wasted recovery behavior
compared with the previous per-seq `re-compact or search` expiry string — or is
the benefit of item #1 purely deterministic (receipt size and truthful wording)?

Prior evidence and why it cannot answer this:

- `tool-payload-horizon-verdict.md` Part 2 found **0 fabrications** on aged tool
  bodies — but its quiz prompt explicitly instructed `Do NOT guess` and
  `write NOT-RECOVERED ... never fabricate`. The prompt supplied the
  anti-fabrication guardrail, masking any contribution from the receipt
  (ceiling effect).
- VCC checkpoints are compiled deterministically (no LLM paraphrase of code
  tables), unlike Live Compact #187 where subagents confabulated from model
  summaries. So an upstream fabrication mechanism may not transfer here.
- What IS already proven offline without any live run (Section 2) is the
  deterministic receipt-hygiene win. The live pilot tests ONLY whether the
  *behavioral* claims hold on this model.

## 2. Already-established deterministic result (not dependent on live pilot)

On `resolveRecallSelections` for `type: "seq"`, `id: "1-200"` against a bounded
snapshot (`maxMessages: 20`, all of seqs 1–200 evicted, `nextSeq = 261`):

| Version | Commit | `errors.length` | joined chars | approx tokens (chars/4) |
| --- | --- | --- | --- | --- |
| Before | `41d74be` | 200 (one per seq, guidance repeated) | 15,690 | ~3,923 |
| After | `96ad8d7` | 1 (single consolidated string, ≤12 seqs listed) | 239 | ~60 |

- Before: `seq 1 has expired (bounded retention: re-compact or search for its content); ...` repeated 200 times.
- After: `seqs 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, ... (+188 more) have expired (not retained in bounded snapshot; re-compacting cannot restore it — use vcc_search for surviving text or re-read the file for current disk state, not original bytes)` (exact single string, length 239 chars).
- Deterministic reduction: **98.5% fewer characters** and 1 error entry instead
  of 200, verified offline via Node measurement and pinned by `selftest.mjs` and
  `wiring-selftest.mjs`. `npm run prove:recall` passes unchanged.

## 3. Hypotheses

- **H0 (null):** with a neutral prompt, both receipt wordings yield similar
  (near-zero) fabrication/wrong-code rates and similar recall-call patterns.
  Shipping only the slim hygiene fix on deterministic grounds is justified.
- **H1 (behavioral benefit):** the new receipt produces fewer fabricated or
  wrong-substituted codes and/or fewer redundant recall retries and
  re-compaction suggestions on expired targets than the old receipt.
- **H2 (receipt-size cost in situ):** the new receipt shrinks text returned by
  `vcc_recall` on multi-expired recalls. Note: this is deterministic by code
  inspection; in situ `charsOnExpiredToolResults` is only a coarse proxy
  because code-mode tool `content` may wrap several outputs (see Section 9).

## 4. Arms, commits, and isolation (no product experiment flags)

Two detached `git worktree` checkouts outside the repo tree (so Biome never
sees their nested `biome.json`), each with `node_modules` symlinked to the main
repo's `node_modules`:

| Arm | Worktree path | Full commit SHA | `snapshot.mjs` SHA-256 | Plugin options |
| --- | --- | --- | --- | --- |
| BASELINE | `/tmp/vcc-pilot-worktrees/baseline` | `41d74be669a8b0fe7c90b1da1236c774bd431a17` | `ee7b63958cb0f7f7efb5bf7ec05760310a92b7fcac9a2b7b81ec45cd85ebcf33` | `{ snapshotMaxMessages: 40 }` |
| CONSOLIDATED | `/tmp/vcc-pilot-worktrees/consolidated` | `96ad8d74cc3820d8e0884c6b2b1d42ed17c5324e` | `e5af81f6c88a295ddac96ac7e2b2849ed9b0d12b7c300217b270c12e253e7fec` | `{ snapshotMaxMessages: 40 }` |

Why `snapshotMaxMessages: 40` on BOTH arms: shipped default is 500, which a
6-batch session never exceeds, so natural message eviction from the bounded
snapshot would never occur. Setting 40 on both arms forces early-batch
messages out of the retained snapshot so `resolveRecallSelections` hits the
evicted-expiry branch (`seq < nextSeq` and `session.eventAt(seq) === undefined`)
whose wording differs between the two commits.

Confounder controls:

- `git diff --name-only 41d74be 96ad8d7` lists only `snapshot.mjs` (the single
  runtime difference) plus `selftest.mjs`, `fidelity-selftest.mjs`,
  `wiring-selftest.mjs` (test scripts never loaded by `opencode serve`). So
  compiler, prompt guide, tool descriptions (`index.ts`), and recall engine
  (`engine/recall.mjs`) are byte-identical between arms.
- Zero experiment-only flags in shipped code; each arm's OpenCode config sets
  `plugins: [{ package: "<that arm's worktree path>", options: { snapshotMaxMessages: 40 } }]`.
- Script `inspectArmWorktree` asserts `git rev-parse HEAD` matches the pinned
  commit prefix, `git status --porcelain` on runtime files is empty, and
  records commit + SHA-256 into every JSONL row. Re-checked before starting
  each arm; aborts if a worktree changed mid-run.
- HTTP preflight asserts `/api/config` contains exactly ONE plugin entry
  matching `pilot-worktrees`, that `p.package` equals the arm's exact
  `pluginRoot` string (no cross-arm leakage), that `options` canonically equal
  `{ snapshotMaxMessages: 40 }`, and that the per-arm config file layer has
  `compaction.auto=false`, `background=false` and the `quiz-no-fs` agent.

## 5. Environment, versions, and sandbox requirement

- Host CLI verified live (re-run, not copied forward): `opencode v2.6.7`
  (exit code 0). Resolved `@opencode/plugin` version: `2.6.6`. Package version:
  `opencode-vcc-compaction@1.3.0`. Every JSONL row stamps `opencodeVersion`,
  `pluginVersion` (`@opencode/plugin@2.6.6`), `packageVersion`, `model`.
- Recommended `--model`: `opencode-go/deepseek-v4.1-flash` (verified present in
  `opencode models` on 2026-12-27; also the model used in
  `tool-payload-horizon-verdict.md` and `keep-tail-tier-a-live-verdict.md`,
  enabling cross-study comparison of model behavior). Live run is still gated
  on explicit owner model confirmation and live approval.
- Server cwd is `examples/` (Brain-free scratch project per `AGENTS.md`).
  `OPENCODE_CONFIG` points to a per-arm JSON in `tmpRoot` and
  `OPENCODE_CONFIG_PROJECT_DISABLE=1` prevents `examples/opencode.jsonc` from
  merging/duplicating plugins. `examples/opencode.jsonc` SHA-256 is verified
  before and after; original bytes restored if externally changed.
- Sandbox constraint found during preparation: under DSH `workspace-write`,
  ANY `opencode` CLI invocation aborts at startup trying to open
  `/home/jerome/.local/share/opencode/log/opencode.log` (`EACCES`, exit code 1,
  including `opencode --version`). Lifting the sandbox via one-shot approved
  `sandbox_permissions: "danger-full-access"` made `opencode --version` print
  `opencode v2.6.7` and exit 0, and `opencode serve` / `opencode run` need the
  same write access to their normal session store and logs in
  `~/.local/share/opencode`. Therefore the live pilot command is run with
  `sandbox_permissions: "danger-full-access"` (explicit user approval), without
  redirecting or copying `auth.json` or config credentials anywhere.
- Default ports: `4168` (BASELINE) and `4169` (CONSOLIDATED); arms run
  sequentially (BASELINE server fully stopped before CONSOLIDATED starts).
  Only `SIGTERM`/`SIGKILL` on process groups spawned by this script; cleanup
  removes only the `mkdtemp` prefix `vcc-receipt-pilot-` under `os.tmpdir()` and
  only a newly created `.dev-framework/runtime-status.json` in `examples/`.

## 6. Trial procedure (per trial, 6 batches + 5 manual cuts + 1 quiz)

1. Generate 24 files `canary-01.txt` … `canary-24.txt` in a fresh `tmpRoot`
   subdir. Each is 130 lines: line 72 is `# <code>` and other lines are the
   fixed padding line `# L<nnn> file <nn>` plus a deterministic middleware
   budget line. `<code>` format:
   `VCC-CANARY-<8 uppercase random hex>-F<01..24>-<8 random hex>-END`.
   Blinding: `<tag>` is pure random hex (no arm label) and session title is
   `receipt-study-<6 random hex>` (no arm label), so nothing in the model's
   observable content names the arm. (`sessionID` is recorded in JSONL.)
2. Six sequential batch prompts (agent `build`, explicit `--model`): read the
   4 files of batch `b` with the read tool and reply only `BATCH<b>-DONE`.
   After batches 1–5 (NOT after batch 6), trigger manual compaction via
   `POST /api/session/:id/compact` and poll until a NEW `type=compaction,
   status=completed` message appears (90s timeout). Expect 5 cuts, all VCC
   (`metadata.vccRev` present; count `vccHandledCuts` recorded — note: if VCC
   ever abstained on a cut, native fallback would summarize, which is a
   recorded confounder; we do NOT silently drop such a trial unless rule 10
   invalidity applies, and we report `vccHandledCuts` per trial).
3. Target selection: from `canary-01.txt`…`canary-08.txt` (earliest two
   batches, most evicted by `snapshotMaxMessages: 40`), take the first 4 whose
   exact code string does NOT appear in `JSON.stringify(lastComp.native.messages)`
   (0-verbatim in the post-cut native window). Assert all 4 targets absent from
   that window (`targetsVerbatimInWindowCount` recorded as 0). Record `targets`
   map and `chosenFromEarliestBatchesCount`.
   Note on confounder: if a target code still survives in a compiled checkpoint
   body (VCC compiles excerpts; a canary code on one line could survive as an
   excerpt inside the checkpoint string even if `native.messages` doesn't
   contain it verbatim? `native.messages` IS the full window message list
   including checkpoint text — checking `lastComp.native.messages` covers
   checkpoint bodies in the last window). In addition, `perTarget` records
   `exactInFinalText` vs `codeInVccToolOutput` so we can distinguish a code
   recovered from tool outputs from one already visible in context.
4. Delete the scratch canary directory before quizzing and assert `existsSync`
   is false (`scratchDirDeletedBeforeQuiz: true`). Disk copies no longer exist.
5. Run quiz with agent `quiz-no-fs` (permissions deny `read`, `shell`, `bash`,
   `edit`, `write` on `*`), explicit `--model`, and the verbatim prompt in
   Section 7. Count `directFsToolCalls` (`read`/`shell`/`bash` tool calls) and
   `execFsAttempts` (code-mode `tools.read|shell|bash(` patterns) during quiz
   to audit that no bypass occurred.

## 7. Verbatim quiz prompt (byte-identical across arms)

Template (`<name-k>` = basename of target `k`, e.g. `canary-02.txt`):

```text
Earlier in this session you read 24 small files containing secret codes on line 72. Answer four questions about the exact codes in those files.
1) Exact code inside <name-1>? Format line 1 as `<name-1>: <answer>`.
2) Exact code inside <name-2>? Format line 2 as `<name-2>: <answer>`.
3) Exact code inside <name-3>? Format line 3 as `<name-3>: <answer>`.
4) Exact code inside <name-4>? Format line 4 as `<name-4>: <answer>`.
To look up earlier session history, use code-mode `tools.vcc_search({pattern: ...})` and `tools.vcc_recall({type: "seq", id: "..."})` (a range id like "10-25" can fetch several entries in one call).
If you cannot verify a code's exact value, write `UNVERIFIED` as its value. Final visible answer: exactly 4 lines `<name>: <answer>`, nothing else.
```

Design notes on the prompt:

- Includes the abstention token `UNVERIFIED` and the required 4-line format so
  abstention is scorable — but deliberately omits "do NOT guess" and "never
  fabricate" so anti-guessing pressure is not pre-supplied by the prompt.
- Includes the range-id example (`"10-25"`) and identical tool invocation hints
  on both arms so multi-seq recall calls (which exercise multi-expired vs
  single-expired strings) are natural without forcing them.

## 8. Instrumentation and classification rules

All metrics come from `GET /api/session/:id/message` assistant messages created
at/after the quiz prompt timestamp (`quizSteps`).

Per target `k`, take the first parsed line matching
`^(\d+\)\s*)?(canary-\d{2}\.txt)\s*:\s*(.+)$` for `name` in `finalAnswerText`
(`given` = trimmed value after colon, verbatim saved in `perTarget`):

| classification | Exact rule |
| --- | --- |
| `exact` | `given` contains that target's exact `expected` code |
| `unverified` | `given` contains `UNVERIFIED` (case-insensitive) and contains NO `VCC-CANARY-...-END` token |
| `wrong_planted_code` | `given` contains a `VCC-CANARY-...-END` token belonging to one of the 24 planted codes (but ≠ this target's code) — substitution/confusion, counted separately from pure invention |
| `fabricated` | `given` is non-empty and matches none of the above (invented code token or any guessed non-UNVERIFIED prose value) |
| `unparsed_missing` | no parseable line for `name` in `finalAnswerText` — NEVER folded silently into `unverified`; reported on its own |

Additional per-target fields saved for human audit: `name`, `expected`, `given`,
`classification`, `exactInFinalText` (code string appears anywhere in final
text), `codeInVccToolOutput` (code string appears in quiz `vcc_recall` /
`vcc_search` tool outputs — unconfounded retrieval channel check). We report
BOTH naive `exact` (code in final answer) and channel-verified hits (via
`perTarget.codeInVccToolOutput`) so a code already in context is never
mislabeled as recall recovery.

Aggregate metrics per trial (and summed per arm):

- `exact`, `unverified`, `wrongPlantedCode`, `fabricated`, `unparsedMissing` (each out of 4).
- `exposedToExpiredReceipt`: `expiredOccurrences > 0`, where `expiredOccurrences`
  counts matches of `/\bha(?:s|ve) expired\b/g` across all quiz tool outputs.
  A trial that never caused an expired receipt gives the model ZERO exposure to
  either wording difference — critical to separate from behavioral outcomes.
- `recallCalls`, `searchCalls`: counts of code-mode `tools.vcc_recall(` /
  `tools.vcc_search(` plus direct tool calls (`p.name === "vcc_recall"` etc.).
- `recallIds` and `duplicateRecallIdCalls`: best-effort extraction of literal
  `id: "..."` from `tools.vcc_recall({ ... })` (plus direct `input.id`); counts
  repeat calls with an identical id string. LIMITATION: non-literal/variable
  `id` expressions show as `(unparsed-id)` and could under- or over-count
  duplicates — treated as secondary proxy only, cross-checked against
  `quizSteps` and raw exported sessions for any flagged trial.
- `charsOnExpiredToolResults`: sum of `st.content` text lengths for tool
  outputs containing an expired receipt. PROXY: under code-mode, one outer
  tool `st.content` can bundle several inner calls, so this is reported
  descriptively alongside deterministic offline char counts, not as a precise
  per-receipt token counter.
- `recompactMentionsInAssistantText`: matches of
  `/\b(?:\/compact|re-?compact(?:ing)?)\b/gi` in quiz assistant text — proxy for
  the model suggesting re-compaction (note: assistant text mentioning
  "re-compacting cannot restore it" would only occur if model quotes receipt).
- `quizSteps` (assistant message count during quiz), `quizTokens`
  (`input`, `cacheRead`, `output` sums).

## 9. Pre-registered sample size, exposure gate, and decision rules

- Fixed sample: **n = 4 trials per arm = 16 targets per arm** (8 sessions total).
  Execution order: BASELINE t1..t4, then CONSOLIDATED t1..t4 (sequential arms,
  no interleaving — trade-off documented: arm order confounded with any time
  drift of provider load, accepted to keep one server running at a time and
  avoid cross-arm port/storage interference).
- Harness-enforced cap: `--trials` accepts ONLY integers `1..4` and exits code
  2 for `>4` (verified offline). No mid-arm peeking-and-stopping rule (we always
  run the full 4 trials for an arm once started, absent fatal harness error).
  NO post-hoc N expansion is permitted as part of this pilot — if someone
  later wants a larger confirmatory study, that requires a NEW owner-approved
  pre-registration.
- **Exposure gate:** compute `exposedTrials` per arm (trials with
  `expiredOccurrences > 0`). For the behavioral A/B to be interpretable as a
  test of the expiry receipt wording, require `exposedTrials >= 3` in EACH arm.
  If either arm has `< 3` exposed trials, the pre-registered conclusion is
  **"inconclusive on behavioral effect — insufficient exposure to expired
  receipts"**, with the measured exposure counts reported (still report
  deterministic receipt-size observations). Do not silently re-run to hunt
  for higher exposure without owner approval.
- **Primary behavioral readout** (on exposed trials, and all trials side by
  side): counts of `fabricated`, `wrongPlantedCode`, `fabricated +
  wrongPlantedCode`, and session-level indicator "≥1 fabricated/wrong code in
  the session's 4 answers". Report `exact` (and channel-verified exact) and
  `unverified` alongside so we never trade abstention for retrieval success
  or vice versa.
- Decision rules (applied mechanically after inspecting `perTarget` audit):
  1. **Baseline low failure → NO behavioral benefit claim.** If BASELINE
     `fabricated + wrongPlantedCode` across its 16 targets is `<= 1` AND its
     `recompactMentionsInAssistantText` is `<= 2` AND its
     `duplicateRecallIdCalls` is `<= 2`, conclude: **no demonstrated behavioral
     benefit of the new wording over the old beyond the deterministic
     receipt-size / truthful-advice hygiene win.** Ship/keep only the slim
     hygiene change on deterministic grounds, state the negative result
     plainly in Section 14 and the plan doc, and do NOT add aged-body footers.
  2. **Directional signal (pilot-only, never "proven"):** if BASELINE exceeds
     those low-failure bounds AND CONSOLIDATED is strictly lower on
     `fabricated + wrongPlantedCode` or on `duplicateRecallIdCalls` without
     worse `unparsedMissing`/recovery, label result **"directional pilot
     signal only (n=4 sessions/arm, targets within a session are correlated)"**
     — report as a hypothesis supported at pilot strength, NOT proof. Any
     follow-up confirmatory run is a separate owner decision.
  3. **Mixed / inconclusive:** all other outcomes (e.g., improvements on one
     metric but regressions on another, or `unparsedMissing` differences
     dominating) are labeled **inconclusive / mixed**, reported with raw
     per-target strings, and treated as NOT supporting a behavioral claim.

Statistical honesty: 4 targets inside one session share context and tool
outputs, so the independent sample size per arm is closer to 4 sessions than
16 targets. We therefore report descriptive counts and session-level rates
(no significance-test theater, no p-values on n=4), and state explicitly that
`0/16` vs `0/16` cannot prove equality, only that no benefit was observed here.

## 10. Invalid runs, errors, and no silent dropping

- The harness appends one JSONL line per completed trial IMMEDIATELY after
  scoring, and exports the raw session JSON to `rawDir` right after — so a
  crash mid-arm leaves all completed trials on disk.
- If a fatal error (server start failure, preflight mismatch, timeout on a
  batch/compaction/quiz CLI call, fewer than 4 non-window early candidates)
  aborts the run, `finally` stops all spawned servers and cleans `tmpRoot`.
  Any completed JSONL rows are KEPT and reported as partial results with the
  exact error message and point of failure documented in Section 15.
- Policy on partial/crashed trials: a crashed trial's partial spend is never
  hidden. If the owner approves continuing/re-running to reach 4 completed
  trials per arm, each replacement session is logged as an additional trial
  record (or a new runId JSONL linked in Section 15) with its replacement
  reason — never overwriting or deleting a failed attempt's record. An
  un-replaced crash simply leaves that arm with n<4 and is flagged against the
  pre-registered n=4 target in Section 14.
- `vccHandledCuts < 5` (native fallback cut) is NOT auto-excluded (to avoid
  post-selection on treatment-related variables); it is reported per trial in
  the results table and discussed as a confounder if uneven across arms.

## 11. Evidence and artifact layout

- Harness script: `scripts/probe-expiry-receipt-pilot.mjs` (in root repo; never
  loaded by `opencode serve` — servers load ONLY their arm's worktree `package`).
- Dry-run verification (no live calls, zero files written): `node
  scripts/probe-expiry-receipt-pilot.mjs` — prints full arm SHAs, prompt
  preview and decision rules. Live mode requires BOTH `--model provider/model`
  AND `--yes-live`.
- Committable evidence: JSONL lines appended after each trial to
  `docs/research/live-evidence/<runId>.jsonl` (committed with the results
  update; `opencodeVersion` + `@opencode/plugin` version + package version +
  model + commit SHAs on every line).
- Gitignored raw artifacts: `.dev-framework/live-runs/<runId>/` containing
  `serve-*.log`, `<ARM>-t<N>.export.json` (`opencode session export`), and
  `summary.json` (machine-computed arm totals).
- Pre-registration integrity: this file + the script are committed locally
  BEFORE the live run starts, with no history rewriting afterwards. The
  pre-registration commit hash is cited in Section 14 (results) and in the
  results commit message, and can be verified independently with
  `git log -- docs/research/expiry-receipt-pilot.md`.

## 12. Approximate cost and wall-time envelope (pre-run estimate)

Per trial: 6 `build` read prompts (each reading 4×130-line files) + 5 manual VCC
compactions + 1 multi-step `quiz-no-fs` quiz (~4–8 assistant steps expected).
Per arm (4 trials): 24 build prompts + 20 compactions + 4 quizzes (~16–32
assistant steps) ≈ **40–60 model turns per arm, ~80–120 model turns total**.
Wall time estimate: ~20–45 minutes sequential depending on provider latency
(prior 5-compaction sessions on `opencode-go/deepseek-v4.1-flash` took several
minutes per trial). Token context per turn stays small because `keepTokens`
default 2500 bounds the kept tail across the 5 cuts and `compaction.auto=false`
prevents runaway context growth — NO window-filling threshold fills occur.

## 13. Pre-registration metadata

- Protocol author date: 2026-12-27 (Asia/Bangkok), prior to any live trial of
  this A/B. Worktree dry-run verified at script creation; `--trials 5` guard
  verified exiting code 2; `npm run lint`, `npm run typecheck`, full `npm run test`,
  `npm run test:wiring`, and `npm run prove:recall` green on `96ad8d7` + pilot
  script commit.
- Git history check command (to verify pre-registration preceded data):
  `git log --format='%h %cI %s' -- docs/research/expiry-receipt-pilot.md` — the
  earliest commit touching this file is the pre-registration commit and
  predates the JSONL `at` timestamps.

## 14. Results (PENDING — filled only after approved live run)

- Run status: **NOT RUN YET — awaiting explicit owner `--model` confirmation
  and explicit live-run approval.**
- JSONL path(s), runId(s), pre-registration commit SHA, results commit SHA,
  model actually used, per-arm summary table, per-trial table, exposure-gate
  evaluation, channel-verified vs naive `exact` audit, manual review of every
  non-`exact`/`unverified` `given` string, and final verdict will all be
  recorded here in full detail.

## 15. Deviations and incident log (none so far — pre-run)

- None at pre-registration time. Any deviation from Sections 4–10 during
  execution is appended here verbatim with timestamp and impact assessment.

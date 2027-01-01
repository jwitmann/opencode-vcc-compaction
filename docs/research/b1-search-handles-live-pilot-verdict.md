# Verdict: B1 `vcc_search` filters + `handles` live A/B pilot — `LIVE_NO_SIGNAL` (terminal)

> **Archive provenance (2027-01-01):** committed onto `main` after the negative result (`docs:` archive commit); unmerged prototype code (`snapshot.mjs` handles/filters, `index.ts` schema, and `scripts/probe-b1-search-handles-live.mjs`) is preserved at tag `archive/b1-context-env-query` (`06e3ba5`).

**Status (2027-01-01): FROZEN TERMINAL VERDICT `LIVE_NO_SIGNAL` — DO NOT MERGE `feat/context-env-query` to `main`.**
All frozen gates were pre-registered in `docs/research/b1-search-handles-live-pilot-plan.md` before live execution; outcome rules and the one-batch stop rule were honored without re-rolling on a behavioral result. Product defaults and `main` (`42b2501ca1a0fb224cbb103c4d552922b2dea71e`) are untouched.

## 1. Bottom line

On host **`opencode v2.7.0`**, model **`opencode-go/deepseek-v4.1-flash`**, with the frozen cross-line conjunction workload (16 `shell`-produced logs + 16 `read`-produced logs per session, raised snapshot bounds `500/500`, compaction disabled), **stock `vcc_search` + Code Mode already solved 4/4 trials exactly with zero fabrication** — and the B1 bundle (`minSeq`/`maxSeq`, `role`, `toolName` filters + `mode:"handles"`) also solved **4/4** exactly, but failed both pre-registered byte-efficiency gates:

- Quiz retrieval bytes into context (`quizSearchRecallBytes`): control **224,830 B** vs treatment **185,550 B** → **17.47% reduction** (required **≥35%**) → `bytesGateOk: false`.
- Seed-paired byte wins: treatment lower than paired control on **2 of 4** pairs (required **≥3 of 4**) → `pairsOk: false`.
- Exactness and fabrication gates **passed**: `ctrlExact = 4`, `treatExact = 4`, `ctrlFab = 0`, `treatFab = 0`.
- All hygiene flags (`h1Ok`–`h4Ok`) passed on **all 8** trials, and all 8 fixture setups ingested cleanly on first pass (`setupCorrections: 0` on all 8 rows).

Per frozen §7.4 (`LIVE_NO_SIGNAL` rule), the branch is **not merged**.

## 2. Full run lineage (all evidence committed on branch)

Runs 1–3 generated **zero quiz turns** (no behavioral quiz answers were ever collected from them), are disclosed here in full, and their JSONL files are committed in `docs/research/live-evidence/`:

| Run | `runId` / JSONL filename | Outcome | Root cause and handling (no behavioral cherry-picking) |
|---|---|---|---|
| 1 | `2027-01-01T07-57-24-405Z-7e81.jsonl` | `RUN_ERROR` (aborted, 0 quiz turns) | Shared 7.2 GB global `opencode.db` began intermittent `SQLITE_CANTOPEN` (`unable to open database file`) on `session_message` writes from `07:58:00Z`, hanging setup batch 2 to the 600s timeout (`infraError: true` row). Verified unrelated to concurrent Brain `direction-c` sweep (`readOnly: true`, started later) and to disk/RAM. Preserved JSONL + `operator-abort`; fixed via §7.5 per-server isolated `XDG_DATA_HOME` (owner had pre-approved live run; rerun allowed only on `RUN_ERROR` by §7.4). |
| 2 | `2027-01-01T08-13-05-568Z-f448.jsonl` | `RUN_ERROR` (aborted, 0 quiz turns) | Fresh isolated DBs imported stale on-disk `auth.json` `opencode-go` API key → provider rejected `This API key has expired` in 14s on first setup prompts (3 `infraError` trial rows). Stopped early, cleaned up, appended `operator-abort`. Fixed via §7.6 seeding active `credential` table rows from global DB (offline 5/5 hash match + live `PONG` auth proof pre-verified). |
| 3 | `2027-01-01T08-16-09-755Z-a73f.jsonl` | Pre-quiz abort (aborted by lead, 0 quiz turns; 4 `trial` rows all `quizSteps: 0`) | OpenCode v2.7.0 names command-runner tool parts `shell`, not `bash`; `collectLogRows` saw 32 logs (`bashFound: 0`, `readFound: 16`), so pre-quiz fixture gate refused to run quizzes (after 2 no-op setup corrections per session). Stopped to avoid further setup-only token spend; appended `operator-abort`; committed at `99d201f`. **Owner explicitly chose `Fix shell name + run ONE batch`** with zero quiz data existing. Fixed via §7.7 and re-froze at `59d8b46`. |
| 4 | `2027-01-01T09-11-33-082Z-fc35.jsonl` | **`LIVE_NO_SIGNAL` (terminal)** | Single clean 4-pair execution of the frozen protocol (8 sessions, 8 quizzes completed). Terminal per §7.4. |

## 3. Provenance and frozen configuration (Run 4)

- Host: `opencodeVersion = "opencode v2.7.0"` (recorded on every row).
- Model: `opencode-go/deepseek-v4.1-flash` (all rows).
- Control worktree: `HEAD = armCommit = pluginGitCommit = 42b2501ca1a0fb224cbb103c4d552922b2dea71e` on all 4 control rows.
- Treatment worktree: `HEAD = armCommit = pluginGitCommit = 59d8b4634a5683feebe7902d37b32f144fa5cabe` on all 4 treatment rows; harness asserted clean tracked tree and `git diff --quiet dbe96f853aa5849205a06d735ae00d2a205cc898 HEAD -- index.ts snapshot.mjs adapter.mjs package.json engine/` before and after every trial (shipped plugin code byte-identical to frozen product commit).
- Both arms plugin options: `{"snapshotFullPayloadMessages": 500, "snapshotMaxMessages": 500}`; `compaction.auto: false`, `compaction.background: false`; `OPENCODE_CONFIG_PROJECT_DISABLE: "1"`. Each session ran against its own isolated per-server `XDG_DATA_HOME` DB with seeded active credentials, removed in cleanup.
- Balanced pair order fixed before model calls: `pair1 treatment>control`, `pair2 control>treatment`, `pair3 treatment>control`, `pair4 control>treatment`.

## 4. Run 4 per-pair results

All 8 trials had `setupCorrections: 0`, `parseOk: true`, `trialExact: true` (Q1 exact, Q2 exact, Q_neg `[]`), `fabTotal: 0`, and `h1Ok && h2Ok && h3Ok && h4Ok === true`. `codemodeUsed: true` on all 8 trials.

| Pair | Order | Control quiz bytes | Treatment quiz bytes | Byte reduction (treat vs ctrl) | Ctrl VCC calls (s/r) | Treat VCC calls (s/r) | Treat handle-mode mentions / filter mentions* | Treat wall | Ctrl wall |
|---|---|---:|---:|---:|---|---|---:|---|---|
| 1 | treat → ctrl | 55,211 B | 14,875 B | **+73.06% fewer** (win) | 5 (5/0) | 4 (2/2) | 2 / 2 | 154s | 131s |
| 2 | ctrl → treat | 41,118 B | 80,430 B | **−95.61%** (95.61% MORE; loss) | 4 (3/1) | 6 (5/1) | 5 / 6 | 119s | 160s |
| 3 | treat → ctrl | 58,802 B | 68,776 B | **−16.96%** (16.96% MORE; loss) | 5 (5/0) | 8 (6/2) | 6 / 18 | 133s | 115s |
| 4 | ctrl → treat | 69,699 B | 21,469 B | **+69.20% fewer** (win) | 4 (2/2) | 6 (4/2) | 4 / 8 | 96s | 166s |
| **Total / mean** | — | **224,830 B** (mean 56,207.5 B) | **185,550 B** (mean 46,387.5 B) | **17.47% reduction** | **18** calls | **24** calls | — | — | — |

\* `handleModeArgMentions` / `filterArgMentions` are descriptive telemetry per frozen §7.3 (direct args plus regex matches on `execute` code strings), not exact counts of distinct calls — they show `mode:"handles"` and filters **were** invoked on all 4 treatment trials (`handles` mentions 2, 5, 6, 4 > 0). Treatment `vcc_search` schema also has more pinned parameters, and from exact `searchCalls`/`recallCalls` sums treatment made more total VCC tool calls (control: 15 `vcc_search` + 3 `vcc_recall` = 18 total; treatment: 17 `vcc_search` + 7 `vcc_recall` = 24 total — including 7 recalls vs control's 3).

## 5. Frozen gate evaluation (verbatim `classifyVerdict` summary)

```json
{"verdict":"LIVE_NO_SIGNAL","exactOk":true,"fabOk":true,"bytesGateOk":false,"pairsOk":false,"ctrlExact":4,"treatExact":4,"ctrlFab":0,"treatFab":0,"ctrlSearchRecallBytes":224830,"treatSearchRecallBytes":185550,"pairByteWins":2,"ctrlToolCalls":18,"treatToolCalls":24,"byteReductionRatio":0.1747}
```

| Gate | Threshold | Observed | Pass? |
|---|---|---|---|
| H1 provenance / worktree integrity | True on all 8 rows | True on all 8 (`headOk`, `dirtyOk`, product diff clean pre/post) | PASS |
| H2 quiz FS hygiene | Zero FS tool calls/attempts; `quiz-no-fs` 8 deny rules active | `directFsCalls` and `codeFsToolAttempts` empty on all 8 | PASS |
| H3 snapshot & oracle validity | Zero snapshot error markers; `dualCheckPassed`; scratch deleted pre-quiz | All true on all 8 | PASS |
| H4 prompt non-leakage | Zero expected `job_id` strings in quiz prompt | True on all 8 | PASS |
| H5 one-run stop rule on behavioral result | No re-rolls after terminal result | Honored (stopped only on `RUN_ERROR` or zero-quiz pre-quiz defect before any quiz data existed, all disclosed) | PASS |
| Exact non-inferiority | `treatExact >= ctrlExact` | 4 ≥ 4 | PASS |
| Fabrication non-increase | `treatFab <= ctrlFab` | 0 ≤ 0 | PASS |
| Byte reduction | `treatBytes * 20 <= ctrlBytes * 13` (≥35%) | 185,550 / 224,830 = 82.53% remaining (17.47% saved) | **FAIL** |
| Paired byte wins | ≥3 of 4 pairs strictly lower | 2 of 4 pairs | **FAIL** |

Teardown audit (verified independently after script exit): harness summary row reports `worktreesRemoved: true`; `git worktree list` shows only `/home/jerome/opencode-vcc-port`; no `/tmp/vcc-b1-wt-*` or `/tmp/vcc-b1-live-*` directories remain; no processes remain on ports 4201/4202; root `node_modules` intact. Isolated per-session XDG databases were deleted with their temp directories; the user's global `opencode.db` received **zero** Run 3–4 trial sessions.

## 6. Interpretation (and non-claims)

- **What happened behaviorally:** with host `full_codemode` default-on, models in both arms drove `vcc_search` through `execute` scripts that loop/page/filter strings inside JS and print compact digests into context. On 2 of 4 pairs control pulled only ~41–70 KB of context bytes (in pair 1 control made 5 searches and **0 recalls** and still got both sets exact); treatment's handle previews plus structured filters were invoked but frequently led to more search/recall round trips (24 total VCC calls vs 18) and higher context bytes on pairs 2–3.
- **Consistent with earlier repo findings:** this mirrors `afterseq` Study 1 (`BEHAVIOR_PARTIAL`) and the density pilots' ceiling/null lessons — once stock search + Code Mode / pattern narrowing reaches ceiling accuracy cheaply, extra retrieval surface struggles to beat a high byte-savings bar. It also mirrors the offline `bench-search-handles` result where `handles` won on specific dense-filtered slices but lost on short/sparse matches: whether the bundle wins live depends on whether the model's script chooses a small byte-efficient script path, which varies pair to pair.
- **Scope limits of the negative result:** this does **not** prove `mode:"handles"` can never save bytes in non-Code-Mode (raw tool-call) use or on other query shapes; it proves only that under the frozen protocol on v2.7.0 + `deepseek-v4.1-flash` with `full_codemode` available to both arms, the B1 bundle failed its pre-registered ≥35% byte reduction and ≥3/4 paired-win gates and therefore **must not be merged**.
- **Side observation for product docs (no code change made):** on host v2.7.0, command-runner tool parts carry `name: "shell"` (handles `tools=` tags also show `shell`). Our branch's `toolName` description lists `"bash"` as first example — worth noting if any future B1-style filter work is ever revisited.

## 7. Disposition

- `main` remains at `42b2501` (no code or docs merged from this branch).
- `feat/context-env-query` is kept **unmerged** locally as the immutable record of prototype, harness, frozen protocol, four run JSONLs, and this verdict; branch deletion (or adding a dated summary note under `docs/research/` on `main`) awaits explicit owner confirmation.

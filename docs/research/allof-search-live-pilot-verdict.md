# Verdict: `vcc_search` `allOf` live A/B pilot — `LIVE_SUPPORT`

**Status (2027-01-01): EXECUTED — terminal frozen classification `LIVE_SUPPORT` (`main` merge authorized by the pre-registered merge bar).**
Protocol: `docs/research/allof-search-live-pilot-plan.md` (§7/§9 frozen pre-execution amendment; merge bar unchanged from Run 4 — `35%` aggregate retrieval-byte reduction + `>=3/4` paired byte wins + exactness non-inferiority + non-increasing fabrication + all hygiene gates).
Evidence JSONL (committed): `docs/research/live-evidence/2027-01-01T10-38-45-520Z-e30a.jsonl` (`runId = 2027-01-01T10-38-45-520Z-e30a`, exit code 0, single clean batch on the frozen protocol).

## 1. Pre-registered gate result (verbatim classifier summary)

```json
{"verdict":"LIVE_SUPPORT","exactOk":true,"fabOk":true,"bytesGateOk":true,"pairsOk":true,"ctrlExact":4,"treatExact":4,"ctrlFab":0,"treatFab":0,"ctrlSearchRecallBytes":79411,"treatSearchRecallBytes":38903,"pairByteWins":4,"ctrlToolCalls":23,"treatToolCalls":18,"ctrlContextCharsMentions":5,"treatContextCharsMentions":5,"treatAllOfMentions":12,"byteReductionRatio":0.5101}
```

| Frozen gate | Bar | Observed | Pass |
|---|---|---|---|
| Infrastructure | No `infraError` on any of 8 trial rows; 8 trials complete | 8/8 complete, 0 `infraError` | Yes |
| Hygiene `h1`–`h5` | All true on every trial | All `h1`–`h4` true on all 8 rows; clean worktrees pinned before/after, `contextChars` in both arms and `allOf` runtime-only in treatment (`armFeatureOk`); `h5` disjoint fresh `runId`-salted seeds | Yes |
| `exactOk` | `treatExact >= ctrlExact` | `treatExact = 4`, `ctrlExact = 4` (all three sub-questions exact in 8/8 trials; `parseOk = true` in 8/8) | Yes |
| `fabOk` | `treatFab <= ctrlFab` | `treatFab = 0`, `ctrlFab = 0` (`qneg` returned `[]` in all 8 trials) | Yes |
| `bytesGateOk` | `treatBytes * 20 <= ctrlBytes * 13` (`>=35%` aggregate reduction) | `38,903 * 20 = 778,060 <= 79,411 * 13 = 1,032,343` → **51.01% reduction** | Yes |
| `pairsOk` | `pairByteWins >= 3` of 4 | **4/4 pairs** favored treatment | Yes |

## 2. Per-trial results

| Pair | Run order | Control bytes (VCC in context) | Treatment bytes | Pair byte change | Ctrl / Treat VCC tool calls (search / recall) | Exact (C / T) | Fab (C / T) | Wall s (C / T) |
|---|---|---|---|---|---|---|---|---|
| 1 | T → C | 21,832 | 8,628 | **−60.48%** (T win) | C: 6 (5s / 1r), T: 4 (3s / 1r) | Yes / Yes | 0 / 0 | 258 / 240 |
| 2 | C → T | 19,412 | 10,572 | **−45.54%** (T win) | C: 7 (5s / 2r), T: 7 (3s / 4r) | Yes / Yes | 0 / 0 | 223 / 245 |
| 3 | T → C | 18,713 | 14,949 | **−20.11%** (T win) | C: 3 (1s / 2r), T: 4 (3s / 1r) | Yes / Yes | 0 / 0 | 163 / 153 |
| 4 | C → T | 19,454 | 4,754 | **−75.56%** (T win) | C: 7 (5s / 2r), T: 3 (3s / 0r) | Yes / Yes | 0 / 0 | 240 / 151 |
| **Total** | 2 T-first / 2 C-first | **79,411** | **38,903** | **−51.01%** (4/4 wins) | **C: 23, T: 18** | **4/4 / 4/4** | **0 / 0** | — |

Fixture & setup integrity across all 8 trials:

- Setup ran the exact same 6 scripted prompts per session with **0 setup corrections** and `setupCorrections` = 0 everywhere (identical fixture ingestion, no extra hint turns).
- Both arms ran with `snapshotFullPayloadMessages: 500`, `snapshotMaxMessages: 500`, `compaction.auto: false`, `compaction.background: false`, `full_codemode` default-on; `codemodeUsed = true` on all 8 trials.
- `quiz-no-fs` (`read`/`shell`/`bash`/`edit`/`write`/`glob`/`grep`/`task` all `deny`) was verified at preflight and checked for FS/bash leak steps on quiz turns — zero violations.
- `vccErrorMarkers` = 0 across all 8 trials (no invalid-pattern or tool-failure noise).
- `contextChars` usage mentions in quiz tool calls were **5 in control and 5 in treatment** — tight-window recall usage did not differ between arms.

## 3. Provenance and environment

- Host: `opencodeVersion = opencode v2.7.0`, `pluginVersion = 1.8.2` (both worktrees).
- Model: `opencode-go/deepseek-v4.1-flash` (same model as Run 4; dollar cost unmeasured because provider reports `cost: 0`).
- Control worktree HEAD: `22829eba3995f81f8c23d05df432eab5e56a6fb5` (`main` including `contextChars` `22829eb`) — every control row `pluginGitCommit` = `22829eb...`.
- Treatment worktree HEAD: `7ece73da249f75c365e91ccc3b48c38375a6c9d4` (frozen §9 commit on `feat/search-allof`, identical `--treatment-commit` and `--prereg-commit` asserted equal to `HEAD` and clean tracked tree) — every treatment row `pluginGitCommit` = `7ece73d...`; `PRODUCT_FILES` byte-diff against product commit `4e7a3bc9a7e4d539421264ebe99dd253b0ab18ae` clean.
- Pre-launch smoke and self-test: offline `--self-test` 40/40 seeds exact oracle parity; zero-model-token server smoke verified isolated XDG DB credential seeding, 1 plugin match per worktree path, options, 8 deny rules, and `allOf` runtime presence/absence.

## 4. Mechanism evidence — models used `allOf` directly and repeatedly

Telemetry `treatAllOfMentions` = **12** (`allOfMentions = 3` in **every one of the 4 treatment trials**, and `0` in all 4 control trials — `control` lacks the schema field). Inspecting the saved full session transcripts (`session-p{0..3}-treatment.json` under local gitignored `.dev-framework/live-runs/2027-01-01T10-38-45-520Z-e30a/`), models used `allOf` to answer all three questions (`Q1`, `Q2`, and negative control `Q_neg`) with calls such as:

- Two-term cross-line form: `vcc_search({pattern:"TKA6C9B84", allOf:["TKBDDF54D"]})` and `vcc_search({pattern: "TKA3888B7", allOf: ["TKA3888B7", "TKB1CAD9F"]})`.
- Three-term line-plus-body form (pairing a line anchor in `pattern` with the cross-line conjunction in `allOf`): `vcc_search({pattern:"ALOG", allOf:["TKAA90130","TKBC79967"]})` and the corresponding negative-control pair `{pattern:"ALOG", allOf:[tokenA, decoyC1]}` — which returned `[]` cleanly with 0 false positives (cross-event decoy `C1` tokens exist on other `shell` logs, never on an `A1` log).

By contrast, Run 4 (cross-line conjunction on the earlier narrow 4–6-candidate regime with B1 handles/filters on `main` without `contextChars`) returned `LIVE_NO_SIGNAL` (17.47% byte reduction, 2/4 pair wins, 4/4 vs 4/4 exact). Here, on the pre-registered **wide-shortlist** conjunction regime (35 of 40 `shell` logs and 16 of 20 `read` logs carry the first token, narrowing to 5 and 4 joint matches on cross-lines far apart), `allOf` removed the wide candidate-verification fan-out. Note Run 4's conclusion is not rewritten: Run 4 still stands for the B1 handles/filters bundle on that regime.

## 5. Limits and merge scope (what this verdict does NOT prove)

- **Workload-specific, not a general search-speedup claim:** the gain comes from cross-line multi-token conjunction over wide candidate sets. Plain single-token lookup already matches via `pattern` alone — callers should omit `allOf` there.
- **Small paired sample on one model:** `n = 4` pairs on `opencode-go/deepseek-v4.1-flash` and OpenCode `2.7.0` only; wide model-family generalization is untested.
- **Zero-aging test window:** both arms pinned `snapshotFullPayloadMessages: 500` to isolate read-path behavior. With stock `60` full-payload horizon, `allOf` still never matches aged tool bodies (contract unchanged); conjunctive search on unaged text within the 60-body window is still useful, while older aged logs only match surviving non-tool-body text.
- **Tool catalog cost:** `vcc_search` gains one optional field (`allOf`, pinned in the default-on Code Mode catalog). Default `vcc_search` output with `allOf` omitted remains byte-identical, and `pattern` stays the only required key.
- **Unmeasured dollars/latency:** provider reported `cost: 0`. Mean quiz wall time was 197.25s (treatment) vs 221.00s (control) — descriptive only, not pre-registered. Total VCC retrieval calls dropped from **23 to 18** (control 16 searches + 7 recalls vs treatment **12 searches + 6 recalls**) and summed quiz tool steps from **21 to 15** — context bytes dropped 51.01% chiefly because fewer search calls were needed and far fewer full-log bodies were recalled to verify the second token.

## 6. Disposition

- **Merge to `main` (local only, never pushed):** authorized by frozen plan §7/§9 ("Merge rule: merge `feat/search-allof` to `main` only on `LIVE_SUPPORT`"). Only `feat/search-allof` merges; `feat/context-env-query` (B1 handles pilot, frozen `LIVE_NO_SIGNAL`) stays unmerged.
- **No branch re-roll:** single executed clean batch, terminal result `LIVE_SUPPORT`.

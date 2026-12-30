# Exploratory natural-repeat-demand test from real sessions (densityBudgetExtend)

**Status:** Exploratory offline analysis (2026-12-29), **no pre-registered pass/fail
gate** — motivated by owner asking to synthesize a test from real session
patterns after the homogeneous canary live pilot returned `NO_SIGNAL`. Zero
model calls, zero network, READ-ONLY local DB (`query_only = ON`, aggregate
percentiles/counts only — no text, file paths, or session IDs printed). Product
defaults unchanged.

## 1. What real session tool outputs actually look like (aggregate scan)

Read-only aggregate over 26 long real sessions (sampled by SHA order from the
last 300,000 `part` rowids; `part.data.state.output` string lengths and
`state.input` signatures; message-slot lag = difference in session message row
index):

| Tool | p25 chars | p50 (median) | p75 | p90 | Sample count |
|---|---|---|---|---|---|
| `bash` | 79 | **277** | 942 | 2,345 | 7,789 |
| `read` | 1,471 | **2,634** | 4,574 | 7,902 | 7,215 |
| `edit` | 26 | 26 | 26 | 26 | 5,487 |
| `grep` | 193 | 557 | 1,858 | 5,916 | 2,965 |

**How far our live canary pilot departed from real bodies:** its uniform
**16,066-char** `read` bodies were **6.1× real median `read`** and **58× real
median `bash`**. In real sessions the knapsack's per-char density term `w/cost`
strongly favors small `bash` bodies (`1.0 / ~277` vs `read` `1.25 / ~2,634` —
~7.7× denser per char), whereas 16 KB uniform `read` blocks had near-identical
cost and let `(slotAge+1)^(-0.65)` starvation dominate.

**Natural repeat-demand signal at lags where `pos-60` has aged bodies:**

- 1,860 exact same-`(tool, input)` re-invocations in those 26 sessions; **849
  (45.6%) occurred at message-slot lag ≥60**, present in **25 of 26 sessions**.
- Breakdown of lag ≥60 exact repeats: `read` **493**, `bash` **295** (236 matching
  test/git/build/lint command patterns — outputs that can drift on re-run), `grep` 23.
- Lag buckets of those lag ≥60 repeats: 60–119 = 283, 120–239 = 252, 240–499 = 173,
  500+ = 141. There were also **1,089** same-file `read` repeats at lag ≥60 with
  *different* input args (different line ranges).

## 2. Synthesized test oracle (natural repeat-demand replay)

Instead of planting equal-size synthetic canaries at the far end of the horizon,
replay 40 real sessions (SHA-selected by salt `natural-repeat-demand-v1` from
sessions with ≥150 tool parts in the last 500,000 `part` rowids) and define a
demand event wherever the **real trajectory itself repeats an exact `(tool,
input)` tool call 20–360 message rows after its immediately preceding identical
call**. Ask: at the repeat step, is the **earlier** run's exact tool-result body
still unaged and byte-equal in the retained snapshot (so `vcc_recall`/`vcc_search`
could return it rather than hitting `[payload aged out]`)?

- Harness: `scripts/analyze-natural-repeat-demand.mjs`.
- Candidate policy loaded verbatim via `new Function` from the frozen spec JSON
  `docs/research/blind-prereg-density-budget-extension.json` (`densityBudgetExtend`
  params unchanged) with monotonic `everAged` post-pass enforced at every step.
- Baselines: production `ageSnapshotPayloads` at `60` (gated comparison) and
  `100` (context only). All three scored on the identical **1,902** demand
  events. Precomputed per-row aged variants verified **byte-identical** to
  production `ageSnapshotPayloads` on 600 sampled windows (`parityMismatches: 0`).
- Two full Node runs produced byte-identical canonical JSON (`cmp` clean;
  SHA-256 `4d6bbbab6f0970103799c6d4f4e8f8ded88f24b7a275ce39664a749787a9de75`).

## 3. Results (40 real sessions, 1,902 natural repeat-demand events)

| Cohort | Stock `pos-60` | `densityBudgetExtend` | Delta (pp) | Context `pos-100` |
|---|---|---|---|---|
| **All natural repeats (lag 20–360)** | **36.33%** (691/1902) | **60.52%** (1151/1902) | **+24.19** | 56.68% (1078/1902) |
| `bash` prior bodies | 43.92% (260/592) | **87.16%** (516/592) | **+43.24** | 65.71% (389/592) |
| `grep` prior bodies | 30.57% (48/157) | **94.27%** (148/157) | **+63.70** | 45.22% (71/157) |
| `read` prior bodies | 33.12% (360/1087) | 40.29% (438/1087) | +7.17 | 53.27% (579/1087) |
| Other tools | 34.85% (23/66) | 74.24% (49/66) | +39.39 | 59.09% (39/66) |
| Lag 20–59 (control inside stock horizon) | 100.00% (691/691) | 100.00% (691/691) | 0.00 | 100.00% (691/691) |
| Lag 60–119 | 0.00% (0/514) | **46.11%** (237/514) | +46.11 | 75.29% (387/514) |
| Lag 120–239 | 0.00% (0/451) | **35.25%** (159/451) | +35.25 | 0.00% (0/451) |
| Lag 240–360 | 0.00% (0/246) | **26.02%** (64/246) | +26.02 | 0.00% (0/246) |

**Real-session storage cost (much gentler than on 16 KB synthetic blocks):**

- Mean per-session serialized envelope ratio vs `pos-60`: **1.1643×** (+16.43% envelope chars).
- Mean extra serialized envelope chars per step: **24,315** (~24 KB mean vs the 160,000 cap).
- Mean live unaged tool-body chars ratio vs `pos-60`: **1.2441×** (only **1.24×**
  live-body volume — close to positional widening, not the 2.19× seen offline earlier).
- `>1,000,000`-char envelope trip steps (sampled every 10th step): **0 vs 0** (`pos-60` and candidate both zero).
- Note on horizon cost vs `pos-100`: candidate gets slightly higher *overall*
  natural-repeat availability than `pos-100` (`60.52%` vs `56.68%`) and nonzero
  reach out to lag 360 (`pos-100` drops to 0 past lag 120), while trailing `pos-100`
  in the near band `60–119` (`46.11%` vs `75.29%`) and on `read` specifically
  (`40.29%` vs `53.27%`).

## 4. Interpretation and honest boundary

On realistic tool-size and repeat-input distributions from real sessions, the
verbatim blind `densityBudgetExtend` policy **shifts its advantage onto small
high-value bodies (`bash` and `grep`)** and keeps a substantial share of prior
exact bodies (26–46%) available past `pos-60`'s horizon, at ~1.16× envelope and
~1.24× live-body storage with zero sampled 1 MB tripwires.

**What this does NOT prove:**

1. This is a **storage-availability oracle on real repeat timing**, not a model
   behavioral trial. A repeated identical `bash` call in real life is also
   answered by simply **running the bash command again** (and getting a fresh
   output) — having the old output unaged only helps if the model prefers
   recalling the prior result (cheaper/faster or needed as a historical
   comparison) over re-executing, or uses `vcc_search`/`vcc_recall` on non-repeated
   historical details.
2. Exploratory cohort selection: these 40 sessions overlap conceptually with the
   general DB corpus though disjoint from Phase 2a/2b study session sets (sampled
   by different hash salt and ≥150 tool threshold — not formally disjointed from
   the earlier 13 Phase 2b sessions). No runtime flag or default is proposed from
   an exploratory oracle alone.
3. A meaningful **live** follow-up derived from this would test realistic
   **non-reproducible `bash` outputs of natural size (~300–2,500 chars)** mixed
   with ordinary `read`/`grep` work (not 24 uniform 16 KB reads), asking the model
   to recover an exact prior test/error value that is not re-derivable by `bash`
   (or comparing whether `vcc_recall` beats re-running). That requires fresh
   owner approval and explicit `--model`.

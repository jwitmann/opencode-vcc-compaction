# Exploratory note: equal-live-body-byte comparator for `densityBudgetExtend`

**Status:** Post-hoc exploratory context only (2026-12-29), run *after* the frozen
blind-designed pre-registered `GO` verdict
(`density-budget-extension-verdict.md`, pre-reg commit `4c87e6b`, canonical JSON
SHA-256 `6553e95c1648573cdb071d8f1226050df681075aa7c370b4d244d45abaef002d`).
**This document cannot and does not change that frozen `GO` verdict**, and no
threshold or policy parameter was tuned from these results. Zero product/config
changes; zero live model calls. Prior verdict files are byte-untouched.

Script: `scripts/analyze-density-budget-equal-body.mjs` (standalone exploratory
harness reusing the exact spec-JSON `policyJs` and identical deterministic session
replay and demand construction). Frozen DB high-waters `part <= 751382`,
`message <= 193723`; exact same 24 frozen `FROZEN_HASH16` sessions disjoint from
all Phase 2a/2b subjects.

## 1. Verification that the exploratory run measured the identical setup

- **Candidate parity assertion (hard-fail on mismatch, passed):** before computing
  comparators, the script asserts re-simulated pooled candidate counts equal the
  frozen run's exact integers: `allTarget` `22,922 / 28,800`, `userTurnTarget`
  `11,670 / 14,400`, `lagCohortTarget` `11,252 / 14,400`, `readControl`
  `6,193 / 9,600`. Result: `parityVerifiedAgainstFrozenCandidateCounts: true`.
- **Live-body char curve exactness:** positional `meanLiveBodyChars(K)` curve for
  every integer `K ∈ [0, 500]` computed analytically via slot-age interval
  difference arrays (a part of size `b` born at message `birth` contributes `b`
  at steps `i ∈ [birth, birth + K - 1]` since slot age `i - birth` is independent of
  the 500-row slice start). Cross-checked against direct production
  `ageSnapshotPayloads` runs at `K = 20` and `K = 60`: max absolute discrepancy
  **0.0 chars**.
- **Envelope char equivalence check:** exploratory positional runs computed
  envelope chars incrementally from cached per-row JSON lengths keyed by aged-part
  mask, and asserted equality with production `snapshotWriteBytes` every 211
  steps on every run (`0` mismatches; throws on any mismatch).
- **Determinism:** two independent Node runs (`2m59s` wall each) produced
  byte-identical stdout JSON (`cmp` clean), SHA-256
  `651f66fea821deded973b7b808732a387c7952acae634e39d29369faf6498218`.
- **Note on execution log (no impact on results):** a first attempt at running this
  script was cancelled at ~20 minutes while still in run 1 (0 bytes written) because
  the initial script version wastefully computed every per-session `K_s` across all
  24 sessions and ran full `JSON.stringify` per step. We killed that job cleanly
  (`no stray process running`), applied a pure compute-speed fix (compute each
  session's `K_s` only on its own session; cached row JSON lengths with direct
  cross-checks), and ran the finished script twice. Formulas and candidate parity
  assertions were unchanged.

## 2. Question and matching method

The pre-registered fairness gates capped **serialized envelope chars** (≤ 1.2×
`pos-60` per-session mean ratio, ≤ 160,000 mean extra chars, zero added 1 MB
tripwire steps). Because non-tool parts never age, candidate's mean live unaged
`tool-result` body volume was **2.19× `pos-60`'s** (`157,759.9` vs `72,174.0`
chars/step). Two natural questions:

1. If we instead match positional retention on **mean live tool-body chars**, what
   horizon `K` gives the same body volume? (`K_eq` global, and per-session `K_s`.)
2. At that equal live-body budget, how do exact-body coverage and 1 MB tripwire
   behavior compare?

Matching rules (purely descriptive, no pass bar): integer `K` minimizing
`|meanLiveBodyChars(K) − targetMean|` over `K ∈ [0, 500]` (ties → smaller `K`), for
both global pooled target (`K_eq`) and each session's own candidate mean (`K_s`).
We also ran `K_eq − 2` and `K_eq + 2` as sensitivity neighbors.

## 3. Matched budgets

- Candidate pooled mean live body chars: **157,759.9** (`2.1858×` `pos-60`).
- **Global equal `K_eq`:** **`pos-136`** (mean live body chars **157,662.9**,
  difference **−97.06 chars**, i.e. within 0.062%; live-body ratio `2.1845×`).
  Sensitivity neighbors `pos-134` (`155,496.5` chars) and `pos-138` (`159,824.7`)
  also reported.
- **Per-session equal `K_s`:** range **93 to 193** (median **138**; distribution:
  `93, 101, 104, 104, 110, 116, 116, 119, 119, 128, 129, 131, 138, 140, 141, 142,
  146, 149, 156, 160, 168, 175, 190, 193`); per-session `pos-K_s` pooled mean live
  body chars **157,718.3** (within 41.6 chars of candidate's `157,759.9`).

## 4. Equal-live-body-budget comparison tables

Coverage in `pct` (exact full-body match); deltas in percentage points (pp).
`pos-20` included to show pure cold-tail behavior.

| Arm | Mean live body chars (ratio vs `pos-60`) | Mean envelope ratio vs `pos-60` | 1 MB trip steps (of 22,682) | `allTarget` % | `userTurnTarget` % | Band 60–119 % | Band 120–239 % | Band 240–420 % | `readControl` % |
|---|---|---|---|---|---|---|---|---|---|
| Candidate `densityBudgetExtend` | 157,759.9 (2.186×) | **1.1696** | **165** | **79.59** | **81.04** | 90.13 | **78.94** | **65.35** | **64.51** |
| `pos-20` | 24,471.5 (0.339×) | 0.9067 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| `pos-60` (production default) | 72,174.0 (1.000×) | 1.0000 | 165 | 7.40 | 14.80 | 0 | 0 | 0 | 17.44 |
| `pos-100` (context) | 118,013.8 (1.635×) | 1.0897 | 755 | 25.58 | 28.41 | 68.27 | 0 | 0 | 34.48 |
| **`pos-136` (global equal live-body `K_eq`)** | **157,662.9 (2.185×)** | **1.1672** | **1,866** | **39.68** | **40.83** | **100** | 15.60 | **0** | 47.77 |
| `pos-134` (`K_eq − 2` sensitivity) | 155,496.5 (2.155×) | 1.1630 | 1,820 | 39.00 | 40.20 | 100 | 13.40 | 0 | 46.90 |
| `pos-138` (`K_eq + 2` sensitivity) | 159,824.7 (2.214×) | 1.1715 | 1,911 | 40.28 | 41.47 | 100 | 17.27 | 0 | 48.45 |
| **Per-session `pos-K_s` (equal live-body per session)** | **157,718.3 (2.185×)** | **1.1675** | **1,729** | **38.72** | **40.22** | 93.15 | 18.50 | **0** | 47.75 |

Deltas of candidate minus equal-budget positional comparators:

| Comparison | `allTarget` Δpp | `userTurnTarget` Δpp | `lagCohortTarget` Δpp | Band 60–119 Δpp | Band 120–239 Δpp | Band 240–420 Δpp | `readControl` Δpp |
|---|---|---|---|---|---|---|---|
| Candidate − `pos-136` (global eq) | **+39.9097** | **+40.2153** | +39.6042 | −9.875 | +63.3333 | +65.3542 | +16.7396 |
| Candidate − `pos-134` | +40.5903 | +40.8403 | +40.3403 | −9.875 | +65.5417 | +65.3542 | +17.6146 |
| Candidate − `pos-138` | +39.309 | +39.5694 | +39.0486 | −9.875 | +61.6667 | +65.3542 | +16.0625 |
| Candidate − per-session `pos-K_s` | **+40.875** | **+40.8264** | +40.9236 | −3.0208 | +60.4375 | +65.3542 | +16.7604 |

Per-session candidate minus per-session `pos-K_s` on `allTarget`: **positive on all
24 of 24 sessions** — minimum **+31.08 pp**, median **+41.17 pp**, maximum
**+53.00 pp**.

## 5. Interpretation (honest about the trade-off shape)

1. **The policy is not merely buying coverage with 2.19× body memory.** When
   positional retention is given the *same* mean live-body volume (`pos-136` or
   per-session `pos-K_s`), it achieves only `38.72–39.68%` `allTarget` and
   `40.22–40.83%` `userTurnTarget` — candidate's coverage is roughly **double**
   (`+40.9 pp` over per-session matched positional, positive on every session by
   `+31` to `+53 pp`).
2. **Where positional wins:** on the nearest band `60–119`, pure positional
   `pos-136` gets `100%` (its flat horizon covers every lag `< 136`) vs candidate's
   `90.13%` (`−9.88 pp` vs global `pos-136`, `−3.02 pp` vs per-session `pos-K_s`).
   The candidate knapsack sometimes leaves a compact `60–119` body aged to fund
   smaller-per-cost items or `>136`-lag bodies.
3. **Where candidate dominates — reach plus density:** past lag ~136, flat
   positional drops off a cliff (`pos-136` gets `15.6%` on `120–239` and `0%` on
   `240–420`), whereas candidate sustains `78.94%` and `65.35%` by selecting
   smaller, dense, cross-tool bodies (notably `edit`/`write`/`grep`/`glob` plus
   compact `bash` outputs up to 32,768 chars). Its mild `read`/`grep`/`glob`
   weights also lift `readControl` to `64.51%` vs `47.77%` at equal live-body
   bytes (`pos-136`) and `17.44%` at `pos-60`.
4. **Unexpected operational benefit — far fewer 1 MB write-trip steps at equal
   body budget:** at equal mean live-body chars, `pos-136` and per-session
   `pos-K_s` trip the 1,000,000-char write warning on **1,866** and **1,729** steps
   respectively — vs **165** for candidate (`pos-60` also **165**), i.e. candidate
   produces **~10.5–11.3× fewer** 1 MB trip events at the same average live-body
   size. Mechanism: holding a flat horizon of ~136 messages unaged occasionally
   stacks many simultaneously large tool outputs (variance peaks), whereas the
   knapsack's per-step hard budget (`budget = min(160k, 0.2*E_pos60)` capped by
   remaining chars below 1,000,000) caps instantaneous envelope stacking on every
   step.
5. **What this still does not establish:** offline availability only. It does not
   measure whether a live model chooses `vcc_recall`/`vcc_search` over re-running a
   command or re-reading a file, nor live task accuracy or token cost. That is the
   job of the live unconfounded pilot (#1) planned next.

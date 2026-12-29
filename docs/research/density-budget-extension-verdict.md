# Blind-designed density-budget extension study — pre-registered offline `GO`

**Status:** Executed offline study (2026-12-29). Frozen pre-registered outcome:
**`GO`** on the first full run, all gates passed, `0` invariant violations, verified
byte-identical across two independent processes. **Zero runtime, config,
`configHash`, or shipped-default changes** (`snapshotFullPayloadMessages: 60`,
positional `ageSnapshotPayloads` unchanged). Per plan §3.7 and repo rules, an
offline `GO` **only justifies proposing an opt-in, default-off runtime follow-up in
a separate owner-approved plan** — it does not authorize adding a config key or
cutting a release. Prior Phase 2a / Phase 2b verdicts and Phase 2's parked
`PARK_PHASE_2` verdict are left byte-untouched as historical records.

## 1. Why this study is distinct from Phase 2a / 2b (anti-gate-fitting design)

Phase 2a froze `NULL` (with a `pos-150` ceiling baseline) and Phase 2b froze
`PARK_PHASE_2` (coverage gates passed on Discovery for 10/12 configs, but all 12
exceeded `pos-60`'s `>1 MB` envelope crossing rate on one heavy session). All three
prior policy/threshold designs were chosen by the lead agent *after* seeing earlier
data.

For this final test, the owner proposed **blind delegation** so a contaminated lead
could not tune policy or thresholds against observed numbers:

- **Blind designer:** fresh isolated `subagent` named `blind-prereg` (explicitly
  **not** `subagent_fork`, so it inherited **zero** conversation context).
- **Enforced read boundaries in its prompt:** permitted to read only
  `snapshot.mjs`, `engine/recall.mjs`, `engine/tokenize.mjs`, and `package.json`;
  explicitly forbidden from `docs/`, `.vcc-brain/`, `scripts/`, tests, git history,
  and opening/querying the SQLite database. It reported compliance and received no
  outcome numbers from the lead — only mechanism contracts, DB schema, frozen DB
  high-waters, aggregate tool-name frequencies, and 13 opaque 16-hex session hash
  prefixes to exclude (no content or outcomes attached).
- **Blind choices it made on its own:** the policy name and exact source (`densityBudgetExtend`), all weights and parameters
  (notably weighting `read`/`grep`/`glob` *above* `bash` — `1.25/1.2/1.2` vs `1.0` —
  which the lead had not proposed), demand groups and lag bands (including all-tool
  lags `20..360` and `60..420`), pass thresholds (`+5pp` pooled, bootstrap `>0`pp),
  envelope budget ratios (`1.2×` and `160,000` extra chars), `nSessions = 24`,
  selection salt, and the omission of a recall spot check in favor of exhaustive
  per-step structural and full-body equality checks.
- **Verbatim mechanical execution:** the committed blind spec JSON
  `docs/research/blind-prereg-density-budget-extension.json` (file SHA-256
  `c49314005b76fa93d3a3ee50f46b91a0ea130a56d1b1a145e52f020b8f5c7969`) is the single
  source of truth: `scripts/study-density-budget-extension.mjs` loads `policyJs`
  from that JSON via `new Function` and reads `params`, gates, and selection
  constants from the same object. The lead wrote only the DB/replay/demand/step-loop
  harness and changed **no** policy line or threshold.
- **Pre-registration before any simulation:**
  - Selection-only pass (`--select-only`, executes zero message replay, demand
    generation, or policy code) enumerated 128 candidate sessions in the newest
    min(600,000, total) `part` rowid window (scan lower bound resolved to `0` because
    the frozen `part` table has 523,159 rows below rowid `751382`), 83 eligible
    (`totalToolParts >= 200`, excluding all 13 prior-study hash prefixes — so **zero
    overlap** with any Phase 2a or 2b session), and hash-sorted the canonical 24
    subjects (`FROZEN_SELECTED_HASH16` baked into script).
  - Script + blind spec JSON committed together in **pre-reg commit
    `4c87e6bb4267e3de3fd301d22b7a9e31a9328c5e`**, `test: pre-register blind-designed
    density-budget payload retention study`, at **`2026-12-29T19:41:48+07:00`**
    (19:41:48 +07) — before **any** full simulation had ever run.
  - Post-run `git diff --exit-code 4c87e6b` on both files exited `0` (byte-unchanged
    after both full runs). Runtime full mode also asserts its computed selection
    matches the frozen 24 hashes exactly before running a single step.

## 2. Determinism, versions, and run environment

- **Runtime / host versions:** Node `v24.22.3`, `@opencode/plugin` `2.6.6`, OpenCode
  CLI `v2.6.7` (metadata only — **no model calls, no live sessions, zero API cost**).
- **Two independent full Node processes** (`/tmp/p2c-run1.json`,
  `/tmp/p2c-run2.json`, stderr to `.err`): canonical stdout JSON **`cmp` clean
  (byte-identical)**, matching SHA-256:
  `6553e95c1648573cdb071d8f1226050df681075aa7c370b4d244d45abaef002d`.
  Policy wall-clock timings are emitted to stderr only so timing noise cannot
  perturb canonical JSON. Wall time per full run: **463.52 s** (run 1) and **465.29 s**
  (run 2) — dominated by the harness's exhaustive per-step `JSON.stringify`
  invariants on all parts and `selectStored`'s full-envelope `JSON.stringify`.
- **DB discipline:** read-only (`readOnly: true`, `PRAGMA query_only = ON`,
  `temp_store = MEMORY`), fixed high-waters `part <= 751382`, `message <= 193723`.
  Canonical output and this document contain only aggregate counts and opaque
  `hash16` prefixes — no message text, file paths, or raw session IDs.

## 3. Frozen policy summary (`densityBudgetExtend`, verbatim from blind spec)

Starts from `pos-60` (`ageSnapshotPayloads(baseList, 60)` on the trailing ≤500
message slice) and **never ages anything `pos-60` keeps live** — so its live
`tool-result` set is a pointwise superset of `pos-60`'s on every step.

It then spends a per-step **extra serialized-envelope UTF-16 char budget** of
`min(160000, floor(0.2 * pos60EnvelopeChars))` — and when `pos60EnvelopeChars <
1000000`, further capped by `max(0, 1000000 - pos60EnvelopeChars)` — on additional
bodies with slot age `60..480` and body length `<= 32,768` chars not in `everAged`:

- Priority score: `toolWeight * (slotAge + 1)^(-0.65) / exactEnvelopeCharCost`,
  where `toolWeights` = `{ read: 1.25, grep: 1.2, glob: 1.2, bash: 1.0, edit: 0.85,
  write: 0.85 }` (default `0.8`) and `exactEnvelopeCharCost` is the exact
  `JSON.stringify` length delta between the live part and its aged marker.
- Greedy value-density knapsack (sorted score DESC, row DESC, partIndex ASC; skips
  non-fitting items and continues; total cost `used + cost <= budget`).

One precision on the tripwire formula worth stating accurately: when
`pos60EnvelopeChars` is **between 950,000 and 1,000,000**, `budget` is capped by
`1000000 - pos60EnvelopeChars`, so `E_cand <= 1000000` strictly (never `> 1000000`).
When `pos60EnvelopeChars` is **already `>= 1,000,000`** (a step where `pos-60`
itself already trips), budget is capped only by `min(160000, floor(0.2 * E))`, so
candidate envelope on that step is slightly larger than `pos-60` (bounded by `1.2×`),
which explains why the frozen gate on `pos-60` tripwire was **trip-step count
non-increase** (`tripSteps_cand <= tripSteps_pos60` per session) — verified
`165` vs `165` total trip steps (exact match on every session; 0 sessions failed).

## 4. Demand oracles (pre-generated before step loops, exact full-body equality)

All target hits require an unaged live `tool-result` at exact `partIndex` with
`part.result.value === d.expectedBody` (exact full string; missing row or aged part =
miss). Deterministic LCG (`Math.imul` constants `1664525` / `1013904223`), partial
Fisher-Yates without replacement, independent per-group seed from
`sha256(sessionId + "|" + groupTag)`:

- `userTurnTarget` (target, cap 600/session): at real user text anchors, targets any
  tool's historical `tool-result` body at lags `20..360` (includes lags `20..59`
  where `pos-60` is live, so baseline is non-zero).
- `lagCohortTarget` (target, 3 bands × 200 = 600/session, no cross-band
  reallocation): all-tool historical bodies in fixed bands `60–119`, `120–239`,
  `240–420` (every lag `>= 60`, where `pos-60` coverage is **0% by construction**).
- `allTarget` = pooled `userTurnTarget + lagCohortTarget` (28,800 checks pooled).
- `readControl` (non-regression guard, cap 400/session): `read`-only bodies at lags
  `20..300` (9,600 checks pooled; not part of `allTarget`).

## 5. Results: all pre-registered gates (`GO`, `failedGates: []`)

| Gate | Frozen rule | Observed | Result |
|---|---|---|---|
| `targetCoverageGate` | Pooled `allTarget` delta vs `pos-60` ≥ **+5 pp** (exact integer `100*(cand−pos) >= 5*checks`) | **+72.191 pp** (`79.59%` = 22,922/28,800 vs `7.40%` = 2,131/28,800) | PASS |
| `bootstrapGate` | Session-paired percentile bootstrap 95% lower bound **strictly > 0 pp** (2,000 iters, seed `73194285`, index 50) | lower bound **+69.194444 pp** (`M = 24`, omitted 0) | PASS |
| `readControlNonRegressionGate` | Candidate pooled `readControl` hits ≥ `pos-60` hits (max drop 0 pp) | **6,193 vs 1,674** of 9,600 (`64.51%` vs `17.44%`) — never drops | PASS |
| `envelopeRatioGate` | **Every** session `S_E_cand * 5 <= S_E_pos60 * 6` (mean ratio ≤ 1.2 exact) | Failing sessions **0** (observed max 1.1955) | PASS |
| `envelopeExtraCharsGate` | **Every** session mean extra envelope ≤ **160,000** UTF-16 chars | Failing sessions **0** (observed max mean extra 117,520) | PASS |
| `envelopeTripwireExcessGate` | **Every** session `tripSteps_cand <= tripSteps_pos60` (`E > 1,000,000`) | Failing sessions **0** (total **165** cand vs **165** `pos-60`) | PASS |
| `invariantGate` | `totalInvariantViolations === 0` (shape, row id/vccSeq/role, non-tool byte identity, tool part exact-or-aged, monotonic `everAged`, `pos-60` live superset — checked on pre- and post-pass) | **0 violations** across all 22,682 steps × all 24 sessions | PASS |
| `sessionCountGate` | `sessionCount >= 16` | **24** (all frozen hash prefixes matched) | PASS |
| **Overall** | **All conjunctive gates** | — | **`GO`** |

### Pooled coverage across arms (candidate vs `pos-60` vs context-only `pos-100`)

`pos-100` is **informational context only** (no gate compared candidate to it).

| Group | Candidate (n/c) | `pos-60` (n/c) | Δ cand vs `pos-60` | `pos-100` | Δ `pos-100` vs `pos-60` |
|---|---|---|---|---|---|
| `userTurnTarget` (user anchors, lags 20–360, all tools) | **81.04%** (11,670/14,400) | **14.80%** (2,131/14,400) | **+66.2431 pp** | 28.41% | +13.6111 pp |
| `lagCohortTarget` all bands (lags 60–420) | **78.14%** (11,252/14,400) | 0% (0/14,400) | +78.1389 pp | 22.76% | +22.7569 pp |
| ↳ band `60–119` | 90.13% (4,326/4,800) | 0% | +90.125 pp | 68.27% | +68.2708 pp |
| ↳ band `120–239` | 78.94% (3,789/4,800) | 0% | +78.9375 pp | 0% | 0 pp |
| ↳ band `240–420` | 65.35% (3,137/4,800) | 0% | +65.3542 pp | 0% | 0 pp |
| **`allTarget` pooled (pass gate)** | **79.59%** (22,922/28,800) | **7.40%** (2,131/28,800) | **+72.191 pp** | 25.58% | +18.184 pp |
| `readControl` (lags 20–300) | **64.51%** (6,193/9,600) | 17.44% (1,674/9,600) | +47.0729 pp (never negative) | 34.48% | +17.0417 pp |

**Per-session consistency:** `allTarget` paired delta was positive on **24 of 24**
sessions (min **+58.67**, p25 +64.67, median **+72.50**, p75 +77.58, max **+85.67 pp**).
`userTurnTarget` delta was also positive on **24 of 24** sessions (pooled +66.24 pp,
minimum per-session delta +52.83 pp). Bootstrap 95% lower bound (+69.19 pp) confirms
the effect is not carried by a few outlier sessions.

### Coverage by tool name inside `allTarget` (informational, never gated)

| Tool | Candidate % | `pos-60` % | Δ pp (checks) |
|---|---|---|---|
| `bash` | 87.18% | 7.90% | **+79.28** (7,369 checks) |
| `read` | 56.95% | 7.58% | +49.36 (8,891) |
| `grep` | 85.27% | 6.89% | +78.38 (3,455) |
| `edit` | 98.59% | 7.26% | +91.33 (5,479) |
| `write` | 95.45% | 6.11% | +89.34 (638) |
| `glob` | 94.93% | 5.99% | +88.94 (434) |
| other | 81.53% | 6.87% | +74.66 (2,534) |

Note: candidate weights favored `read`/`grep`/`glob` (`1.25/1.2/1.2`) over `bash`
(`1.0`) and capped body size at `<= 32,768` chars — yet `bash` (large-command outputs)
still gained **+79.28 pp**, second only to smaller edit/write outputs. Dense small
bodies fit many checks into the knapsack budget, which is exactly the mechanism the
blind designer predicted.

## 6. Real cost / storage trade-off (must not be glossed over)

Passing envelope gates does **not** mean the policy spends only slightly more
tool-body memory than `pos-60`. Exact measured storage costs:

| Metric (vs `pos-60` production baseline) | Value |
|---|---|
| Mean serialized envelope chars (pooled ratio `cand / pos-60`) | **1.1696×** (`+16.96%` envelope chars; per-session mean ratios min `1.1188`, median `1.1751`, max `1.1955`) |
| Per-session mean extra envelope chars over `pos-60` (min / median / mean / max) | 47,678 / 85,954 / **83,564** / 117,520 UTF-16 chars (~46.6 / 84.0 / 81.6 / 114.8 KiB) |
| Mean live unaged **tool-body chars** per session (`cand` vs `pos-60`) | **157,760** vs **72,174** chars — **2.19×** the live unaged body volume (`+118.6%`) |
| Context baseline `pos-100` envelope ratio vs `pos-60` | **1.0897×** pooled (per-session mean ratios ~1.057–1.196) |
| `>1 MB` tripwire steps (`cand` / `pos-60` / `pos-100`, out of 22,682 steps) | **165 / 165 / 755** — candidate added **zero** extra trip steps; `pos-100` tripped 4.58× more often |

**Two honest caveats for readers interpreting the `+72.19 pp` headline:**

1. **Envelope parity is not equal-unaged-body-byte parity.** The blind designer's
   frozen fairness gates capped *total serialized envelope* ratio (`<= 1.2×`) and
   *mean extra envelope chars* (`<= 160,000`) rather than equalizing *unaged
   `tool-result` body chars*. Because non-tool parts (`text`, `reasoning`,
   `tool-call` inputs) dominate envelope size and never age, spending +17% envelope
   chars translated into **2.19× live tool-body chars** (`157.8k` vs `72.2k` chars).
   The policy decisively beats `pos-100` on coverage at only slightly higher
   envelope ratio (`1.17×` vs `1.09×`) and fewer 1 MB trip steps (`165` vs `755`), but
   **whether it beats an equal-live-body-byte positional horizon (roughly
   `pos-140`–`pos-170`, which would hold ~157k live body chars)** is untested by this
   study — its edge is selecting *which* older bodies stay live (small dense bodies
   reaching lags `120–420` that `pos-100` drops completely) rather than holding more
   recent-body slots. An equal-body-byte positional check matching ~157,760 mean live
   body chars is a natural, cheap **exploratory follow-up question only**, never
   retroactive evidence.
2. **Demand-pool distribution favors lag > 60 availability.** `allTarget` is half
   `userTurnTarget` (lags `20..360`, where `pos-60` gets `14.8%`) and half lag bands
   starting at `60` where `pos-60` is `0%` by definition. That directly tests "are
   bodies in lag `60..420` still byte-exact available when demanded?" — and the
   answer under this policy is `65–90%` yes vs `0%` under stock `pos-60`. It does
   **not** measure how often a real model asks for bodies at those lags.

## 7. CPU overhead (stderr-only, non-deterministic measurements)

Policy `selectStored` wall time (measured with `performance.now()` around the
`selectStored` call only, never in `ctx` and never entering gated stdout JSON):

- Per-session **mean** call time: range **1.52–5.59 ms**, average across sessions
  **~3.03–3.04 ms** per snapshot refresh (consistent across both runs: `3.0253 ms`
  run 1, `3.0440 ms` run 2).
- Worst observed single-call max: **14.94 ms** (run 1) / **15.99 ms** (run 2).

That is small enough for a hook that runs once per `context` refresh (not per token
or per keystroke), and its dominant cost — `JSON.stringify({version:2, messages:
pos60Stored})` once per step plus per-candidate `JSON.stringify` — could likely be
reduced by caching part lengths if ever productized (unmeasured optimization, not
claimed). Latency was explicitly non-gated in the frozen spec.

## 8. Verdict and boundaries (what `GO` means and does not mean)

- **Mechanism L0/L1 availability proven offline:** a monotone-aging, `pos-60`-superset
  density-knapsack extension (`densityBudgetExtend`) makes historical `tool-result`
  bodies at lags `60..420` **byte-exact retrievable from the stored snapshot**
  (`65–90%` coverage across bands, `79.59%` pooled `allTarget` vs `7.40%` stock) on
  **24 fresh, hash-selected sessions disjoint from all prior retention studies**,
  while adding **zero `>1 MB` write-warn trip steps** and passing all structural
  invariants with zero violations, at `<= 1.2×` mean envelope chars per session.
- **NOT proven by this study:**
  - That a live model *fetches* those retained bodies via `vcc_recall` / `vcc_search`
    (or chooses to search rather than re-running a `bash` command or re-reading a
    file from disk — the exact-file re-read availability confound noted in
    `keep-tail-tier-a-live-verdict.md` and `tool-payload-horizon-verdict.md`).
  - Equal-live-body-byte superiority over positional horizons beyond the envelope
    gates tested here (see §6 caveat 1), or end-task accuracy / dollar savings.
  - Production integration details not modeled here: the simulation used stateless
    trailing `<=500` slices without outside-tail checkpoint pinning (though baseline
    `pos-60` was simulated identically on the same slices) and `everAged` resets at
    session start (production `ageSnapshotPayloads` never re-unages naturally;
    a productized extension must track candidate-aged identities in `ctx.storage`
    metadata or derive them from persisted `aged: true` flags so monotonicity holds
    across server restarts and snapshot writes).
- **Decision now:** **no product code, config, default, or `configHash` change.** This
  offline `GO` stands as the cleanest retention result in the project, achieved on a
  blind-designed frozen protocol. Any next step requires explicit owner choice:
  1. **Live unconfounded pilot first (recommended before productizing):** small
     pre-registered OpenCode pilot (`examples/` cwd, explicit `--model`, explicit
     spend approval) comparing stock `pos-60` vs a prototype `densityBudgetExtend`
     implementation on non-disk-refreshable `bash` output questions (e.g. dynamic
     command outputs / generated nonces, with local file re-read confounds removed
     per `tool-payload-horizon-verdict.md`), measuring `vcc_recall` success, extra
     command re-run counts, cache-adjusted input tokens, and task score.
  2. **Or** an equal-live-body-byte positional check (pure offline, clearly labeled
     exploratory context on this frozen corpus — cannot alter the `GO` verdict).
  3. **Or** close and keep `snapshotFullPayloadMessages: 60` positional unchanged,
     banking Phase 1's `vcc_search` `afterSeq` paging as the concrete deliverable of
     this line.

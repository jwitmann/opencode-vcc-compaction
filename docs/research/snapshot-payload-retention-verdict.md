# Snapshot payload retention study verdict — pre-registered NULL at frozen gate (with post-hoc equal-byte signal)

- **Status:** Offline study executed and complete (2026-12-29). **Frozen pre-registered
  verdict: `NULL`** (`gates.passingConfigs: []`). Per plan §3.6 and §4 stop points, this
  outcome is a complete deliverable: **no runtime config knob, no config key, no
  `ageSnapshotPayloads` behavior change, no `configHash` or default change, no release
  cut, and no live model runs.** Phase 3 remains unauthorized.
- **Branch:** `research/payload-retention-study` (created off Phase 1 branch commit
  `b6cad55` on `feat/search-afterseq-paging`). Phase 1 (`afterSeq` paging) is untouched
  and orthogonal; Phase 2 used no search-paging calls and changed zero product files.
- **Pre-registration commit (before any Suite B execution):**
  `009dae90db4354615faac6d88cd003418dc334aa` — `test: pre-register snapshot payload
  retention offline study` at `2026-12-29T18:39:02+07:00`. Only
  `scripts/study-snapshot-payload-retention.mjs` was committed; its SHA-1 blob was
  never modified or amended after that commit. Suite B was first executed after
  `009dae9` landed.
- **Versions / environment:** `opencode --version` = `v2.6.7` (local CLI context only —
  zero live sessions run); installed `@opencode/plugin` = `2.6.6`; Node from study JSON
  `runtimeVersions` (`node:sqlite` `DatabaseSync`). Local DB
  `~/.local/share/opencode/opencode.db` opened `readOnly: true` with
  `PRAGMA query_only = ON` and `PRAGMA temp_store = MEMORY` (in-memory temp store was
  required because `GROUP BY` temp b-trees failed under `query_only = ON`).
- **Fixed high-water marks:** `partHighWater = 751382`, `msgHighWater = 193723`
  (DB `max(rowid)` at pre-reg run time).
- **Deterministic double-run + longitudinal reproduction (`cmp` byte-identical):**
  three separate Node processes produced byte-identical stdout JSON — run 1 (first
  Suite B execution) and run 2 (back-to-back, pinned high-waters) and run 3 (several
  minutes later, pinned high-waters via `--part-high-water 751382 --msg-high-water 193723`).
  SHA-256 of all three stdout files:
  `762560485fc183863b58bfba6db08cd5f6e53819b39a30cdeeeae6faf3068f93`.
  Non-deterministic wall-clock CPU ms were excluded from stdout JSON and written to
  stderr only. Exact reproduction from repo root (at `009dae9` or later with the script
  blob unchanged):
  `node scripts/study-snapshot-payload-retention.mjs --part-high-water 751382 --msg-high-water 193723`.

## 1. Verdict summary and pre-registration integrity

The frozen Go rule in `009dae9` (script header §7) required ONE of the 4 pre-registered
causal parameter configs to satisfy all four conditions simultaneously:

- **(a) Synthetic mixed-class (`A-mixed-class`):** candidate `nonreproOverall` and
  `heavyTail` coverage each `>= +5` percentage points (pp) above
  `baselineCov = max(K_cmp equal-byte positional, max(pos-20,60,100,150))`.
- **(b) Suite B real trajectories:** at least 2 distinct valid families among `{F1, F2}`
  meeting the same `>= +5 pp` margin on both metrics (family-pooled demand checks with
  per-session matched budgets).
- **(c) Falsification guards:** on `A-memoryless-null` and `A-stale-signal` overall
  coverage, candidate minus its `K_cmp` equal-byte positional baseline `>= -1 pp`.
- **(d) Invariants green** on all workloads (as evaluated by the script's checks).

| Config (4 pre-registered causal configs) | (a) Mixed gate | (b) F1 deltas (NR / HT vs gate base) | (b) F2 deltas (NR / HT vs gate base) | (c) Guards (null / stale vs K_cmp) | (d) Script flag | Frozen pass |
|---|---|---|---|---|---|---|
| `repro-split(8, 120)` | FAIL (−16.25 / −32.50 pp) | FAIL (−8.06 / −15.97 pp) | FAIL (−7.29 / −14.31 pp) | PASS (0.00 / 0.00 pp) | false* | **NO** |
| `repro-split(20, 240)` | FAIL (−16.67 / −33.33 pp) | FAIL (−8.06 / −15.28 pp) | FAIL (−4.10 / −7.08 pp) | PASS (0.00 / 0.00 pp) | false* | **NO** |
| `repro-split-touch(8, 120)` | FAIL (−16.25 / −32.50 pp) | FAIL (−5.49 / −10.83 pp) | **Partial: F2 NR +2.57 pp (< +5), HT +5.42 pp → FAIL** | PASS (0.00 / 0.00 pp) | false* | **NO** |
| `repro-split-touch(20, 240)` | FAIL (−16.67 / −33.33 pp) | FAIL (−8.06 / −15.28 pp) | FAIL (−3.54 / −5.97 pp) | PASS (0.00 / 0.00 pp) | false* | **NO** |

Two pre-registered design/harness facts must be reported openly rather than smoothed
over (neither is used to retroactively change the frozen verdict):

1. **Over-strict frozen gate baseline (our pre-registration specification mistake, kept
   frozen as run):** we implemented `(and the positional K grid)` from plan §3.6 as
   `max` over `pos-20/60/100/150` coverage. Because positional coverage is monotonically
   increasing in `K`, that `max` always equals `pos-150` — a positional horizon of **150
   message slots** whose mean unaged body budget is **2.37–2.41×** the pos-60 budget
   (e.g., F2 `191.15 KiB` vs `79.29 KiB`). Requiring a pos-60-byte-budget policy to beat
   `pos-150` by another +5 pp is a super-efficiency ceiling, not an equal-byte parity
   test — it conflicts in spirit with plan §3.3's equal-byte headline rule. We do **not**
   relax it retroactively: the frozen verdict stays `NULL`. Plan §3.3's actual equal-byte
   comparison is reported separately below as **post-hoc exploratory analysis (§5)**.
2. **Recall spot-check oracle artifact (`*` `d` flag false on some Suite B runs):**
   `runRecallSpotChecks` asserted on a multi-block recall response that (i) no `"payload
   aged out"` string appears and (ii) the raw `value.slice(0, 40)` substring appears.
   Production `projectMessageText` (`engine/recall.mjs:115`) renders **every block in
   the recalled row** — sibling `tool-call` arguments and other `tool-result` parts in
   the same message, including aged sibling tool-results — and runs `sanitize(...)` on
   text (control/ANSI/XML handling), so raw `value.slice(0,40)` and whole-response
   `includes("payload aged out")` are not per-part oracles. On every failing Suite B run,
   `recallSpot` was exactly `{checks: 4, passed: 3}` while **every 100%-of-step structural
   invariant held** (`monotonic`, `nonToolIdentical`, `identityUntouched`,
   `maxLiveBytesCapRespected` all `true`, envelope cross-check mismatches `0`, 1 MB
   crossing-rate non-increase `true`). Production `recallBlock`
   (`snapshot.mjs:1805-1807`) deterministically renders `aged: true` parts as
   `[payload aged out: original tool result is no longer retained]`, and `npm run test`
   (including existing `recallFromSnapshot` selftests) passes. Crucially, **fixing the
   spot-check oracle can only flip `(d)` from false to true, and conditions `(a)` and
   `(b)` already evaluated false from exact demand-coverage integers independent of
   `recallSpot` — so the frozen `NULL` verdict is mathematically invariant to this
   harness bug.** A temporary diagnostic copy in `/tmp/p2diag.mjs` was used to read
   per-session invariant subfields; the committed script was not edited.

## 2. Method summary (frozen arms, budgets, and proxies)

- **Retained window & baselines:** sliding newest-`500` message window on cleaned
  message lists; `pos-20/60/100/150` call production `ageSnapshotPayloads(list, K)`.
  All candidate arms also enforce a hard per-step unaged UTF-8 body byte cap
  `B_bytes = round(pos-60 mean unaged body bytes)` via greedy first-fit; monotonic
  `everAged` never un-ages a part.
- **Equal-byte positional baseline (`K_cmp`):** for each candidate, smallest integer
  `K ∈ [0, 500]` with `meanUnagedBodyBytes(K) >= candidate mean unaged bytes`, so the
  positional baseline spends **at least** as many bytes as the candidate (candidate
  can never win by outspending it). Computed from an exact slot-age byte histogram
  hard-asserted (`<= 1e-6` bytes error; observed `0`) against simulated production
  `pos-K` runs. Lower bracket `K_cmp - 1` and nearest `K` were reported in JSON; in all
  observed cases `K_cmp - 1` would under-spend the candidate.
- **Classes:** `name === "read"` → disk-refreshable (`read`); all other tool names →
  `nonrepro` (plan §3.3 binary split; edit/write file-linkage caveat noted below).
- **Policy tiers:**
  - `repro-split(K_min, B_nonrepro)`: T1 `slotAge < K_min` newest-first → T2 non-repro
    `slotAge < B_nonrepro` newest-first → T3 all remaining newest-first.
  - `repro-split-touch(K_min, B_nonrepro)`: T1 `slotAge < K_min` → T2 non-repro with
    causal `stepsAgo < B_nonrepro` sorted by `stepsAgo` ascending (ties newer birth) →
    T3 remaining non-repro by `stepsAgo` → T4 remaining newest-first. Causal touches
    come ONLY from `tool-call` input command signatures matching earlier-born
    non-repro command signatures (`birthIndex < i`) — no prose mentions, no future
    demand events. Pre-reg corpus signal prevalence (aggregate-only audit, fixed DB):
    14.71% of 5,621 sampled `bash` calls are exact command repeats of an earlier
    command in the same session (28.66% share their first line's 80-char prefix).
- **Pre-reg smoke fixes made BEFORE commit `009dae9` (all pre-Suite B):** Suite A-only
  smoke runs (`--suite-a-only`) caught (i) an inverted histogram difference array
  (rejected by our own `curveErr` cross-check, fixed to `diff[s+1] += b` with hard
  assertion now `0`), (ii) fractional-mean hard-cap bin-packing underspend addressed
  by the per-candidate `K_cmp` ceiling rule above, and (iii) touch tier starvation in
  `A-mixed-class` reordered to put `stepsAgo` ahead of recency fill. Thresholds and
  parameter grids were frozen in `009dae9` before any Suite B run.

## 3. Corpus and DB aggregate audit (Suite B)

- **Scan window:** fixed rowid span `(partHighWater - 120000, partHighWater]` scanned in
  descending rowid batches (`query_only = ON`, `temp_store = MEMORY`). Note this is a
  **rowid** window (`41,411` part rows present in that span, of which `9,756` are tool
  parts), unlike Penro Part C's newest-200,000 *part-row count* window — do not compare
  raw shares directly without noting window definitions.
- **Tool-name distribution in scan window (aggregate):** `bash` 3,650 (**37.41%** of
  tool parts), `edit` 2,459, `read` 2,350 (**24.09%**), `grep` 560, `todowrite` 232,
  `write` 184, `compress` 103, `task` 95, `webfetch` 35, `glob` 35, `question` 30,
  `skill` 16, `invalid` 4, `websearch` 2, `dev_framework_status` 1. Frozen classifier
  buckets: `read` = 2,350, `nonrepro` = 7,406 (includes `edit`/`write` results that can
  sometimes be re-read from disk — conservative binary split per plan §3.3; only
  `bash`/`shell` are strictly non-refreshable by a plain file read, so `nonrepro` class
  is broader than pure command outputs).
- **Empirical repeat-`read` distinct-message gaps in window** (hashed `filePath` keys in
  memory, never printed): `n = 1,808` gaps; `p10 = 1, p25 = 2, p50 = 10, p75 = 67,
  p90 = 186, p95 = 334`; share `> 60` = **26.99%**. Short-lag proxy lags drew from
  empirical gaps in `1..60` (`n = 1,320` pool); heavy-tail lags uniform `60..300`.
- **Session pool & families:** of 10 candidate sessions (`>= 250` completed tool calls
  in scan window), **7 met eligibility** (`>= 300` cleaned messages, `>= 60` unique
  `bash` needles with headroom, `>= 25` unique `read` needles). F1 = top 3 by `bash`
  share; F2 = top 3 by `read` share among sessions disjoint from F1 (both valid at 3
  sessions each; opaque 16-hex SHA-256 prefixes of session IDs shown as fingerprints
  only — never raw session IDs, paths, or needles):

| Opaque label | Cleaned messages `N` | `bash` tools | `read` tools | `bash` share | `read` share | Unique bash needles (eligible) | Unique read needles (eligible) | Per-session `B_bytes` (B of pos-60 mean unaged bytes) |
|---|---|---|---|---|---|---|---|---|
| F1-S0 (`36547544df89fee6`) | 1,069 | 645 | 111 | 59.83% | 10.30% | 137 | 83 | 57,149 B (55.81 KiB) |
| F1-S1 (`c298cb2df0f5fcc1`) | 733 | 310 | 139 | 46.76% | 20.97% | 123 | 41 | 79,711 B (77.84 KiB) |
| F1-S2 (`d32e812c45ec741d`) | 1,063 | 362 | 216 | 39.35% | 23.48% | 84 | 95 | 62,136 B (60.68 KiB) |
| F2-S0 (`1eecfd520f7d7235`) | 1,549 | 466 | 408 | 34.72% | 30.40% | 126 | 148 | 82,766 B (80.83 KiB) |
| F2-S1 (`4a8d15cc8fbabbc6`) | 2,334 | 650 | 560 | 31.00% | 26.70% | 141 | 140 | 75,455 B (73.69 KiB) |
| F2-S2 (`6cb0db59a9dddfb3`) | 965 | 252 | 228 | 28.87% | 26.12% | 90 | 65 | 85,364 B (83.36 KiB) |

## 4. Full observed arm tables

Rates shown as `pct% (hits/checks)`. KiB = `meanUnagedBodyBytes / 1024` (mean over steps
for Suite A and mean of per-session means for Suite B). `↳ matched pos` immediately
below a candidate is that candidate's own equal-byte positional baseline (`K_cmp`
chosen per session so positional mean unaged bytes `>=` candidate's mean).

### 4.1 Suite A — Part B regimes re-run (homogeneous all-`bash` targets; 2,400 slots)

`B_bytes` (pos-60 mean unaged bytes) = `12,108 B` (11.82 KiB) on all three. On these
all-`bash` workloads every candidate's selection reduces to pure recency fill under
the hard byte cap (no `read` class, and Part B uses prose mentions rather than
`tool-call` command re-runs so the touch arm sees 0 causal touches). All four
pre-registered candidates produced **identical** outputs on each regime — collapsing
to exact recency fill of `K_cmp = 55` (`10.85 KiB` mean, equal to `pos-55` byte-for-byte
in coverage — hence `0.00 pp` regression vs equal-byte positional on all three). They
spend less than `pos-60` (`11.82 KiB` vs `10.85 KiB`) because the hard per-step cap of
`round(11.85 × bodyBytes)` fits 11 whole ~1,020 B bodies rather than a fractional
11.85-body average (and `pos-55` matches that exact mean byte spend).

| Regime / arm | Mean KiB | Overall NR coverage | Mentioned | Cold-unmentioned |
|---|---|---|---|---|
| **A-maintained** `pos-20` | 3.97 | 0.83% (4/480) | 0% (0/111) | 1.08% (4/369) |
| **A-maintained** `pos-60` | 11.82 | 6.88% (33/480) | 2.70% (3/111) | 8.13% (30/369) |
| **A-maintained** `pos-100` | 19.54 | 18.75% (90/480) | 27.03% (30/111) | 16.26% (60/369) |
| **A-maintained** `pos-150` | 29.00 | 36.67% (176/480) | 56.76% (63/111) | 30.62% (113/369) |
| **A-maintained** all 4 candidates = matched `pos-55` | 10.85 | 5.42% (26/480) | 1.80% (2/111) | 6.50% (24/369) |
| **A-stale-signal** `pos-20` | 3.97 | 0.83% (4/480) | 0% (0/120) | 1.11% (4/360) |
| **A-stale-signal** `pos-60` | 11.82 | 4.79% (23/480) | 0% (0/120) | 6.39% (23/360) |
| **A-stale-signal** `pos-100` | 19.54 | 9.17% (44/480) | 0% (0/120) | 12.22% (44/360) |
| **A-stale-signal** `pos-150` | 29.00 | 20.00% (96/480) | 0% (0/120) | 26.67% (96/360) |
| **A-stale-signal** all 4 candidates = matched `pos-55` | 10.85 | 4.58% (22/480) | 0% (0/120) | 6.11% (22/360) |
| **A-memoryless-null** `pos-20` | 3.97 | 0.83% (4/480) | 0% (0/356) | 3.23% (4/124) |
| **A-memoryless-null** `pos-60` | 11.82 | 11.88% (57/480) | 10.11% (36/356) | 16.94% (21/124) |
| **A-memoryless-null** `pos-100` | 19.54 | 27.50% (132/480) | 25.56% (91/356) | 33.06% (41/124) |
| **A-memoryless-null** `pos-150` | 29.00 | 42.50% (204/480) | 40.17% (143/356) | 49.19% (61/124) |
| **A-memoryless-null** all 4 candidates = matched `pos-55` | 10.85 | 10.42% (50/480) | 8.43% (30/356) | 16.13% (20/124) |

`pos-20/60/100` figures reproduce Penro Part B's published coverage numbers exactly
(`0.83% / 6.88% / 18.75%` on maintained; `0.83% / 4.79% / 9.17%` on stale-signal;
`0.83% / 11.88% / 27.50%` on memoryless null — `57/480` is exactly `11.875%`, which
this study's rounding renders `11.88%` while Part B's document table printed
`11.87%`; integer hits/checks `57/480` are authoritative here).

### 4.2 Suite A — `A-mixed-class` (interleaved `bash`/`read`; 2,400 slots)

Synthetic parameters: 320 `bash` bodies (mean `1,571.7 B`) and 280 `read` bodies (mean
`776.6 B`) interleaved at `birth = c*4 + 2`; 30% of `bash` items receive 2–4 scripted
`tool-call` command re-runs (touch source explicitly **synthetic-oracle-bounded**).
`B_bytes` = `17,794 B` (`17.38 KiB`). `nonrepro` = 480 exact-tag `bash` demands (240
short-lag 5–34 slots + 240 heavy-tail 60–300 slots). Non-causal diagnostic
`oracle-future` achieved `75.00% (360/480)` `nonrepro`, `50.00% (120/240)` heavy-tail,
`83.33%` read control (ineligible for gate).

| Arm | Mean KiB | Nonrepro target | Heavy tail 60–300 | Read control | Uniform cold |
|---|---|---|---|---|---|
| `pos-20` | 5.84 | 26.88% (129/480) | 0% (0/240) | 9.17% (11/120) | 0% (0/120) |
| `pos-60` | 17.38 | 50.00% (240/480) | 0% (0/240) | 31.67% (38/120) | 5.83% (7/120) |
| `pos-100` | 28.69 | 56.88% (273/480) | 13.75% (33/240) | 46.67% (56/120) | 15.83% (19/120) |
| `pos-150` | 42.52 | 69.17% (332/480) | 38.33% (92/240) | 80.00% (96/120) | 29.17% (35/120) |
| `repro-split(8, 120)` | 16.55 | 52.92% (254/480) | 5.83% (14/240) | 1.67% (2/120) | 11.67% (14/120) |
| ↳ matched pos `K_cmp=58` (mean `17,208 B`) | 16.81 | 50.00% (240/480) | 0% (0/240) | 30.00% (36/120) | 5.83% (7/120) |
| `repro-split(20, 240)` | 16.53 | 52.50% (252/480) | 5.00% (12/240) | 9.17% (11/120) | 9.17% (11/120) |
| ↳ matched pos `K_cmp=58` | 16.81 | 50.00% (240/480) | 0% (0/240) | 30.00% (36/120) | 5.83% (7/120) |
| `repro-split-touch(8, 120)` | 16.55 | 52.92% (254/480) | 5.83% (14/240) | 1.67% (2/120) | 11.67% (14/120) |
| ↳ matched pos `K_cmp=58` | 16.81 | 50.00% (240/480) | 0% (0/240) | 30.00% (36/120) | 5.83% (7/120) |
| `repro-split-touch(20, 240)` | 16.53 | 52.50% (252/480) | 5.00% (12/240) | 9.17% (11/120) | 9.17% (11/120) |
| ↳ matched pos `K_cmp=58` | 16.81 | 50.00% (240/480) | 0% (0/240) | 30.00% (36/120) | 5.83% (7/120) |

Versus equal-byte `pos-58` (which spends slightly *more* mean bytes: 16.81 vs 16.55
KiB), candidates gain **+2.50 to +2.92 pp** on `nonrepro` and **+5.00 to +5.83 pp** on
heavy tail (from 0/240 → 12–14/240), while `read` control drops sharply from 30.00% to
1.67–9.17% and uniform cold rises from 5.83% to 9.17–11.67% (an artifact of `nonrepro`
priority protecting `bash` bodies that cold uniform draws then sample from). Gate (a)
asked for +5 pp on BOTH `nonrepro` overall and heavy tail vs `max(posMatch, pos-150)`
(`69.17% / 38.33%`), so all four fail gate (a) decisively.

### 4.3 Suite B — Family F1 (bash-heavy real sessions, pooled across 3 sessions)

Three proxy demand oracles per session: non-repro short-lag (720 checks pooled) +
heavy-tail 60–300 (720 checks) = 1,440 `nonrepro` checks; `read` control 200/session
(600 pooled); uniform cold `bash` 120/session (360 pooled). Non-causal `oracle-future`
upper bound (not shown for read/cold; nonrepro `88.33% (1272/1440)`, heavy-tail
`76.81% (553/720)`) is diagnostic only and never gate-eligible.

| Arm | Mean KiB | Nonrepro target | Heavy tail 60–300 | Read control | Uniform cold |
|---|---|---|---|---|---|
| `pos-20` | 21.90 | 38.54% (555/1440) | 0.00% (0/720) | 8.00% (48/600) | 0.00% (0/360) |
| `pos-60` | 64.78 | 49.72% (716/1440) | 0.00% (0/720) | 29.33% (176/600) | 6.67% (24/360) |
| `pos-100` | 105.43 | 59.10% (851/1440) | 18.19% (131/720) | 51.50% (309/600) | 16.39% (59/360) |
| `pos-150` | 153.89 | 68.82% (991/1440) | 37.64% (271/720) | 75.50% (453/600) | 26.11% (94/360) |
| `repro-split(8, 120)` | 61.19 | 60.76% (875/1440) | 21.67% (156/720) | 18.17% (109/600) | 16.39% (59/360) |
| ↳ matched pos `K_cmp` per sess `58/55/58` | 61.46 | 49.38% (711/1440) | 0.00% (0/720) | 27.33% (164/600) | 6.11% (22/360) |
| `repro-split(20, 240)` | 61.42 | 60.76% (875/1440) | 22.36% (161/720) | 13.17% (79/600) | 15.00% (54/360) |
| ↳ matched pos `K_cmp` per sess `58/56/58` | 61.87 | 49.38% (711/1440) | 0.00% (0/720) | 27.33% (164/600) | 6.11% (22/360) |
| `repro-split-touch(8, 120)` | 61.12 | 63.33% (912/1440) | 26.81% (193/720) | 7.00% (42/600) | 19.17% (69/360) |
| ↳ matched pos `K_cmp` per sess `58/55/58` | 61.46 | 49.38% (711/1440) | 0.00% (0/720) | 27.33% (164/600) | 6.11% (22/360) |
| `repro-split-touch(20, 240)` | 61.42 | 60.76% (875/1440) | 22.36% (161/720) | 13.17% (79/600) | 15.00% (54/360) |
| ↳ matched pos `K_cmp` per sess `58/56/58` | 61.87 | 49.38% (711/1440) | 0.00% (0/720) | 27.33% (164/600) | 6.11% (22/360) |

### 4.4 Suite B — Family F2 (`read`-heavier real sessions, pooled across 3 sessions)

`pos-20/60/100/150` and candidate checks are pooled over the same 3 sessions
(`1,440` nonrepro, `720` heavy-tail, `600` read control, `360` uniform cold checks).
Non-causal `oracle-future` upper bound: `nonrepro 97.92% (1410/1440)`, `heavyTail
95.83% (690/720)` — diagnostic only.

| Arm | Mean KiB | Nonrepro target | Heavy tail 60–300 | Read control | Uniform cold |
|---|---|---|---|---|---|
| `pos-20` | 26.71 | 37.99% (547/1440) | 0.00% (0/720) | 7.67% (46/600) | 0.00% (0/360) |
| `pos-60` | 79.29 | 49.65% (715/1440) | 0.00% (0/720) | 25.67% (154/600) | 5.56% (20/360) |
| `pos-100` | 129.86 | 57.57% (829/1440) | 15.14% (109/720) | 49.00% (294/600) | 12.22% (44/360) |
| `pos-150` | 191.15 | 68.75% (990/1440) | 37.50% (270/720) | 76.67% (460/600) | 20.56% (74/360) |
| `repro-split(8, 120)` | 75.61 | 61.46% (885/1440) | 23.19% (167/720) | 20.50% (123/600) | 15.83% (57/360) |
| ↳ matched pos `K_cmp` per sess `57/58/58` | 76.28 | 49.38% (711/1440) | 0.00% (0/720) | 24.67% (148/600) | 4.72% (17/360) |
| `repro-split(20, 240)` | 75.20 | 64.65% (931/1440) | 30.42% (219/720) | 17.67% (106/600) | 18.06% (65/360) |
| ↳ matched pos `K_cmp` per sess `57/57/57` | 75.43 | 49.38% (711/1440) | 0.00% (0/720) | 24.33% (146/600) | 4.17% (15/360) |
| `repro-split-touch(8, 120)` | 75.19 | **71.32% (1027/1440)** | **42.92% (309/720)** | 11.00% (66/600) | 26.94% (97/360) |
| ↳ matched pos `K_cmp` per sess `57/58/57` | 75.84 | 49.38% (711/1440) | 0.00% (0/720) | 24.50% (147/600) | 4.44% (16/360) |
| `repro-split-touch(20, 240)` | 75.18 | 65.21% (939/1440) | 31.53% (227/720) | 17.33% (104/600) | 18.33% (66/360) |
| ↳ matched pos `K_cmp` per sess `57/57/57` | 75.43 | 49.38% (711/1440) | 0.00% (0/720) | 24.33% (146/600) | 4.17% (15/360) |

## 5. Post-hoc exploratory observations (NOT pre-registered PASS evidence)

Everything in this section is **post-hoc interpretation after seeing Suite B results**.
It does not override `NULL` and cannot justify a runtime flag without a fresh,
separately pre-registered study.

1. **Against true equal-byte positional retention (`K_cmp`, which spends ≥ candidate
   mean bytes on every session), the class-aware arms DO reallocate budget effectively
   on real trajectories.** Versus `posMatch` (and using exact integer ratios):
   - On F1: `nonrepro` rises from `49.38%` (`711/1440`) to `60.76–63.33%`
     (**+11.39 to +13.96 pp**) and heavy-tail rises from `0.00%` to `21.67–26.81%`
     (**+21.67 to +26.81 pp**) — while spending slightly **fewer** mean KiB than the
     positional baseline (`61.12–61.42` vs `61.46–61.87` KiB).
   - On F2: `nonrepro` rises from `49.38%` (`711/1440`) to `61.46–71.32%`
     (**+12.08 to +21.94 pp**) and heavy-tail from `0.00%` to `23.19–42.92%`
     (**+23.19 to +42.92 pp**) — again spending slightly less mean KiB than the matched
     positional baseline (`75.18–75.61` vs `75.43–76.28` KiB).
2. **Standout cell — `repro-split-touch(8, 120)` on F2 also beats the 2.5×-byte
   `pos-150` ceiling on both metrics.** At `75.19 KiB` mean unaged body budget it
   reaches `71.32%` `nonrepro` and `42.92%` heavy-tail vs `pos-150`'s `68.75%` and
   `37.50%` at `191.15 KiB` (**2.54×** its mean unaged bytes), and vs `pos-60` at
   `79.29 KiB` (candidate spends **5.2% fewer** mean KiB than `pos-60` while beating it
   by **+21.67 pp** on `nonrepro` and **+42.92 pp** on heavy tail). On the frozen gate
   this cell still failed because its `nonrepro` delta over `pos-150` was `+2.57 pp`
   (< the +5.00 pp gate) and F1 failed (`-5.49 / -10.83 pp`).
   Mechanistically, `pos-60` and `posMatch` both have `0.00%` heavy-tail coverage on
   real lags 60–300 slots because positional recency drops bash bodies past slot 60;
   class-prioritized retention keeps selected bash bodies alive across that span by
   spending less on `read` bodies.
3. **The cost is paid by `read` exact-body availability (a real trade-off, not a free
   lunch).** F2 `repro-split-touch(8,120)` `read` control drops to `11.00%` vs `24.50%`
   `posMatch` and `25.67%` `pos-60`; on F1 it drops to `7.00%` vs `27.33%` `posMatch`.
   This is consistent with the hypothesis that `read` bodies are often refreshable
   from disk — **but** our exact-body oracle does not prove that a fresh disk read
   suffices in a live model loop (file could have changed, or model may `vcc_recall`
   instead of re-reading). The uniform cold cohort actually improved for these arms
   because more retained bodies are `bash` bodies.
4. **Causal command touches helped on real traces but not in our synthetic mixed-class.**
   On F2, `repro-split-touch(8,120)` beat plain `repro-split(8,120)` by `+9.86 pp` NR
   (`71.32%` vs `61.46%`) and `+19.73 pp` heavy-tail (`42.92%` vs `23.19%`). In
   `A-mixed-class` the touch and non-touch arms produced identical coverage — our
   scripted touch chains did not change selected sets enough to separate. Touches on
   F2 derive from real historical `tool-call` command re-runs only (not prose mentions,
   not future demand), though exact full-command repeats are only ~14.7% of bash calls.

### Proxy and interpretation caveats (mandatory context for all numbers above)

- **Proxy tag-needle demand ≠ real `vcc_recall` demand.** All three Suite B oracles
  (non-repro unique-substring needles, `read` unique-substring control, uniform cold
  `bash`) and all Suite A exact-tag schedules are scheduled proxies on historical
  traces where actual `vcc_recall` calls were not observable. They measure **snapshot
  body recoverability** (offline L0/L1 reachability), not model end-task accuracy,
  billed token cost, or cache-hit behavior. Non-reproducible lags were deliberately
  enriched toward the tail (50% of `nonrepro` checks at lag 60–300 by design), so
  `nonrepro` percentages are a synthetic mixture, not natural reuse-rate estimates.
- **Substitution by a fresh tool call is unmeasured here.** A fresh `read` of an
  unchanged file on disk or a re-run of `bash` can replace an aged snapshot body in a
  real session; conversely a changed file or one-off test/build log cannot. Exact-body
  retention credit for `read` is conservative about reuse (a newer `read` never counts
  as recovering the *old* body), which penalizes policies that age `read` bodies under
  a live model that simply re-reads files.
- **Non-repro class is wider than strictly non-reproducible outputs** (`edit`/`write`
  results are included in `nonrepro`; only `bash`/`shell` are unambiguously non-file).

## 6. Invariants and storage/CPU perf sanity (plan §3.5–3.6)

- **100%-of-step structural invariants — ALL PASS on every candidate config and every
  workload (Suite A and Suite B), oracle included:**
  - I1 monotonic aging (once `aged: true` in step `i-1` and still in window, stays
    `aged: true` and `result: null` in step `i`): `true` everywhere.
  - I2 non-`tool-result` parts untouched (reference-identical to original window parts
    and `pos-60` parts); only `result`/`aged` on live `tool-result` parts differ: `true`
    everywhere.
  - I3 exact envelope byte accounting (`snapshotWriteBytes({version:2, messages:stored})`
    semantics, verified against direct `snapshotWriteBytes` on first, last, and every
    97th step with **0 mismatches**): `> 1,000,000`-byte (`MAX_SNAPSHOT_WRITE_BYTES`)
    crossing rate non-increasing vs `pos-60` **everywhere**
    (`envelopeCrossingNonIncreaseVsPos60` / `envelopeCrossingNonIncreaseAllSessions`
    true for all four configs on all workloads, and `invariants.pass` for I3 true
    independently of the recall oracle). On Suite A both candidate and `pos-60` cross
    `1 MB` at rate `0` (candidate p95 ~89–127 KB). On Suite B `maxCrossRateOver1MB`
    across the family's sessions was `0` for F1 and `0.154242` for F2 on every causal
    candidate arm.
  - I4 row count, order, `vccSeq` values and `id` identity identical to `pos-60` on every
    step: `true` everywhere.
  - Hard per-step unaged body byte cap `<= B_bytes`: `true` on every step (maximum
    observed live unaged bytes never exceeded `B_bytes`).
  - Curve/budget cross-check (`curveMaxErr`): `0` bytes on every trace (hard-asserted
    `<= 1e-6`).
  - I5 recall spot-check: `recallSpot.passed/checks` = `4/4` on all Suite A workloads
    and `4/4` or `3/4` on Suite B with the root cause isolated to the multi-block /
    `sanitize` substring oracle described in §1. Production `recallFromSnapshot`
    itself was not modified and passes `npm run test`.
- **Policy CPU refresh cost (measured wall-clock on policy function only, reported from
  stderr, non-deterministic across runs):** on Suite B 500-row real traces, average of
  per-trace policy-only mean CPU was **0.156–0.167 ms/refresh** with worst per-trace p95
  **0.234–0.257 ms** across the 4 causal configs (Suite A: mean `0.045–0.047 ms`, max
  trace p95 `0.070–0.095 ms`). Total study wall time was ~60 s per full run. Retention
  policy CPU is negligible relative to context-hook work (O(retained rows), well within
  §3.6 linear-overhead expectation).

## 7. Decision and what (if anything) comes next

- **Decision now:** follow the frozen pre-registered **`NULL`** outcome — keep
  `snapshotFullPayloadMessages: 60` and positional `ageSnapshotPayloads` unchanged, add
  **no** config key, no `configHash` change, no default change, and no runtime policy
  code. The pre-registered study script `scripts/study-snapshot-payload-retention.mjs`
  stays committed as the reproducible evidence harness (pinned high-water command in
  header/§top reproduces byte-identical JSON).
- **Only if the owner wants to pursue the post-hoc equal-byte signal later** (separate
  plan + approval, NOT authorized here): a fresh pre-registered offline study would
  (1) set `baselineCov` strictly to **equal-byte** `pos` (`K_cmp` and/or nearest-byte K
  bracket), explicitly reporting — rather than requiring beating — `pos-150` as a
  budget-scaled reference; (2) fix the recall spot-check oracle to test the specific
  `(vccSeq, partIndex)` block (or single-block projection) rather than whole-message
  substrings; (3) pre-register explicit `read`-control and cold-regression bounds so a
  win cannot silently over-extract from `read`; (4) pre-register a non-degenerate
  parameter grid on `B_nonrepro` / touch windows and address hard-cap integer-packing
  slack; and (5) only after offline gates pass and explicit owner approval, consider an
  unconfounded live OpenCode pilot (disk refresh of target files denied/deleted per
  `tool-payload-horizon-verdict.md` protocol) comparing L0/L1 byte recovery, `vcc_recall`
  call counts, cache-adjusted token cost, and fabrication rate as three separate metrics.

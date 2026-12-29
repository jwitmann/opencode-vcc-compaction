# Phase 2b replication verdict: `PARK_PHASE_2` — payload retention parked

**Status:** Executed offline replication study (2026-12-29), frozen pre-registered
outcome **`PARK_PHASE_2`** — **Phase 2 is now formally parked per the pre-registered
rule and the owner's stop condition** ("when all is exhausted, if it doesn't pan out,
then it can be parked"). **Zero product/runtime/config changes:** positional
`ageSnapshotPayloads` with `snapshotFullPayloadMessages: 60` (and `maxMessages` 500)
remains unchanged, no policy knob or `configHash` change was added, no release cut,
no live model sessions run. Prior Phase 2 verdict
(`snapshot-payload-retention-verdict.md`) is left byte-untouched.

## 1. Provenance, pre-registration, and determinism

- **Branch:** `feat/search-afterseq-paging` (single consolidated feature branch off
  `main` `425d988`; Phase 1 commit `b6cad55`, Phase 2 pre-reg `009dae9` and verdict
  `bfb5019`).
- **Pre-registration commit (before any Suite B execution):** `8f89d3e0705825334f232c7794149b6cf65fb4d4`,
  `test: pre-register payload retention replication study`, committed at
  `2026-12-29T19:12:41+07:00`. Harness: `scripts/study-payload-retention-replication.mjs`.
- **Frozen-script integrity:** after Suite B completed, `git diff --exit-code 8f89d3e
  -- scripts/study-payload-retention-replication.mjs` confirmed the tracked script is
  **byte-identical** to the pre-registration commit.
- **Versions:** Node `v24.22.3`, `@opencode/plugin` `2.6.6`, OpenCode CLI `v2.6.7`
  (metadata only; no model calls).
- **Byte-identical double-run proof:** two separate Node processes — an unpinned first
  run and a later run pinned to `--part-high-water 751382 --msg-high-water 193723` —
  produced identical canonical stdout JSON (`cmp` clean). Canonical JSON SHA-256:
  `163a31e2c077fd0b2434eb01acf46e5506a604f08edc1be2cf5f4409f77bd0ca` (~182 KB class).
  Non-deterministic policy CPU timings are emitted to stderr only.
- **Read-only / privacy boundary:** local OpenCode SQLite DB opened `readOnly: true`
  with `PRAGMA query_only = ON` and `temp_store = MEMORY`; per-session reads used
  `part_session_idx`. No message text, command bodies, file paths, or raw session IDs
  appear in output; split hashes and session ordinals (`D-S0..D-S6`, `V-S7..V-S12`)
  only. Throwaway post-run diagnostics were run from a modified copy in `/tmp` only
  (never altering the repo script or thresholds) to explain the gate result.

## 2. What Phase 2b changed relative to Phase 2 (all frozen before Suite B)

Phase 2's frozen NULL had two weaknesses diagnosed in
`snapshot-payload-retention-verdict.md`: a gate baseline `max(pos-20/60/100/150)` that
always equalled `pos-150` (~2.4× pos-60 bytes), and a naive recall spot-check
substring oracle. Phase 2b fixed the measurement and added realistic replay oracles:

1. **Pure equal-byte positional baseline (`posMatch`):** for each candidate and each
   session, `K_cmp` is the smallest integer `K` whose positional mean unaged body
   bytes `meanUnagedBodyBytes(K) >= candidate's own mean unaged body bytes`. `pos-20 /
   60 / 100 / 150` grids are reported as context only and **never** used as a pass bar.
   `posMatch` summaries are computed by running the real production
   `ageSnapshotPayloads` over the retained base lists.
2. **Fixed per-part recall spot oracle (I5):** recall expectations compare against
   `projectMessageText(snapshotMessageToRecall(...))` of the specific retained row,
   checking per-part recovery for unaged parts and aged markers for aged parts rather
   than testing raw `slice(0,40)` or whole-response `"payload aged out"` absence.
3. **Realistic natural demand oracles** (in addition to controlled 60–300-slot-lag
   needles):
   - **Primary target `nrNaturalUserTurnBash` (R3):** at real historical user-turn
     boundaries in the replayed session, ask for exact prior `bash` bodies born
     before that turn (what a user asking to revisit earlier command output needs).
   - **Natural repeat-`read` oracle** (`natReadRepeatPct`): demand for an earlier
     `read` body when a later `read` call targets the same file path.
   - **Natural command-rerun oracle** (`natCmdRerunPct`): demand for an earlier
     `bash` body whose exact command string is re-run later (causal touch signal:
     exact `bash` command string equality, measured at 14.71% of sampled `bash`
     calls — precise, not noisy).
   - **Controlled heavy-tail cohort:** 60–300 message-slot-lag `bash` needles.
4. **Production retention parity verification:** on real full-prefix host trajectories
   `D-S0` (1,069 steps) and `V-S7` (733 steps), production `retainSnapshotMessages`
   and the positional `ageSnapshotPayloads` slice simulator produced **0 live/aged
   tool-part mismatches** (earlier confusion comparing dynamically allocated
   `vccSeq` numbers instead of per-part aged flags was test-harness-only and fixed
   before pre-registration).
5. **Discovery/Validation split with single-shot selection:** 13 eligible real
   sessions (≥200 tool parts, stratified into high `bashShare ≥0.45` (2), mid `0.30–0.45`
   (5), low `<0.30` (6); all 13 under the 16 hash-cap) were hash-split **7 Discovery /
   6 Validation**. Up to one winner could be chosen **only from Discovery**; Validation
   was evaluated once and is labeled transparency-only (`validationConfirmation: null`
   whenever Discovery selects no winner).
6. **Frozen 12-config grid and gates:**
   - `repro-split` and `repro-split-touch` with `K_min ∈ {8, 16}` (recency tail
     reserved for every tool class) and `B_nonrepro ∈ {120, 180, 240}` (byte cap in KB
     for the non-reproducible pool — the six `touch` configs with the same `(K_min)`
     but different `B_nonrepro` are distinct pre-registered arms, though on this data
     their outputs tied because the causal-touch pool saturated below the byte cap).
   - **Qualify on Discovery iff ALL hold:** (a) R3 delta vs `posMatch` ≥ **+5pp**;
     (b) heavy-tail delta vs `posMatch` ≥ **+5pp**; (c) `read`-control delta vs
     `posMatch` ≥ **−15pp** (read-degradation guard); (d) every retained-step
     invariant passes **and** the candidate's per-step serialized envelope
     `>1,000,000`-byte crossing rate (`MAX_SNAPSHOT_WRITE_BYTES` warn tripwire) is
     `<= pos-60`'s crossing rate on **every** Discovery session; plus synthetic
     stale-signal and memoryless-null drops ≤ 1pp (guards passed for all 12:
     `deltaPp = 0`, `K_cmp = 55`).

## 3. Corpus profile: what natural replay demand actually looks like

- Window scan: 89,550 `part` rows → 26 distinct sessions → 19 with >200 tool parts →
  13 eligible after ≥200-tool and body-criteria filters. Tool counts in window:
  `bash` 6,559, `read` 5,659, `edit` 4,607, `grep` 2,243.
- Natural `read`-to-`read` repeat distance (same path, message-position gap;
  `n = 4,302` pairs in the scanned pool): **p25 = 2, p50 = 6, p75 = 47, p90 = 155,
  p95 = 291** message positions. Half of natural `read` repeats recur inside 6
  messages — deep inside positional 60 — while roughly a quarter fall past 47 and
  10% past 155 positions. This explains why positional recency already serves
  natural `read` well (~28–30% exact-body coverage at `pos-60` vs `0%` for 60–300-lag
  `bash` needles) and why trading `read` bytes away has a visible cost.
- Positional `pos-60` baselines on Discovery (mean **94.50 KiB** unaged body bytes):
  natural user-turn `bash` body coverage **47.85%** (411/859), controlled 60–300
  heavy tail **0%** (0/1,680), `read` control **28.57%**, natural read repeat
  **31.19%**, natural command re-run **45.79%**. On Validation (`pos-60` mean
  **88.44 KiB**): **50.26%** R3 (384/764), **0%** heavy tail, **30.17%** `read`
  control. Widening pure positional retention to `pos-100` (Discovery mean
  **155.29 KiB**) lifts R3 to **79.98%** and heavy tail to **15.83%** — useful context
  showing how far class-aware reallocation closes a positional-100-sized gap at
  ~pos-60 byte cost.

## 4. Executed Discovery results (all 12 frozen configs)

`split` below abbreviates `repro-split`, `touch` abbreviates `repro-split-touch`.
Cells show `candidate % / equal-byte posMatch %` (deltas vs `posMatch`).

| Config (`K_min`/`B_kb`) | Mean KiB cand / posMatch | Natural user-turn bash (R3) | Heavy tail 60–300 | `read` control | Natural cmd re-run Δpp | Non-neg sessions | `read` guard | Envelope `>1 MB` rate guard |
|---|---|---|---|---|---|---|---|---|
| `split(8/120)` | 89.70 / 90.53 | 83.59 / 45.87 (**+37.72**) | 18.69 / 0 (+18.69) | 22.21 / 27.07 (−4.86) | +18.68 | 7/7 | yes | **no** |
| `split(8/180)` | 89.64 / 90.53 | 83.59 / 45.87 (**+37.72**) | 27.14 / 0 (+27.14) | 15.00 / 27.07 (−12.07) | +24.91 | 7/7 | yes | **no** |
| `split(8/240)` | 89.40 / 90.05 | 83.59 / 45.87 (**+37.72**) | 29.64 / 0 (+29.64) | 13.14 / 26.93 (−13.79) | +27.11 | 7/7 | yes | **no** |
| `split(16/120)` | 89.56 / 90.27 | 80.44 / 45.63 (**+34.81**) | 16.31 / 0 (+16.31) | 23.50 / 26.93 (−3.43) | +16.12 | 7/7 | yes | **no** |
| `split(16/180)` | 89.56 / 90.36 | 80.44 / 45.75 (**+34.69**) | 22.80 / 0 (+22.80) | 17.71 / 27.07 (−9.36) | +19.78 | 7/7 | yes | **no** |
| `split(16/240)` | 89.40 / 89.91 | 80.44 / 45.52 (**+34.92**) | 24.23 / 0 (+24.23) | 16.50 / 26.86 (−10.36) | +21.25 | 7/7 | yes | **no** |
| `touch(8/120)` | 89.36 / 90.05 | 83.12 / 45.87 (**+37.25**) | 30.30 / 0 (+30.30) | 11.71 / 26.93 (−15.21) | +26.37 | 7/7 | **no** | **no** |
| `touch(8/180)` | 89.36 / 90.05 | 83.12 / 45.87 (**+37.25**) | 30.30 / 0 (+30.30) | 11.71 / 26.93 (−15.21) | +26.37 | 7/7 | **no** | **no** |
| `touch(8/240)` | 89.36 / 90.05 | 83.12 / 45.87 (**+37.25**) | 30.30 / 0 (+30.30) | 11.71 / 26.93 (−15.21) | +26.37 | 7/7 | **no** | **no** |
| `touch(16/120)` | 89.41 / 89.91 | 79.74 / 45.52 (**+34.23**) | 24.94 / 0 (+24.94) | 15.93 / 26.86 (−10.93) | +20.88 | 7/7 | yes | **no** |
| `touch(16/180)` | 89.41 / 89.91 | 79.74 / 45.52 (**+34.23**) | 24.94 / 0 (+24.94) | 15.93 / 26.86 (−10.93) | +20.88 | 7/7 | yes | **no** |
| `touch(16/240)` | 89.41 / 89.91 | 79.74 / 45.52 (**+34.23**) | 24.94 / 0 (+24.94) | 15.93 / 26.86 (−10.93) | +20.88 | 7/7 | yes | **no** |

- `posMatch` `K_cmp` per Discovery session ranged **55–58** (vs positional 60), with
  matched mean unaged bytes within ~1% of each candidate's (~89.4–89.7 KiB candidate
  vs ~89.9–90.53 KiB `posMatch`).
- Secondary natural oracles (`split(8/120)`): natural command re-run rose from
  43.96% → 62.64% (**+18.68pp**; range +16.12 to +27.11pp across all 12 configs),
  while natural `read`-repeat dropped from 30.20% → 18.81% (**−11.39pp**).
- `syntheticGuards.pass` was `true` for all 12 (stale-signal and memoryless-null both
  `0.00pp` delta vs equal-byte `pos-55`, `invPass: true`).

### Why all 12 Discovery configs failed to qualify: exactly one envelope check on one session

The per-candidate structured gate output shows:

- **`candInvariantsPass` (monotonic aging, non-tool parts byte-identical, `vccSeq`
  identity untouched, per-step unaged-body byte cap respected, exact incremental
  envelope byte cross-checks, and the fixed I5 recall spot-checks) was `true` for all
  12 configs** on both Discovery and Validation — **zero retention or recall
  invariants failed anywhere**.
- **R3 (+5pp) and heavy-tail (+5pp) gates passed on all 12 configs** by wide margins.
- **`read` guard (−15pp) passed on 10 of 12 configs** (failed only `touch(8/120)`,
  `touch(8/180)`, `touch(8/240)` at −15.21pp — and those three were also identical
  to each other because `B_nonrepro` was never reached).
- **The sole blocker for the 9 otherwise fully passing configs was `envelopeCrossOk:
  false`.** A content-free diagnostic over the identical runs isolated this to a
  **single Discovery session (`discSlot 4`, ordinal `D-S4`)**:
  - `pos-60` envelope `>1,000,000`-byte crossing rate on `D-S4`: **11.5003%** (1 MB =
    1,000,000 decimal bytes = 976.56 KiB).
  - Candidate `split(8/120)` on `D-S4`: median envelope 783.10 KiB, **p95 envelope
    1,083.32 KiB**, max 1,131.63 KiB, **`>1 MB` crossing rate 16.0608%** — higher than
    `pos-60`'s 11.50% (and all 12 candidates failed that session identically on this
    rate check; the other 6 Discovery sessions all passed it).

**Mechanistic interpretation:** the candidates cap **unaged tool-body bytes**, not
**total serialized snapshot envelope bytes**. By holding a protected pool of larger
`bash` bodies outside the recency tail, per-step envelope size variance rises: on
steps where large fresh tool outputs also land in the recency tail, total retained
bytes transiently stack, pushing the serialized envelope over the 1,000,000-byte
`MAX_SNAPSHOT_WRITE_BYTES` warn tripwire on more steps than positional `60`, despite
equal mean unaged body bytes. In production today exceeding 1 MB is a warn-only
tripwire (not a hard write failure), so the functional impact would be extra warn
noise/storage size rather than lost recall — but the pre-registered gate explicitly
forbade any increase in `>1 MB` crossing rate, and that rule stands as written.

## 5. Validation transparency (evaluated once, NOT used for selection)

Per pre-registration, no Discovery winner existed (`selectedWinner: null`,
`validationConfirmation: null`), so **no Validation pass claim is made**. For
completeness, on the 6 untouched Validation sessions every config had
`candInvariantsPass: true`, `envelopeCrossOk: true` (all 6 Validation sessions pass
the envelope rate guard), and 6/6 sessions non-negative on R3:

| Config (`K_min`/`B_kb`) | Mean KiB cand / posMatch | Natural user-turn bash (R3) | Heavy tail 60–300 | `read` control | Natural cmd re-run Δpp | `read` guard | Envelope rate guard |
|---|---|---|---|---|---|---|---|
| `split(8/120)` | 84.13 / 84.72 | 92.80 / 48.30 (**+44.50**) | 24.31 / 0 (+24.31) | 22.17 / 29.00 (−6.83) | +24.28 | yes | yes |
| `split(8/180)` | 84.02 / 84.72 | 92.80 / 48.30 (+44.50) | 32.92 / 0 (+32.92) | 13.58 / 29.00 (−15.42) | +29.22 | **no** | yes |
| `split(8/240)` | 83.91 / 84.39 | 92.80 / 48.17 (+44.63) | 38.47 / 0 (+38.47) | 10.17 / 29.00 (−18.83) | +30.04 | **no** | yes |
| `split(16/120)` | 84.46 / 84.92 | 89.53 / 48.30 (**+41.23**) | 22.71 / 0 (+22.71) | 24.50 / 29.25 (−4.75) | +22.22 | yes | yes |
| `split(16/180)` | 84.35 / 84.92 | 89.53 / 48.30 (**+41.23**) | 30.21 / 0 (+30.21) | 17.58 / 29.25 (−11.67) | +26.75 | yes | yes |
| `split(16/240)` | 84.28 / 84.92 | 89.53 / 48.30 (**+41.23**) | 34.51 / 0 (+34.51) | 14.92 / 29.25 (−14.33) | +27.98 | yes | yes |
| `touch(8/*)` (all 3 tied) | 83.91 / 84.39 | 93.06 / 48.17 (**+44.90**) | 41.04 / 0 (+41.04) | 9.83 / 29.00 (−19.17) | +29.63 | **no** | yes |
| `touch(16/*)` (all 3 tied) | 84.27 / 84.92 | 88.87 / 48.30 (**+40.58**) | 35.97 / 0 (+35.97) | 14.75 / 29.25 (−14.50) | +27.98 | yes | yes |

On held-out sessions the coverage effect **replicated strongly** (and `split(8/120)`
or `split(16/120)` passed `read` and envelope guards on Validation), while the
`read` trade-off persisted (`natReadRepeat` delta for `split(8/120)` on Validation
was −16.48pp, vs +24.28pp on natural command re-runs).

## 6. Verdict and why Phase 2 stops here (parked)

**Frozen script outcome (verbatim fields):**
`{ "studyVerdict": "PARK_PHASE_2", "reason": "exhausted_12_config_grid_no_discovery_qualifier", "selectedWinner": null, "validationConfirmation": null }`.

Under our pre-registered stop rule and the owner's instruction, **Phase 2
(reference-aware snapshot payload retention) is parked**:

1. The 12-config frozen grid is exhausted without a Discovery qualifier — winner
   selection never reached Validation by design.
2. We explicitly **reject post-hoc rescue**: relaxing the `envelopeCrossOk` threshold
   after seeing that it was the single blocker would be gate-fitting on observed
   results. Similarly, cherry-picking a `split(8/120)` winner from the
   `transparency-only` Validation table after `selectedWinner` was already set to
   `null` would violate the split discipline that gave these numbers their meaning.
3. Default behavior is completely untouched: positional `snapshotFullPayloadMessages:
   60`, `snapshotMaxMessages: 500`, production `ageSnapshotPayloads` and
   `retainSnapshotMessages` unchanged. Phase 1 (`vcc_search` `afterSeq` cursor paging,
   commit `b6cad55`) is independent of this decision and remains implemented,
   offline-verified, and ready for its deferred live model check.

### What a genuinely new effort would have to solve (not part of this task — do not start now)

Reopening this topic later should not be a parameter re-sweep. The offline evidence
says class-aware reallocation is good at keeping historical `bash` bodies available
(+34 to +45pp on natural user-turn bash demand at equal bytes, both splits) and the
real obstacle is **transient whole-envelope byte spikes on already-large sessions**
(plus the real `read`-body trade-off). A future, separately pre-registered attempt
would need a different mechanism — a hard per-refresh **total serialized envelope byte
budget** (accounting for current tool parts, reasoning, and text) enforced during
reallocation, evaluated on fresh session data and validated live on whether
re-reading files or losing old `bash` bodies hurts task accuracy. Without both, the
honest state of knowledge is recorded here: **offline promising on target needles,
failed frozen production-envelope gate, parked.**

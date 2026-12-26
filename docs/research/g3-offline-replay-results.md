# Gate G3 — Offline counterfactual replay results (deterministic, 2026-12-26)

Run: `npm run replay:pressure` (`scripts/replay-pressure.mjs`). Pure Node,
no model, no network, no private transcripts — three synthetic deterministic
workload profiles (`tool-dense`, `prose-heavy`, `bursty-fanout`), 300 simulated
steps per arm, fixed simulated trigger at `>= 51,200` estimated request tokens
(80% of a 64,000-token window). Each arm runs its **own** trajectory and
replaces context with `native.messages` at each cut (`compileCompaction`
default `maxTokens: 8192`, `maxTokensRatio: 0`).

## Verbatim script output

```text
Simulated trigger: estimated request tokens >= 51200 (80% of 64000); 300 steps per arm.
```

### tool-dense

| Arm | Cuts | Abstains | Capped | Mean context tok | Mean tail @cut | Mean window @cut | Final verbatim canaries |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B0 positional-6 (keepTokens=0) | 16 | 0 | 11 | 29288 | 4566 | 9470 | 22/300 |
| P2.5k keepTokens=2500 | 16 | 0 | 11 | 29288 | 4566 | 9470 | 22/300 |
| P3.5k keepTokens=3500 | 16 | 0 | 11 | 29288 | 4566 | 9470 | 22/300 |
| P5k keepTokens=5000 | 16 | 0 | 8 | 30305 | 6849 | 11811 | 53/300 |
| P10k keepTokens=10000 (former default) | 18 | 0 | 12 | 32860 | 11415 | 16928 | 37/300 |
| P15k keepTokens=15000 | 21 | 0 | 14 | 34721 | 15981 | 21239 | 29/300 |

### prose-heavy

| Arm | Cuts | Abstains | Capped | Mean context tok | Mean tail @cut | Mean window @cut | Final verbatim canaries |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B0 positional-6 (keepTokens=0) | 10 | 0 | 10 | 29996 | 4318 | 11338 | 42/300 |
| P2.5k keepTokens=2500 | 10 | 0 | 10 | 29914 | 3895 | 10903 | 38/300 |
| P3.5k keepTokens=3500 | 10 | 0 | 10 | 30069 | 4710 | 11736 | 47/300 |
| P5k keepTokens=5000 | 10 | 0 | 10 | 30303 | 5662 | 12895 | 50/300 |
| P10k keepTokens=10000 (former default) | 11 | 0 | 11 | 32717 | 10266 | 17589 | 61/300 |
| P15k keepTokens=15000 | 14 | 0 | 14 | 34833 | 15928 | 23379 | 40/300 |

### bursty-fanout

| Arm | Cuts | Abstains | Capped | Mean context tok | Mean tail @cut | Mean window @cut | Final verbatim canaries |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B0 positional-6 (keepTokens=0) | 24 | 0 | 23 | 30463 | 5789 | 10259 | 16/300 |
| P2.5k keepTokens=2500 | 23 | 0 | 22 | 27842 | 4553 | 9181 | 40/300 |
| P3.5k keepTokens=3500 | 23 | 0 | 22 | 27842 | 4553 | 9181 | 40/300 |
| P5k keepTokens=5000 | 26 | 0 | 13 | 29280 | 6836 | 11270 | 18/300 |
| P10k keepTokens=10000 (former default) | 29 | 0 | 19 | 31167 | 11390 | 16759 | 19/300 |
| P15k keepTokens=15000 | 32 | 0 | 20 | 34743 | 15958 | 21005 | 16/300 |

Invariants proven on every run: every emitted cut passes
`isValidCompactionOutcome` with `keepID` present in input; every cut retains
the newest step's canary verbatim; two full simulation runs serialize
byte-identically; `0` abstains across all 12 arm trajectories.

## Findings (bounded to this deterministic model)

1. **Relative to stock `keepMessages: 6` (B0), `keepTokens: 10000` retains a
   LARGER tail, not a smaller one.** Six positional messages in these
   workloads average ~4.3k–5.8k estimated tail tokens at cut time; a 10,000
   token budget averages ~10.3k–11.4k tail tokens. Consequently mean context
   across steps rises **+2.3% (bursty) to +12.2% (tool-dense)** and cut count
   under a fixed token trigger rises or stays equal (16→18 tool-dense,
   24→29 bursty). `keepTokens` here buys **token-predictable tail size and
   more verbatim recent context**, not prompt-token reduction versus B0.
2. **Monotone tail-budget direction (P5k < P10k < P15k):** mean context
   increases monotonically with tail budget on all three profiles, echoing
   the direction of Brain Phase 5's `keep` 5,000 vs 15,000 comparison — but
   `keepTokens: 5000` itself still sits slightly above B0's mean context on
   `tool-dense` (+3.5%) and `prose-heavy` (+1.0%), and slightly below on
   `bursty-fanout` (−3.9%). Phase 5's −7.88% prompt reduction came from a
   different knob (host native `keep`) on different cohorts; our numbers do
   not reproduce it for plugin `keepTokens` against B0.
3. **Cap pressure tradeoff:** larger tails shrink the compiled prefix per
   cut, which reduced `capped: true` checkpoints on `bursty-fanout` at P5k
   (13/26 capped cuts vs B0 23/24) but `maxTokens: 8192` capping remains
   common across arms. `capped` counts are structural (checkpoint hit cap
   and offloaded to recall pointers), not recall-loss events.

## Limitations (what this does NOT prove)

- Estimator-based tokens (`estimateEntryTokens`), not provider tokenizer or
  cache-billed usage; synthetic streams, not exported real sessions (chosen
  so no private transcripts are needed and anyone can reproduce offline).
- Fixed simulated trigger (80% of 64k), not OpenCode's exact `buffer`
  scheduler internals; `context` TRIM from VCC Brain is not modeled (host
  context events untouched by this plugin by design).
- `Final verbatim canaries` measures only what stayed verbatim in the last
  window — NOT recall accuracy. Lossless `vcc_recall` recovery of canaries
  outside the tail remains to be shown live in Tier A (unrun; needs owner
  approval + `--model`). Cost / `cacheRead` effects are likewise unmeasured.

## Companion observability shipped with this run

`compileCompaction` now returns `tailTokens` (estimated tokens of the
`native.messages` keep tail, `estimateInputTokens` over `tailNodes`), recorded
into cut history (`-1` default for legacy/foreign entries) and rendered in
`/vcc-status` as `, tail <n> tok` when present. Saved-% ratios and session
totals are unchanged (keep tail excluded on both sides).

## Addendum — smaller budget sweep (`2500` and `3500`) for default selection

Added `P2.5k` and `P3.5k` arms to `scripts/replay-pressure.mjs` and re-ran
(6 arms × 3 profiles; full run double-checked byte-identical; 0 abstains).
Tables above are the updated verbatim rows.

Findings:

- `P2.5k` and `P3.5k` **match B0 positional-6 exactly on `tool-dense`**
  (mean context 29,288, tail 4,566, 16 cuts). `pickKeepID`'s backward token
  walk is not a positional floor — small budgets CAN cut below 6 messages —
  but tool-call/result **pair closure** and **turn-boundary snap** pull the
  cut back to the same user boundary on tool-heavy turns.
- **`keepTokens: 2500` is the only swept budget that is never worse than B0
  positional-6 on mean context in any profile:** 29,288 (= B0) tool-dense,
  29,914 vs 29,996 (`−0.3%`) prose-heavy, and 27,842 vs 30,463 (`−8.6%`)
  bursty-fanout, with equal-or-fewer cuts (16/16, 10/10, 23/24) and
  equal-or-fewer capped cuts (11/11, 10/10, 22/23). Still within noise of a
  wash on prose — positional 6 (`keepTokens: 0`) remains the simplest known
  quantity. `keepTokens: 10000` stays clearly heavier than B0 on all three.

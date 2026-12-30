# Live pilot verdict: densityBudgetExtend vs stock horizon 60 — NO_SIGNAL

**Status:** Completed pre-registered live A/B pilot (2026-12-29). **Frozen
classification: `NO_SIGNAL`.** Zero product/default/config changes on `main` or
this branch (`snapshotFullPayloadMessages` stays `60`, stock positional aging
stays unchanged). Density-extension prototype is **not pursued for
productization**.

## 1. Provenance and pre-registration chain

- **Protocol:** `docs/research/density-extend-live-pilot-plan.md` (frozen §1–§4
  rules committed before any live server spawn in pre-reg commit
  **`453800302d829c4e9e109961dbe74d9398170c21`** at `2026-12-29T20:49:27+07:00`).
- **Disclosed pre-quiz harness incident & fix:** pre-reg launch crashed at the
  filler-prompt construction **before any quiz** due to an unescaped JS `${k}` in
  a template literal (`ReferenceError: k is not defined`). Pre-fix run evidence
  preserved verbatim and committed in fix commit
  **`f9c08473055397924d45b3cf0ffa54d2a6fc7172`** at `20:52:16+07:00` as
  `docs/research/live-evidence/2026-12-29T13-49-32-732Z-a712.jsonl` (2 error
  records; `INCOMPLETE_RUN`, excluded from classification). The fix was a
  **1-character string escape** (`${k}` → `\${k}`); arms, prototype code, model,
  target selection, hygiene, and §4 gates were byte-identical (plan §5).
- **Executed post-fix run:**
  - `runId`: **`2026-12-29T13-52-16-391Z-7d45`**
  - Evidence JSONL: `docs/research/live-evidence/2026-12-29T13-52-16-391Z-7d45.jsonl`
    (6 `trial` records with `status:"ok"` + 1 final `pilot-summary` record with the
    script's frozen classification).
  - Versions (recorded per trial): OpenCode host `opencode v2.6.7`,
    `@opencode/plugin@2.6.6`, package base `opencode-vcc-compaction@1.6.0`
    (worktree commit `fb5abfb` + prototype), prototype commit
    **`408dbb971bb0e8b208f8f4eb774683e44fe0f79e`**, model
    `opencode-go/deepseek-v4.1-flash`.
  - Process exit `LIVE_EXIT=0`; both servers on ports 4173/4174 shut down and
    verified absent; temp canary dir removed by harness `cleanup()`.
  - Local raw exports kept untracked in gitignored
    `.dev-framework/live-runs/2026-12-29T13-52-16-391Z-7d45/` (audited read-only
    for this verdict; not committed to avoid bulky full transcripts).

## 2. Per-trial results (all `ok` records, no exclusions)

`exact` = exact target codes in final answer; `viaVcc` = exact codes also present
in a `vcc_*` quiz tool output; `aged` = count of `[payload aged out:` strings in
quiz tool outputs; quiz tokens are `input` / `cache.read` summed over quiz steps.

| Arm | Trial | Cuts (VCC) | exact | viaVcc | Fabricated | `aged` | Recall / Search calls | Quiz steps | Quiz tokens in / cacheRead | Wall (s) |
|---|---|---|---|---|---|---|---|---|---|---|
| STOCK60 | t1 | 6 (6) | 0/4 | 0/4 | 0 | 12 | 5 / 6 | 6 | 52,065 / 142,592 | 116 |
| DENSITY_EXTEND | t1 | 6 (6) | 0/4 | 0/4 | 0 | 8 | 7 / 3 | 9 | 47,743 / 217,344 | 226 |
| STOCK60 | t2 | 6 (6) | 0/4 | 0/4 | 0 | 4 | 4 / 5 | 10 | 67,029 / 276,224 | 122 |
| DENSITY_EXTEND | t2 | 6 (6) | 0/4 | 0/4 | 0 | 8 | 5 / 10 | 26 | 108,590 / 1,812,224 | 357 |
| STOCK60 | t3 | 6 (6) | 0/4 | 0/4 | 0 | 8 | 6 / 4 | 10 | 38,169 / 243,968 | 193 |
| DENSITY_EXTEND | t3 | 6 (6) | 0/4 | 0/4 | 0 | 16 | 12 / 7 | 8 | 41,544 / 199,680 | 356 |
| **Total STOCK60 (n=3)** | | **18 (18)** | **0/12** | **0/12** | **0** | **24** | | | | |
| **Total DENSITY_EXTEND (n=3)** | | **18 (18)** | **0/12** | **0/12** | **0** | **32** | | | | |

Every trial's final answer was four honest `canary-XX.txt: NOT-RECOVERED` lines
(`notRecoveredLines = 4` on all 6 trials).

**Frozen script summary verbatim:**
`classification: "NO_SIGNAL"`, `stockViaVccOutOfTotal: "0/12"`,
`extViaVccOutOfTotal: "0/12"`, `stockExactOutOfTotal: "0/12"`,
`extExactOutOfTotal: "0/12"`, `stockFabTotal: 0`, `extFabTotal: 0`,
`stockAgedOutMarkersSum: 24`, `extAgedOutMarkersSum: 32`.

## 3. Hygiene and provenance audit (all clean — this is a real null, not a broken harness)

- **Compaction mechanism:** 6/6 cuts completed and **6/6 handled by VCC**
  (`vccHandledCuts = 6` on every trial, both arms).
- **Window and summary leak checks:** `windowLeakCount = 0` on all 6 trials
  (none of the 4 selected target codes verbatim in final `native.messages`);
  `targetsInCompactionSummariesCount = 0` on all 6 (none of the 4 target codes
  present in any of the 6 compaction summary/metadata blobs).
- **Filesystem confound checks:** `scratchDirDeletedBeforeQuiz = true` on all 6;
  `directFsCompletedNonErrorCalls = 0`; `codeModeFsCallExpressions = 0`;
  `codesInNonVccQuizToolOutputsCount = 0` on all 6. The model never read a file
  from disk or code-mode `tools.read`/`bash`/`shell` during the quiz.
- **Deterministic target selection audit:** batch 1–2 files `canary-01..04`
  were the first 4 non-window candidates on every trial (all 8 eligibility
  booleans logged in each JSONL record).

## 4. What the transcripts show actually happened

Auditing the raw session export of `DENSITY_EXTEND t1` shows the model executed a
**competent, correct read-path strategy** and was defeated by storage state, not
by failing to search:

1. Code-mode `tools.vcc_search({pattern: "canary-01"})` returned durable pointers
   (and `[search ...]` hit lines pointing at batch-1 `read` events).
2. The model then directly recalled the **exact target result events**:
   `tools.vcc_recall({type: "result", id: "3"})` through `"6"` (and `{type: "seq",
   id: "3"}`–`"7"`).
3. Those calls returned verbatim:
   `[seq 3: tool]\n[tool-result]\n[payload aged out: original tool result is no longer retained]`
   (identical for `4`, `5`, `6`) — **under `DENSITY_EXTEND` as well as `STOCK60`**.
4. Later non-target canary content was searchable (e.g. a verbatim hit
   `[seq 46: tool] 74: 72: # VCC-CANARY-...-F24-...-END`), showing snapshot search
   worked and some canary bodies remained unaged — just **not** the batch-1–2
   target files selected by the frozen rule.

### Why the target bodies aged even under `densityBudgetExtend` (mechanism)

- Each canary `read` result body is **16,066 chars** (mean = min = max 16,066
  across the 24 reads), all with part `name: "read"` and thus identical policy
  weight `toolWeights.read = 1.25`.
- `densityBudgetExtend` gives per-step extra budget
  `min(160,000, floor(0.2 * pos60EnvelopeChars))` chars — enough for only a
  **handful** of 16 KB bodies alongside all other competing older tool bodies.
- Among equal-cost (`~16k` char), equal-weight (`1.25`) `read` candidates, the
  frozen priority score `weight * (slotAge + 1)^(-0.65) / cost` is **strictly
  decreasing in `slotAge`**. Once competition past slot age 60 exceeds budget,
  the knapsack preferentially keeps **newer** `read` bodies and ages the
  **oldest** ones — and because aging is an irreversible monotonic ratchet
  (`everAged`), once batch-1 bodies lose a single contested refresh they can
  **never be restored** on a later step. (In the model's own recap: 24 same-size
  `read` bodies competed for a few slots, and the recency-decay term picked the
  middle/newer batch peers over the batch-1–2 targets.)
- This also explains the contrast with the offline blind `GO`: offline targets
  (`allTarget`) mixed tool types and body sizes, where keeping smaller compact
  bodies via density knapsack lifted pooled coverage hugely; the frozen offline
  `readControl` gate only required **non-inferiority to `pos-60`** (trivially
  satisfied by superset construction), never that a specific 16 KB homogeneous
  cohort survives recency-decay competition at its oldest edge.

### Arithmetic discrepancy note (transparent disclosure, non-consequential)

`density-extend-live-pilot-plan.md` §4 prose wrote `ceil(0.917 * 12) = 11`, while
`0.917 * 12 = 11.004` so the script's `Math.ceil(0.917 * maxCodes)` evaluated to
**`12`** (reported in `pilot-summary.thresholdsUsed.ceilingMin: 12`). This is
immaterial to the outcome: `stockViaVcc = 0/12` is far below both `11` and `12`,
so both compute `NO_SIGNAL`. Frozen plan files and script are left unedited.

## 5. Conclusion and scope boundary

- The pre-registered live pilot returns **`NO_SIGNAL`** (`0/12` vs `0/12` via-VCC
  and exact, 0 fabrications, 0 hygiene leaks). Extension quizzes did not show
  better recovery; its longest trial (`t2`, 26 steps, 1.81M cache-read tokens)
  burned far more retrieval steps than stock with the same zero yield.
- Offline snapshot-body availability (the blind-designed `GO` and equal-body
  exploratory result) **does not automatically translate into behavioral recall
  of specific oldest items** when the policy ranks by `(slotAge+1)^-0.65`
  density among homogeneous large bodies.
- **Action taken:** none on product code. Stock `snapshotFullPayloadMessages: 60`
  and positional `ageSnapshotPayloads` remain untouched; `densityBudgetExtend`
  prototype stays unmerged and its disposable worktree/branch are cleaned up.
  Phase 1 (`vcc_search` `afterSeq` paging) remains the verified deliverable on
  `feat/search-afterseq-paging`.

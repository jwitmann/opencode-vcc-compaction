# Investigation: checkpoint budget/elision body survival and long-horizon recall

**Status:** Offline investigation complete (2026-12-30). **No runtime code,
config defaults, `engine/` sources, or shipped checkpoint formats changed.**
Adds only the standalone read-only analysis script
`scripts/analyze-checkpoint-body-survival.mjs` (committed `6458ffa` after tag
`v1.7.0`) and this report. No live model runs were needed for this step.

## 1. Executive answer

After three live pilots on payload-retention extension (`densityBudgetExtend`)
showed stock `vcc_search`/`vcc_recall` recovery is governed by what VCC's own
**checkpoints** carry rather than by whether standalone `tool-result` rows stay
unaged past 60 message slots, we asked the sharper question: **when and why do
tool bodies drop out of checkpoint compilation — and would observability or
budget levers help?**

Measured on 24 real sessions replayed through VCC's production chained native
replay (`retainSnapshotMessages` → `compileCompaction` at stock defaults →
`native.messages`), following each tool body **by cohort age = number of further
compactions since it first left the verbatim keep tail and entered a compiled
prefix**, there is a sharp **two-stage squeeze**:

1. **Immediately after the first cut that compacts a body (cohort age 0), only
   0.88% of full tool bodies are unreachable.** Snapshot `fullPayloadMessages: 60`
   keeps 61.70% of them recallable, and 37.42% are already full verbatim inline
   in the checkpoint — combined **99.12% reachable**.
2. **One further compaction later (cohort age 1), 59.83% of full tool bodies are
   unreachable** (present verbatim in neither resident checkpoint/window nor
   unaged snapshot). Snapshot backup collapses from **61.70% → 13.60%**, while
   full-inline checkpoint survival drops from **37.42% → 26.58%**.
3. **Two compactions later (cohort age 2), 82.72% are unreachable**, and the rate
   plateaus at **~85%** for older cohorts (leaving ~15% of tool bodies — chiefly
   short outputs within the 256-token excerpt budget and still-carried rows —
   verbatim inline indefinitely).

Both mechanisms contribute, and neither alone explains it: about **65%** of age-1
unreachable observations occur on cuts where the 8192-token cap pass (`capped`)
fired, and **~35% occur on uncapped cuts** (`capped === false`, where cap Phase A
never dropped any row — fixed 256-token head/tail excerpting plus snapshot
60-slot aging still cut them off).

**The lever lesson from a 5-arm budget sweep was counterintuitive and decisive:**
raising `toolResultExcerptTokens` alone under the fixed `maxTokens: 8192` cap
**made survival slightly worse** (age-1 unreachable rose from 59.83% → 61.52%)
because bigger tool excerpts push more cuts over the cap, and cap Phase A drops
tool rows whole. Raising `maxTokens` to 16384 did improve survival (age-1
unreachable down to 45.8–49.2%), but costs ~1.9× mean checkpoint tokens per cut
and **still leaves ~70% unreachable by age 2**.

**Recommendation:** do not chase a brute budget increase or a snapshot-retention
knob for long-horizon tool bodies. If we act next, the clean, low-risk move is
**operator-facing cut/body-loss observability only** (wrapper-only, zero prompt
or prefix-cache cost, 1.x-compatible additive fields in cut history surfaced on
`/vcc-status`), which makes *when* bodies become unreachable visible without
pretending inline knobs can preserve them cheaply. Engine priority-order changes
belong upstream (`engine/` stays a verbatim port), and prompt-inline labeling has
a time-decay flaw plus cache churn that argues against it by default.

---

## 2. Method and integrity (reproducible offline)

### Script and environment

- `scripts/analyze-checkpoint-body-survival.mjs` — flags `--max-tokens N` and
  `--excerpt-tokens N` (defaults `8192` / `256` call `buildConfig` with stock
  defaults; `keepTokens: 2500`, `snapshotMaxMessages: 500`,
  `snapshotFullPayloadMessages: 60`, `elidePriorCheckpoints: false`).
- Fixed DB snapshot bounds: `part.rowid <= 751382`, `message.rowid <= 193723`.
  Local OpenCode DB opened strictly **read-only** (`readOnly: true`,
  `PRAGMA query_only = ON`, `PRAGMA temp_store = MEMORY`).
- **24 sessions** selected by deterministic SHA-256 rank over the last 3,000
  `session` rows using salt `checkpoint-body-survival-v1-2026-12-29` (sessions
  with ≥300 reconstructed raw messages).
- Raw replay stream per session: chronological user text messages, assistant
  `tool-call` (+ text) messages, and paired `role: "tool"` `tool-result` messages
  (completed tool parts with string `state.output`, preserving `part` row order).
  Each tool result's shape verified against `cleanMessage` (`cleanPart` keeps
  `type`, `id`, `name`, `result`).

### Chained native-replay loop (production code path)

Following the proven `scripts/prove-prior-checkpoints.mjs` loop:

1. Append next `40` raw messages to `context` (the host request window).
2. `store = retainSnapshotMessages(store?.messages, context, bounds, meta)` —
   pre-cut context-hook snapshot update (gives `rawSeqs`, `rawOrdinals`).
3. `out = compileCompaction(context, cfg, { seqs: store.rawSeqs, ordinals: store.rawOrdinals })`.
4. `context = out.nativeMessages`; `store = retainSnapshotMessages(store.messages, context, bounds, metaOf(store))` — post-cut context-hook retention of the emitted checkpoint row and keep tail.

Track every `tool-result` part (`callID` key) first seen; record the cut index
(`firstPrefixCut`) when its message first appears in the compiled prefix (before
`out.keepID`) rather than the keep tail. At each cut evaluate every tracked body
with `firstPrefixCut !== null` and body `value.length >= 24` (tiny outputs
excluded from substring membership tests to avoid false-positive inclusion;
26-char `edit` confirmations are thus excluded from the ≥24-char set — so the ~15%
plateau is not an `edit`-confirmation artifact).

Disjoint buckets at each cut:

- **A — inline full verbatim in resident context:** exact full `value` string is
  a substring of the current `out.nativeMessages` projected text (checkpoint
  plus keep tail). A head+tail excerpted body whose middle is cut is **not** A.
- **B — snapshot-only recallable:** not A, but the snapshot still holds an
  **unaged** `tool-result` part (`aged !== true` and non-null `result.value`)
  with byte-identical `value` for that `callID` → `vcc_recall` returns it
  (subject to the 16k-token recall window, pageable via `offset` since v1.6.0).
- **C — unreachable full body:** neither A nor B (at best a head/tail excerpt or
  elision span marker remains; middle is gone from both checkpoint and snapshot).

Extra non-exclusive diagnostics on C: whether the first 120 characters still
appear in checkpoint text (`headStillInCheckpoint`), whether the specific
`result <vccSeq>` string appears in checkpoint (`specificResultHandle`), and
whether `vccSeq` falls inside an explicit
`[N tool/result entries elided: seqs A–B]` span (`insideCapRangeSpan`).

### Determinism and oracle verification

- Default arm run twice in independent Node processes → **`cmp` byte-identical**,
  SHA-256 **`115bef1d7412650db0a7c1de9bad293dc774f4651e50d994dad09941589e390a`**.
  All 5 sweep arms' full canonical JSONs were saved locally (gitignored
  `.dev-framework/checkpoint-survival/`).
- Production `recallFromSnapshot` oracle audit on category C: **0 of 6,636**
  sampled C items had their full body returned by `recallFromSnapshot` —
  confirming the C classification against real recall behavior.
- On 100 sampled B items, `recallFromSnapshot` returned the exact full string in
  95; the 5 exceptions were all benign and explained by inspection: 4 were
  58k–62k-char bodies hitting the `maxRecallTokens` 16,000-token window
  (`truncated: true`, head matched — reachable by paging with `offset`), and 1
  had identical head and tail but differed in the middle because `projectMessageText`
  runs `sanitize(...)` (`engine/recall.mjs:131`) on control/OSC characters in
  `bash` output. So B bodies are genuinely recallable (with normal paging and
  output sanitization applied).

### Caveats on metric meaning

- **C measures full-body verbatim availability, not total information loss.**
  Many C bodies retain a 128-token head and/or 128-token tail excerpt or a call
  pointer line, which suffices for coarse orientation. Conversely, A requires
  the *entire* string inline — a tool output whose critical fact sits on line 72
  (outside head/tail) is in C the moment its snapshot body ages even if its
  first and last 128 tokens are still printed in the checkpoint.
- Observations in older cohort ages (especially `12+`, 1,958,576 observations)
  accumulate more bodies per cut because `bodies` is the union of all tool
  results seen so far. The early cohort ages (`0`, `1`, `2`, `3`) have nearly
  equal sample sizes (`27,621`, `27,438`, `27,054`, `26,644`) and are the cleanest
  apples-to-apples comparison; this report centers on those early cohorts and
  does not over-interpret pooled all-cohort averages (pooled all-cohort is
  reported only for completeness: A 15.97%, B 0.92%, C 83.11%).
- 40-new-rows-per-cut cadence is a fixed synthetic cut trigger over real message
  content, not natural threshold-driven cut timing — so "cohort age 1" means one
  compaction interval (~40 raw rows here), which is *shorter* than a natural
  threshold fill. In a natural threshold regime where bodies age across more
  message slots between cuts, snapshot horizon 60 may expire *before* or *during*
  the first cut for older tail items rather than cleanly at age 1; the direction
  and two-stage mechanism are unaffected, absolute cut-age rates are cadence-specific.

---

## 3. Results

### 3.1 Cohort survival curve under stock defaults (`maxTokens 8192`, `toolResultExcerptTokens 256`)

| Cohort age (cuts since entering compiled prefix) | Observations | A: full verbatim inline in resident context | B: not full inline, snapshot-unaged (`vcc_recall` full body) | C: unreachable full body | Among C: head (first 120 chars) still in checkpoint | Among C: specific `result N` ref in checkpoint | Among C: inside generic cap range span |
|---|---:|---:|---:|---:|---:|---:|---:|
| **0** (first cut compacting it) | 27,621 | **37.42%** | **61.70%** | **0.88%** | 24.59% | 20.49% | 79.92% |
| **1** (+1 cut) | 27,438 | **26.58%** | **13.60%** | **59.83%** | 14.19% | 11.73% | 36.55% |
| **2** (+2 cuts) | 27,054 | 17.25% | **0.03%** | **82.72%** | 4.95% | 1.59% | 15.64% |
| **3** (+3 cuts) | 26,644 | 15.09% | 0% | **84.90%** | 2.39% | 0.26% | 2.10% |
| **4–5** | 52,157 | 15.01% | 0% | **84.99%** | 1.88% | 0.22% | 0.03% |
| **6–11** | 146,820 | 15.15% | 0% | **84.85%** | 1.38% | 0.27% | 0% |
| **12+** | 1,958,576 | 15.61% | 0% | **84.39%** | 0.95% | 0.16% | 0% |

Read that table column by column — it tells a crisp causal story:

- **Snapshot backup is the workhorse for exactly one cut, then disappears.**
  B goes from **61.70%** at age 0 to **13.60%** at age 1 to **0.03%** at age 2.
  `snapshotFullPayloadMessages: 60` is a 60-*message-slot* window, and in
  tool-heavy sessions 60 message slots is roughly one inter-compaction stretch —
  so standalone bodies age on nearly the same timescale that their checkpoint
  excerpt stops surviving inline.
- **Checkpoint carry-over does not rescue the excerpted middle — it erodes further.**
  A drops from 37.42% to 26.58% in one carry-over cycle and to 17.25% in two, then
  holds around 15%. Carried-forward checkpoints re-enter `compileNodes` as
  `checkpoint` nodes (`engine/compile.mjs:873+`) and cap passes drop `result`
  entries (`LOW_VALUE_KINDS`, Phase A) and then oldest remaining entries
  (Phase B). Once dropped, content is replaced by aggregate span notes — and
  those span notes themselves vanish by age 3–4 (inside-span share among C drops
  to 2.10% at age 3 and 0.03% at age 4–5).
- **Even partial visibility in checkpoint decays fast.** Among unreachable (C)
  bodies, the fraction still showing their opening 120 characters in the
  checkpoint falls from 24.59% (age 0) → 14.19% (age 1) → 4.95% (age 2) → <1.4%
  beyond age 6. Specific `result N` handles for unreachable bodies are rare
  (<1.6% of C beyond age 2). So after two or three cuts, an older tool body
  typically has **no specific pointer left in the resident checkpoint at all**
  — not even a dead pointer.

### 3.2 Cap-drop pass vs fixed excerpt budget — both matter

On **uncapped cuts only** (`out.capped === false`, where Phase A tool-drop loop
never executed):

| Cohort age | Share of all C observations arising on uncapped cuts | C as % of all observations on those uncapped cuts |
|---|---:|---:|
| 0 | 19.67% | 0.49% |
| 1 | 34.66% | 57.99% |
| 2 | 36.11% | 81.06% |
| 3 | 34.10% | 81.26% |

Roughly **one third of full-body losses occur without any cap enforcement** —
purely from the default **256-token head/tail excerpt budget** discarding the
middle at compile time combined with **snapshot 60-slot aging** removing the
full copy shortly after. The other **two thirds** occur on cap-enforced cuts.

Cap pressure itself is common in real heavy sessions: per-session share of cuts
with `out.capped === true` had median **62.26%** across the 24 sessions (range
46.51%–82.95%), with stock mean **4,789.2 checkpoint tokens per cut** and mean
**17.6 cap-elided tool/result rows per cut**.

### 3.3 Budget sensitivity sweep (5 arms, identical 24 sessions and cut points)

| `maxTokens` / `toolResultExcerptTokens` | C at age 0 | C at age 1 | C at age 2 | C at age 3 | A full-inline age 1 / age 2 | Mean checkpoint tokens/cut | Mean % cuts capped | Mean cap-elided tool rows/cut |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **8192 / 256 (stock)** | **0.88%** | **59.83%** | **82.72%** | **84.90%** | 26.58% / 17.25% | 4,789.2 | 63.6% | 17.6 |
| 8192 / 512 | 0.90% | 60.41% | 83.45% | 85.26% | 26.23% / 16.53% | 4,791.6 | 73.4% | 20.3 |
| 8192 / 1024 | 0.86% | 61.52% | 83.77% | 85.55% | 25.32% / 16.20% | 4,783.1 | 80.3% | 22.0 |
| 16384 / 256 | 0.67% | 49.18% | 70.00% | 78.02% | 39.24% / 29.98% | 9,004.8 | 37.7% | 10.5 |
| 16384 / 512 | 0.56% | 45.82% | 70.24% | 80.04% | 43.44% / 29.74% | 9,359.4 | 46.7% | 13.2 |

Two clean conclusions from that table:

1. **Increasing tool excerpt budget inside a fixed 8192 cap is self-defeating.**
   `8192/1024` slightly *raises* full-inline share at age 0 (`37.42% → 43.81%` in
   sweep data — actually visible immediately on age 0: A rises 37.42% → 43.81%,
   C stays ~0.86%) but by age 1 **more bodies are missing than stock** (C
   `59.83% → 61.52%`), and mean cap-elided tool rows climb from **17.6 to 22.0**
   per cut. Because `scaleBudgets` never shrinks tool budgets and Phase A drops
   `result` rows *first*, richer tool excerpts crowd themselves out of the next
   cut's checkpoint. Mean checkpoint tokens stay pinned near ~4,790 tokens (the
   engine scales `textTokens`/`userTextTokens` to hold the 8192 cap), so the
   extra tool bytes literally displace other tool entries.
2. **Raising the total cap (`maxTokens`) works only by spending prompt tokens —
   and still plateaus.** `16384/512` cuts age-1 C from `59.83%` to `45.82%` and
   age-2 C from `82.72%` to `70.24%`, and lifts age-1 full-inline from 26.58% to
   43.44%. But mean checkpoint size nearly doubles (`4,789 → 9,359` tokens/cut
   — roughly +4,570 tokens of model context carried on every post-cut request
   before cache offsets, plus prefix-rewrite cost on cut), and age-2 loss still
   sits near **70%** because snapshot aging (unchanged at 60 slots) and multi-cut
   carry-over continue to discard old tool bodies.

---

## 4. Mechanism anchors (`file:line` verified on `main`)

- **Excerpt budgets and defaults (`adapter.mjs`):**
  - `adapter.mjs:69` `maxTokens: 8192`; `adapter.mjs:79` `toolResultExcerptTokens: 256`;
    `adapter.mjs:84` `toolErrorExcerptTokens: 256`; `adapter.mjs:89`
    `toolResultPointerTokens: Infinity` — pointer-only collapse of large success
    outputs is **off by default**, so large successes are head/tail excerpted
    rather than cleanly collapsed to a labeled pointer.
  - `adapter.mjs:114` `elidePriorCheckpoints: false` — prior checkpoint bodies
    carry verbatim into the next compile as `checkpoint` nodes (not pre-elided
    into pointer lines).
  - `adapter.mjs:848` `compileRegion(compilePrefixNodes, ...)`; `adapter.mjs:851–858`
    header line + `[cap enforced at ...]` footer only when `region.capped` is true
    (note: footer says "cap enforced" but not *how many* tool rows were dropped —
    the in-text `[N tool/result entries elided: ...]` line carries that count);
    `adapter.mjs:859–870` `nativeMessages` = single user checkpoint message
    (`content: [{type:"text", text: checkpoint}]`) plus exact keep tail.
- **Excerpt and pointer mechanics (`engine/compile.mjs`):**
  - `engine/compile.mjs:490–502` `excerptToolResult`: returns full text if
    `text.length <= budget * 4 && countTokens(text) <= budget`; otherwise splits
    `half = Math.floor(budget / 2)` (`headLimit` 128, `tailLimit` 128 non-whitespace
    tokens at budget 256) joined by `\n...(elided from ${ref})\n`. At ~4 chars/token
    the preserved head is roughly **the first ~500 chars** and tail the last
    ~500 chars of a long single-line body.
  - `engine/compile.mjs:798–801` tool-call lines render
    `* <tool> "<arg>" (seq <callSeq> -> result <resultSeq>)` so a surviving
    call line points at a specific `result` seq — and `:853` explicit
    `[success output elided to pointer (result N)]` appears only under
    `toolResultPointerTokens`. `result N` handles do **not** indicate whether
    that snapshot body is currently unaged or already `aged: true`.
  - `engine/compile.mjs:967` `LOW_VALUE_KINDS = Set(["result","tool","media","note"])`.
  - `engine/compile.mjs:978–983` `scaleBudgets` scales **only** `textTokens` and
    `userTextTokens` — comment: *"tool rows are sacrificed whole by the elision
    pass, so tool calls can never squeeze the dialogue out."* Tool excerpt
    budgets are fixed and never scaled down — or granted extra room.
  - `engine/compile.mjs:987–991` `seqRangeOf(dropped)` formats only
    `dropped[0].seq` to `dropped[last].seq` (`seqs A-B`), and the comment at
    `:1190` explicitly notes *"the dropped rows' span (approximate: surviving
    text may sit inside it)"*. So a seq inside a `seqs A-B` elision span is not
    guaranteed dropped, and a dropped row is marked only via coarse span or
    per-entry handles until the next recompile discards them.
  - `engine/compile.mjs:1187–1218` Phase A cap loop drops oldest non-error,
    non-protected `result`/`tool`/... rows and unshifts one
    `[N tool/result entries elided: ...]` note.
  - `engine/compile.mjs:1219–1259` Phase B drops remaining oldest non-error rows
    (`text`/`reasoning`/`checkpoint`), unshifting `[N earlier entries elided: ...]`
    plus one `[checkpoint N]` line per dropped checkpoint node (ordinal ref for
    `vcc_recall type="checkpoint"` — *not* `result N` refs for dropped bodies).
- **Persisted observability today (`index.ts` and `snapshot.mjs`):**
  - `index.ts:1043–1056` host compaction `metadata` contains only
    `{ keepID, vccRev, vccConfigHash, vccNamespace? }` — no stats.
  - `index.ts:1060–1074` cut-history entry passed to storage holds
    `{ at, keepID, rev, configHash, inputMessages, inputTokens, tailTokens, tokens, entries, capped, keptErrorWhole }`.
  - `snapshot.mjs:1437–1449` `recordCutHistory` explicitly whitelists those exact
    11 keys (via `numberOr`/`textOr`), and `snapshot.mjs:1349` `cutEntries`
    normalizes stored reads; `snapshot.mjs:1527–1528` `/vcc-status` line renders
    `capped` as `"capped"`/`"ok"` plus `keptErrorWhole` note.
  - **What is discarded at every cut:** `out.stats.elidedToolRows`,
    `out.stats.elidedRows`, `out.stats.toolResults` — and any cross-check against
    how many `result` handles in the emitted checkpoint point to **already-aged**
    bodies in `retained` snapshot (the compaction hook already has the retained
    snapshot in scope when compiling, so computing that count at cut time costs
    one map lookup per prefix tool row — pure in-memory work, no I/O).
  - **Why `capped` alone understates body loss:** our data shows **0.49% C at
    age 0 and 57.99% C on uncapped age-1 observations** — a cut can show `ok`
    (not capped) on `/vcc-status` while a third of subsequently lost bodies just
    had their middles silently excerpted out by the fixed 256-token budget.
- **Why checkpoint rows bypass `snapshotFullPayloadMessages: 60` aging:**
  `nativeMessages[0]` is a user message with a plain `type: "text"` part
  (`adapter.mjs:867`), which `cleanPart` stores as `{ type: "text", text }` — not
  `type: "tool-result"`. `ageSnapshotPayloads` only ages `tool-result` parts, so
  text embedded inside a retained checkpoint row stays verbatim in the snapshot
  until that checkpoint row itself is dropped or evicted (subject to outside-tail
  checkpoint pinning, default up to 12 rows / 512k chars). That explains Pilot #3's
  `16/16` stock recovery from checkpoint rows `seq 19/40/63` while standalone
  target `tool-result` rows `3/22/24/43` were aged.

---

## 5. Synthesis with the three live pilots

1. **Pilot #1 (`NO_SIGNAL`, 0/12 stock and 0/12 extension):** canary tokens sat at
   **line 72 of 16 KB bodies** — deep inside the elided middle of a 128-token
   head excerpt, not in head or tail. Both the checkpoint (excerpt cut them out)
   and the snapshot (standalone bodies aged past 60 slots, and extension's
   knapsack crowded out the oldest equal-size bodies) lost them. Matches the
   cut-age 1–2 regime here.
2. **Pilot #3 (`CEILING_TIE_INCONCLUSIVE`, 16/16 stock and 16/16 extension):**
   `run_id` sat on **line 3 (~120 chars from start)** of small 280–600 char bodies
   — inside the 128-token head budget (`512`-char-scale head window) of small
   excerpts. Stock aged the standalone bodies (20 aged markers observed on
   direct target `vcc_recall` calls), yet `vcc_search` matched line 26 inside
   retained checkpoint rows and `vcc_recall type:"seq" id:"63"` returned the full
   checkpoint text carrying all 4 verbatim `[tool]` blocks. That matched our
   age-0/age-1 finding that a minority of bodies (heads of those chosen) stay
   verbatim in checkpoint rows — a sampling/placement effect, not a guarantee
   that body middles survive.
3. **Where the real loss boundary lies:** long-horizon verbatim tool-body
   survival is governed by **excerpt placement relative to the 256-token budget**
   plus **cap Phase A/B carry-over elision**, with `snapshotFullPayloadMessages: 60`
   acting as a short ~1-interval bridge. Tweaking `snapshotFullPayloadMessages`
   alone extends only bridge B (and Phase 2b/Phase 2 already showed storage and
   tripwire trade-offs); it cannot keep bodies whose checkpoint entries are
   dropped under Phase A.

---

## 6. Options going forward (not implemented)

### Option 1 (Recommended if we build anything next): cut-time body-loss observability on `/vcc-status` — Tier 1 wrapper-only

**What:** record per-cut tool-compilation loss counters and snapshot-handle
health in the existing cut-history store and render them on `/vcc-status` —
**zero changes to checkpoint text, prompt tokens, prefix cache, or `engine/`.**

Concrete touchpoints and contracts:

- **Compute at compile time in `index.ts` hook** (around `index.ts:1015–1074`
  where `outcome` and `retained` snapshot are both already in scope):
  - `elidedToolRows: stats.elidedToolRows`, `elidedRows: stats.elidedRows`,
    `toolResults: stats.toolResults` (all already returned in `outcome.stats` by
    `engine/compile.mjs` — no engine edit needed to read them).
  - `agedResultHandlesInCheckpoint`: optional count of `result <seq>` handles in
    `outcome.checkpoint` whose `tool-result` body is **already aged** in
    `retained.messages` (build a Set of aged `vccSeq`s once from `retained`, scan
    `result (\d+)` patterns in `outcome.checkpoint`, count intersection — cheap
    O(checkpoint length), bounded regex over non-user-controlled generated text;
    honest label: **"handles already aged at cut time"**, not a prediction of
    later aging).
  - Optionally `excerptedResultCount`: count of `...(elided from result <seq>)`
    markers in `outcome.checkpoint` — number of bodies whose middle was cut by
    the 256-token excerpt budget (vs `toolResultExcerptTokens: 256` default).
    Gives a direct split on every `/vcc-status` line between *excerpted middles*
    and *cap-dropped whole rows*.
- **Storage (`snapshot.mjs`):** extend the `cut` object literal in
  `recordCutHistory` (`snapshot.mjs:1437–1449`) and the normalizer `cutEntries`
  (`snapshot.mjs:1349`) with optional numeric fields defaulting to `-1` (or
  omitted on legacy rows) so old stored entries and legacy v1 cut history load
  cleanly. Keep `CUT_HISTORY_MAX_ENTRIES` and `totals` unchanged (saved-percent
  math must not change — preserve `.vcc-brain/specs/cut-history-stats.md`
  invariant; update that spec's clauses if implemented). Pure additive
  optional fields → 1.x compatible (`release-policy.md`).
- **Render (`snapshot.mjs:1527` `formatCutHistoryLines`):** when new numeric
  fields are `>= 0` on an entry, append compact suffix, e.g.
  `, tool-elided 12, result-excerpted 34` (and `, aged result refs 5` when
  `agedResultHandlesInCheckpoint >= 0`). Omit suffix entirely for legacy rows
  without the fields so pre-existing lines stay **byte-identical** (same pattern
  already used for `tailTokens >= 0` per `cut-history-stats.md:8`).
- **Tests & gate:** TDD in `selftest.mjs` (new fields round-trip, legacy entries
  omit suffix and remain byte-identical, negative/non-finite values fail soft,
  `totals` and saved-% untouched) and `wiring-selftest.mjs` (`/vcc-status`
  output). Pure offline change — **no live model pilot needed** to verify
  formatting/storage contract (and we can validate observed frequency against
  recorded pilot exports offline).
- **Honest limitation to state:** `/vcc-status` is **operator-facing** (slash
  command / TUI reply), not automatically injected into the model's prompt. It
  tells *you* when cuts are aggressively dropping/excerpting tool bodies and
  how stale checkpoint `result` handles are; it will not by itself make an
  unassisted model avoid calling `vcc_recall` on an aged `result N`.

### Option 2: budget guidance rather than code (zero implementation)

Document in `README.md` (configuration notes) that for sessions dominated by
large tool logs whose middles matter, **`maxTokens` (or opt-in `maxTokensRatio`)**
is the effective checkpoint lever — whereas raising `toolResultExcerptTokens`
alone mostly converts into cap Phase A drops of whole tool entries. State the
measured trade-off honestly: at 16384 maxTokens, age-2 full-body unreachable fell
from 82.7% to ~70% while mean checkpoint tokens per cut roughly doubled (~4.8k →
~9.0–9.4k). Cheap docs-only change, no default changes.

### Options weighed and NOT recommended

- **Inline checkpoint handle "already aged" badges (compile-time text edits):**
  tempting (`(result 3, aged)`), but (a) snapshot aging continues **after**
  compilation, so a badge claiming availability at cut time goes stale silently
  in minutes — or a badge saying `aged` at cut time is true but changes checkpoint
  bytes; (b) any text mutation in checkpoint shifts bytes inside `<compacted-checkpoint>`
  and perturbs prompt caching on subsequent cuts (our Penro cross-cut study
  measured cross-cut LCP ~2% — checkpoint rewrites already cost cache). Not worth
  prompt-side churn by default.
- **Better expiry-receipt wording inside `vcc_recall` to steer models away from
  dead `result N` handles:** already tested in a pre-registered 2×4 live pilot
  (`docs/research/expiry-receipt-pilot.md`, verdict null behavioral benefit, 0
  fabrications, 16/16 UNVERIFIED each arm). Hygiene retained, low expectation of
  behavioral rescue from more wording.
- **Local change to Phase A priority order or `scaleBudgets` in `engine/compile.mjs`:**
  violates repo rule that `engine/` is a **verbatim** upstream port
  (`AGENTS.md`, `.dev-framework/hardening.md`: findings there are upstream's to
  fix, never "fix" them into the port). Engine-priority ideas (e.g. scaling tool
  budgets instead of whole-row drop, or pinning recent checkpoint tool entries
  differently from raw tool rows) belong in a clean upstream proposal to
  `tingfeng-droid/dsh-compaction-vcc` — and per owner roadmap, upstream review
  coordination is better left until after the **2027-01-04** post-holiday
  checkpoint on PRs #4/#5/#6/#8.

### Suggested next step

Write Option 1 (`/vcc-status` cut-body-loss telemetry) as a small TDD feature if
you want concrete product value from this investigation, plus Option 2's short
README note on `toolResultExcerptTokens` vs `maxTokens` if you like. Nothing from
this investigation forces any change — leaving `v1.7.0` clean with just this
report committed is a fully valid stopping point too.

## 7. Parked side notes

None (`docs/NOTES.md` untouched).

---

## 8. Dated follow-up (2026-12-30): upstream 2.1.0 and default-on framing strip

Events after this report was committed (`2681f1a`):

- Upstream `tingfeng-droid` answered issue #7 on 2026-12-29 16:52 UTC and
  shipped `dsh-compaction-vcc@2.1.0` (`700df8f`), merging PRs #4, #5, #6, and #8
  ahead of the estimated 2027-01-04 revisit. `2.1.0` makes prior-checkpoint
  framing strip default-on with no switch (body entries verbatim), keeps
  `elidePriorCheckpoints` opt-in default `false`, and explicitly keeps verbatim
  carry-over as a deliberate design default.
- Measured offline survival A/B of the OpenCode wrapper adaptation
  (`adapter.mjs` `stripPriorCheckpointFraming`, `engine/` untouched) on the
  identical 24-session script (stock double-run SHA `115bef1d…`, prototype
  double-run SHA `02175f41…` byte-identical, single-text-block frame adaptation
  since OpenCode joins the 3 frame blocks into one string):

| Cohort age | Stock A / B / C (%) | Framing-strip A / B / C (%) | C delta (pp) |
|---|---|---|---:|
| 0 | 37.42 / 61.70 / 0.88 | 37.62 / 61.50 / 0.87 | −0.01 |
| 1 | 26.58 / 13.60 / 59.83 | 27.51 / 13.43 / 59.06 | −0.77 |
| 2 | 17.25 / 0.03 / 82.72 | 18.49 / 0.03 / 81.48 | −1.24 |
| 3 | 15.09 / 0 / 84.90 | 15.64 / 0 / 84.36 | −0.54 |

  Mean checkpoint tokens per cut rose slightly (`4,789.2 → 4,909.9`), capped-cut
  share stayed ~unchanged (`63.57% → 63.81%`), and recall-oracle checks were
  unchanged. Conclusion: framing strip is a **format-hygiene and upstream-parity**
  improvement (removes nested wrappers, repeated guides, and stale inner
  cap-loss notices while preserving body entries verbatim) — **not** a material
  long-horizon body-survival fix, because snapshot 60-slot backup decay and
  256-token head/tail excerpting dominate.

This framing-strip change is merged on `main` and released locally as `1.8.0`
(`elidePriorCheckpoints` remains default `false`; pointer text unchanged).

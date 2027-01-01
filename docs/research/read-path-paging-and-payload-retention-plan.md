# Plan: exhaustive search paging and reference-aware payload retention (OpenCode-first)

**Status (updated 2027-01-01): Closed track — follow-ups landed or closed.**
Follow-up read-path features beyond Phase 1 shipped in local release `v1.9.0`:
`vcc_recall` `contextChars` tight windows (`22829eb`) and `vcc_search` `allOf`
cross-line conjunction (`700df6f`, pre-registered live pilot **`LIVE_SUPPORT`** in
`allof-search-live-pilot-verdict.md`). The exploratory B1 `handles`/filters bundle
returned `LIVE_NO_SIGNAL` (never merged; archived docs/evidence on `main` and code
at tag `archive/b1-context-env-query`). Direction B's LLM-subcall RLM branch is
**closed for this repo** (proposed in error for deterministic LLM-free VCC core;
unproven — not falsified live; archived at tag `archive/rlm-subcalls`, see
`rlm-subcall-direction-closure.md`). Phase 2 payload retention remains parked
(`PARK_PHASE_2`) with no open items on this plan.

**Status (updated 2026-12-30): Both phases concluded and consolidated on `main`.**
Phase 1 (`vcc_search` `afterSeq` cursor paging, `b6cad55` on the research branch,
cherry-picked to `main` as `aee73cd`) shipped in published **`1.7.0`** and was
subsequently live-tested on `opencode-go/deepseek-v4.1-flash`:
Study 1 (`afterseq-live-paging-verdict.md`, runId `2026-12-30T04-00-55-081Z-5dfa`)
returned frozen `BEHAVIOR_PARTIAL` (2/3 strict trials requiring `afterSeq` usage;
3/3 recovered 4/4 exact via VCC with 0 wrong tickets via pattern narrowing), and
separately pre-registered Study 2 (`afterseq-rank-live-verdict.md`, pre-reg
`222d7ca`, runId `2026-12-30T04-21-58-994Z-f442`, non-narrowable ordinal ranks
106–109) returned frozen **`BEHAVIOR_PASS`** (4/4 trials walked 3 cursor pages to
`no next afterSeq`, 16/16 exact via VCC, 0 wrong tickets). Phase 1 page terminality
still triggers on `omitted === 0` only so budget-cut body notes cannot cause an
infinite re-page loop (`cutSeqs` are reported as explicit `vcc_recall` notes).

**Phase 2 (reference-aware payload retention) is PARKED — defaults unchanged.**
Phase 2a (`009dae9`, `snapshot-payload-retention-verdict.md`) froze `NULL`; Phase 2b
(`8f89d3e`, `payload-retention-replication-verdict.md`) returned `PARK_PHASE_2`
(all 12 configs exceeded `pos-60`'s `>1 MB` envelope crossing rate on `D-S4`).
A separate blind-designed `pos-60`-superset additive policy (`densityBudgetExtend`,
spec `blind-prereg-density-budget-extension.json`, pre-reg `4c87e6b`,
`density-budget-extension-verdict.md`) earned an offline **`GO`** (+72.19pp
availability, 0 added trip steps) and later exploratory equal-body and natural-repeat
offline context notes — but **three live pilots returned null/ceiling outcomes**:
pilot #1 `NO_SIGNAL` (`0/12` vs `0/12`, `density-extend-live-pilot-verdict.md`),
pilot #2 `HYGIENE_FAIL` plus `--rid` argv leak audit
(`density-realistic-live-pilot-verdict.md`), and pilot #3 sealed pilot
`CEILING_TIE_INCONCLUSIVE` (`16/16` vs `16/16` because VCC's pinned checkpoint
bodies already carried target tokens verbatim,
`density-sealed-live-pilot-verdict.md`). Per owner stop rule Phase 2 is parked:
**no runtime knob, config key, `configHash`, checkpoint format, or snapshot
format change**, and `snapshotFullPayloadMessages: 60` stays positional.

**Upstream `dsh-compaction-vcc` status:** PRs #4/#5/#6/#8 merged overnight and
upstream **`2.1.0`** (`700df8f`) shipped default-on inner framing strip plus opt-in
`elidePriorCheckpoints` (default `false`). OpenCode ported inner framing strip as
default-on adapter-only `stripPriorCheckpointFraming` in **`1.8.0`** (tag local at
`6973b80`). Original planning text preserved verbatim below.

**Original planning baseline (2026-12-29):** `opencode-vcc-compaction@1.6.0` (published on npm), host
line `@opencode/plugin` `2.6.6` types, OpenCode host `2.6.7` verified in prior pilots.
Live runs are **not** part of Phase 1 or Phase 2; any later live pilot requires explicit
owner approval, explicit `--model`, cwd `examples/` (Brain-free), and version tagging
(`opencodeVersion` + `pluginVersion`).

---

## 0. Executive scope and why this pairing

Two directions from `docs/research/lossless-context-directions-harness-fit.md` (read-path
reachability; reuse/cache-economics signals in retention) chosen by the owner:

- **Phase 1 (build first — deterministic, offline-provable, zero prompt effect):**
  cursor-paged exhaustive search over the retained snapshot via `afterSeq`, with honest
  completeness receipts that separate *event enumeration completeness* from *line/body
  completeness* and from *snapshot horizon coverage*. Targets L1 read-path reachability.
- **Phase 2 (offline study first — default-off and gated, no runtime knob initially):**
  test whether non-positional snapshot tool-body retention beats **best equal-byte
  positional retention** on non-reproducible outputs and specific reuse regimes. Targets
  L0/L1 payload survival in the off-context snapshot cache, which directly raises what
  Phase 1 search/recall can reach. Prompt/compiler output is never touched by either phase.

Non-negotiable invariant across both phases: **neither phase edits `ctx.session` `context`
hook payloads, `compileCompaction` outputs, checkpoint text, `rawSeqs` alignment, or durable
`vccSeq` numbering.** Because the model-facing prompt on ordinary turns is unchanged,
ordinary-turn prefix cache behavior is unchanged.

---

## 1. Grounded current-state findings (verified against code on 2026-12-29)

### 1.1 What `searchSnapshot` already does — and the exact missing seam

- `searchSnapshot(cleanedMessages, patternSource, config = {})`
  (`snapshot.mjs:2310`) builds `inner = makeSnapshotSession(cleanedMessages)` and loops
  over **all** retained `inner.snapshotEvents()` (`snapshot.mjs:2328-2371`):
  - It increments `totalMatches` per matching *event* (`snapshot.mjs:2342`) and uses
    `continue` (not `break`) after caps (`snapshot.mjs:2343-2346`), so **`totalMatches` and
    `omitted = totalMatches - hits.length` are already true over the whole retained list**
    (`snapshot.mjs:2372`).
  - Caps applied per call: `maxSearchHits` (from 3rd arg `config`, else engine
    `DEFAULT_MAX_SEARCH_HITS` = 50), `maxRecallTokens` budget (else engine default 16000),
    and `MAX_LINES_PER_HIT` (10) rendered matching lines per event (`snapshot.mjs:2348`,
    with `...(K more matching lines in this event)` note). Verbatim `truncateTokens` cuts
    each block to the remaining `budget` (`snapshot.mjs:2367`).
  - Long lines >800 chars already render match-centered 700-char windows labeled
    `[chars A-B of L]` (`snapshot.mjs:2351-2360`), and windowed/budget-cut runs append the
    `vcc_recall` `query`/`offset` guidance footer (`snapshot.mjs:2379-2384`).
- Both `vcc_search` tool (`index.ts:1424`) and `/vcc-search` command (`index.ts:1201`) call
  `searchSnapshot(messages, pattern)` with **no `config` override** — so engine defaults
  50 hits / 16k tokens apply in production.
- `vcc_search` input schema is only `{ pattern: string }` (`index.ts:1408-1410`), and
  `parseSearchArgs` (`snapshot.mjs:1215`) only extracts `pattern` for `/vcc-search`.
  Today, when `omitted > 0` the footer literally says
  `[N more matching event(s) omitted — narrow the pattern or use recall]` (`snapshot.mjs:2376`):
  **there is no deterministic way for the model to retrieve omitted matching events.**
- Additional gaps `afterSeq` alone must handle honestly:
  - `query` in `vcc_recall` (`snapshot.mjs:2056-2068`) searches only **literal**
    substrings inside already-selected messages. It cannot enumerate **regex** matches
    across dozens of events, nor can it enumerate *which* events beyond the 50-hit cap
    matched a pattern.
  - Budget cutting can cut a hit's rendered block (`kept.truncated === true` at
    `snapshot.mjs:2367-2369`) while `hits.push` still appends `{seq, text: kept.text}`.
    A naive cursor that advances to the last pushed `seq` would pass over a hit whose
    block was cut — possibly even losing its `[seq N: role]` header inside `kept.text`.
    Phase 1's contract must explicitly surface which seqs had budget-cut blocks (or
    reserve header bytes) rather than claiming their bodies were delivered.

### 1.2 Seq alignment (`vccSeq` vs positional)

- `toSnapshotEvents` sets `event.seq = cleaned.vccSeq` whenever `vccSeq` is a positive
  safe integer, falling back to `positional + 1` only for legacy unsequenced items
  (`snapshot.mjs:1883,1898`). `searchSnapshot` skips `seq === 0` and prints
  `[seq ${seq}: ...]` (`snapshot.mjs:2331,2347`), matching `vcc_recall type:"seq"` which
  resolves `vccSeq` (`recall-horizon.md` spec). Cursor math therefore keys on `event.seq`.
- `capSnapshotMessages` can pin outside-tail checkpoints among retained rows
  (`recall-horizon.md` spec), and legacy merge paths preserve prev-first order
  (`snapshot.mjs:1027`). Even where current order is monotonic, **Phase 1 paged mode sorts
  candidate events by `seq` ascending explicitly** so cursor monotonicity does not depend
  on input array order.

### 1.3 Tool metadata available for retention policies

- `cleanPart` preserves `name` and `id` on `tool-result` parts
  (`{ type, id, name, result }`, `snapshot.mjs:96-102`), and `name`, `id`, `input` on
  `tool-call` parts (`snapshot.mjs:89-95`). So a retention policy can classify tool
  results by `part.name` (`bash` vs `read` etc.) directly without pairing. It **cannot**
  see a `read` call's `filePath` from `tool-result` alone — `filePath` lives on the
  preceding `tool-call` `input` (joinable by `id` within retained messages when needed).
- Aging in `retainSnapshotMessages` runs as
  `ageSnapshotPayloads(capSnapshotMessages(merged, scope.maxMessages), scope.fullPayloadMessages)`
  (`snapshot.mjs:1029`) — cap first, then positional age on newest `keepFull` message
  slots. `ageSnapshotPayloads` is **monotonic and destructive to the snapshot copy**
  (sets `result: null, aged: true` permanently, `snapshot.mjs:819`); it never re-ages or
  un-ages an already `aged` part and never touches non-`tool-result` parts. Only
  `tool-result` parts age; text/reasoning parts never age (`recall-horizon.md` spec).

### 1.4 Prior Penro evidence constrains Phase 2 (do not re-propose falsified claims)

From `docs/research/penro-loop-concept-borrows.md` (`scripts/study-penro-concepts.mjs`):

- **Part B falsified general superiority** of causal `stepsAgo` text-mention retention
  at equal budget (ledger verdict at `penro-loop-concept-borrows.md:355`):
  - Maintained short-lag working set: mentioned cohort coverage 2.70% → 35.14%, overall
    6.88% → 12.71%, matched at 11.85 unaged bodies / 11.8 KB (`:200`) — but cold-unmentioned
    coverage dropped 8.13% → 5.96%.
  - Stale-signal boundary (demand 150–300 slots after last touch): reference-aware overall
    3.54% vs positional-60 4.79% — **worse** (`:204`).
  - Memoryless null: 12.50% vs 11.87% — noise-scale (`:208`).
  - Simply widening positional `60 → 100` at 1.65× byte budget beat reference-aware
    (18.75% vs 12.71% overall) (`:199,222-225`). Therefore comparing only against
    positional-60 is invalid; Phase 2 must compare at **equal byte budget**.
- **Part C real OpenCode DB aggregate audit** (`:233-263`): 18.67% of repeat `read` calls
  of the same `filePath` occur >60 message rows apart, **but** disk re-reads refresh the
  tail and a repeat read is not a `vcc_recall` miss. Non-reproducible outputs
  (`bash` ~26.95% of tool parts, plus non-file-backed tool outputs) are the cohort most
  exposed to payload aging; `read` file outputs are largely disk-refreshable. Part C
  did **not** measure real `vcc_recall`/`vcc_search` demand (`:262-263`).
- Extra structural constraint: because snapshot aging is destructive and budget is
  finite, **pinning any extra body necessarily ages another body sooner** at fixed byte
  budget. Phase 2 is a zero-sum reallocation question, not a free horizon extension.

### 1.5 Contracts and pins that Phase 1 intentionally touches (and does not)

- Persisted snapshot envelope, `SNAPSHOT_VERSION`, `vccSeq` / `vccCheckpointOrdinal`,
  and `checkpoint N` contracts are **unchanged** (1.x persisted-format freeze in
  `.vcc-brain/specs/release-policy.md:6-7` respected).
- `configHash(config)` hashes the entire `buildConfig` result via `JSON.stringify`
  (`adapter.mjs:590-598`). Phase 1 adds **no** `buildConfig` keys → `configHash` unchanged.
  Phase 2 adds no runtime config key during its offline stage → `configHash` unchanged.
- `engine/` is the verbatim upstream port and is excluded from Biome — **do not edit
  `engine/`**. Implement paging as a wrapper/branch in `snapshot.mjs` (same pattern as
  `recallFromSnapshot` window wrapper and `searchSnapshot` long-line windows).
- Existing pins that will intentionally need updating under TDD red→green:
  - `wiring-selftest.mjs:201` currently asserts exact schema keys
    `properties: ["pattern"], required: ["pattern"]` ("vcc_search schema keys unchanged").
    Update to `properties: ["afterSeq", "pattern"]` sorted, `required: ["pattern"]`,
    plus field-description and negative-input checks mirroring `vcc_recall`
    (`wiring-selftest.mjs:171-200`).
  - Non-windowed differential parity selftests in `selftest.mjs` pin `searchSnapshot`
    parity with engine `searchSession` except documented footer differences. Non-paged
    calls with `omitted === 0 && !truncated` must remain **byte-identical**; calls with
    `omitted > 0 || truncated` get the updated cursor-guidance footer (same precedent as
    1.6.0's intentional windowed footer change — `docs/research/live-compact-135-audit.md`).
  - Release class: `1.x` minors carry compatible features and receipt improvements
    (`release-policy.md:13,19-24` — 1.4.0/1.6.0 changed expiry/search footers via
    `./scripts/release.sh minor`). Cutting a release is **not** part of this plan unless
    the owner asks; release runs locally only, never pushed by agent.

---

## 2. Phase 1 — Exhaustive cursor-paged search (`afterSeq`)

### 2.1 API contract (`snapshot.mjs`)

Extend `searchSnapshot(cleanedMessages, patternSource, config = {}, options)` with a
fourth optional parameter `options` (`{ afterSeq?: number }`), mirroring
`recallFromSnapshot(cleanedMessages, selections, maxRecallTokens, meta, options)` at
`snapshot.mjs:2002`.

- **Validation:** `afterSeq === undefined` → existing non-paged mode.
  When provided, `afterSeq` must be an integer `>= 0` and `Number.isSafeInteger`;
  otherwise throw `Error("afterSeq must be a non-negative safe integer (durable seq)")`
  (callers in `index.ts` already wrap `searchSnapshot` in `try/catch` and return
  `vcc_search failed: ...` / `/vcc-search — ...`, and the tool `Schema.Int` with
  `isGreaterThanOrEqualTo(0)` rejects bad inputs before `execute`).
- **Candidate filtering and ordering in page mode (`afterSeq !== undefined`):**
  1. Build `inner = makeSnapshotSession(cleanedMessages)` as today.
  2. Collect events with `Number.isSafeInteger(event.seq) && event.seq > 0 && event.seq > afterSeq`,
     sort by `event.seq` ascending. **Skip regex testing entirely on events with
     `seq <= afterSeq`** (saves work; counts below only cover `seq > afterSeq`).
  3. Run the same match-line detection, `MAX_LINES_PER_HIT` line cap, long-line
     match-window rendering, `maxSearchHits` and `maxRecallTokens` per-page budgets on
     those events in ascending `seq` order. `totalAbove` = count of matching events
     across **all** events with `seq > afterSeq` (computed with the same full-loop
     `continue` discipline so `totalAbove` and `omitted` are exact for the remaining
     range, never capped at 50).
  4. Track `cutSeqs`: seqs of emitted hits where `kept.truncated === true` or where
     `kept.text` no longer contains that hit's `[seq ${seq}:` header (defensive check;
     better: reserve `header.length + 4` chars or assert via `kept.text.startsWith(header)`).
     Track `cappedLineSeqs`: seqs with `more > 0` (`MAX_LINES_PER_HIT` cap omitted lines).
- **Page receipt and termination (appended as deterministic lines inside the token
  budget discipline, following the window-trailer pattern at `snapshot.mjs:2131-2144`):**
  - `lastEmittedSeq` = max `seq` among `hits` on this page (`undefined` if `hits` empty).
  - `omitted = totalAbove - hits.length` (for this page's `(afterSeq, ∞)` scope — not
    from `0`). Note: `omitted` relative to `afterSeq` is exactly `totalAbove - hits.length`;
    non-paged `omitted` remains relative to seq 1 (byte-compatible).
  - `completeEvents = (omitted === 0 && cutSeqs.length === 0)`:
    - `completeEvents === true` means **every matching event in `(afterSeq, ∞)` has its
      header and (up to `MAX_LINES_PER_HIT`) matched-line window delivered without
      budget cuts in this response**. It does **not** claim (a) lines beyond
      `MAX_LINES_PER_HIT` per event, (b) characters outside match windows, or (c) events
      outside retained snapshot horizon. State those bounds in the receipt line when
      `cappedLineSeqs.length > 0` or `windowedHits > 0`, or compactly as a fixed legend
      documented once in the tool description to avoid verbose repetition per page.
    - Emit a single structured trailer line:
      - Non-terminal (`omitted > 0`):
        `[search page: seq > ${afterSeq}, ${totalAbove} matching event(s) above cursor; ${hits.length} listed (last seq ${lastEmittedSeq}); ${omitted} remaining; next afterSeq=${lastEmittedSeq}]`
      - Terminal (`omitted === 0`):
        `[search page complete through end of retained snapshot: seq > ${afterSeq}, ${totalAbove} matching event(s) total; all listed; no next afterSeq]`
      - When `cutSeqs.length > 0`: append
        `[budget-cut block(s) at seq ${cutSeqs.join(",")} — read via vcc_recall type:"seq"]`.
        When `cappedLineSeqs.length > 0`: append
        `[per-event line cap on seq ${cappedLineSeqs.slice(0, 12).join(",")}${cappedLineSeqs.length > 12 ?` (+${cappedLineSeqs.length - 12} more)`: ""} — use vcc_recall query/offset for remaining lines]`.
      - Ensure trailer lines are included inside the budget accounting (reserve a
        bounded note budget like `recallFromSnapshot` `noteReserve`, and flag `truncated`
        honestly if trailers themselves are budget-clamped — never emit a `next afterSeq`
        cursor whose page silently dropped a hit event without it appearing in `cutSeqs`).
  - Zero-hit page (`hits.length === 0`, `totalAbove === 0`): emit the terminal page line
    plus `0 matching event(s)` in the header as today — `afterSeq` strictly past all
    matches terminates cleanly in one call (no infinite paging loop when a regex matches
    nothing above the cursor).
  - Zero `hits` but `totalAbove > 0` edge case (only theoretically possible if budget is
    so tiny nothing renders): must not emit a non-advancing `next afterSeq === afterSeq`.
    If `hits.length === 0 && totalAbove > 0`, report that page budget cannot hold even
    one header and advise narrowing the pattern or raising budget — **never emit a
    non-advancing cursor**. (Invariant test vector pinned in §2.4.)

- **Non-paged mode (`afterSeq === undefined`) behavior:**
  - `omitted === 0 && !truncated`: output **byte-identical** to today (preserves all
    differential parity vectors with `engine/search.mjs`).
  - `omitted > 0 || truncated`: keep the existing `[N more matching event(s) omitted...]`
    and `[search budget exhausted...]` lines, and update the guidance footer to add the
    cursor page instruction with the concrete cursor value:
    `[page remaining matching events by calling vcc_search again with the same pattern and afterSeq=${lastEmittedSeq}; long lines / cut blocks: use vcc_recall type:"seq" with query/offset]`
    (When `hits.length === 0`, omit the `afterSeq=` instruction since there is no cursor
    yet and keep existing narrow-pattern guidance.) This footer change is mirrored in
    the differential parity selftest's intentional-difference filter (already handled
    by comparing non-footer bodies or updating the footer allowlist — inspect the exact
    parity helper in `selftest.mjs` before editing).

### 2.2 Tool wiring (`index.ts` and `wiring-selftest.mjs`)

- `vcc_search` (`index.ts:1404-1434`):
  - Add `afterSeq: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))).annotate({ description: "Optional exclusive durable seq lower bound from a previous vcc_search next afterSeq receipt; returns matching events with seq > afterSeq in ascending seq order with a page-complete or next-afterSeq receipt. Omit for the first page." })`.
  - Pass `{ afterSeq: typedInput.afterSeq }` as 4th arg only when defined (or always pass
    `{ afterSeq: typedInput.afterSeq }` — `searchSnapshot` treats `undefined` as non-paged).
  - Extend `vcc_search` `description` to document two-step exhaustive search: call
    `{pattern}` then follow `next afterSeq=N` receipts with `{pattern, afterSeq:N}` until
    `no next afterSeq`; keep the warning that scope is the retained snapshot (horizon note
    from `snapshotHorizonSummary` / `formatSearchReply` already appended unchanged) and
    regexes run synchronously.
- `/vcc-search` slash command (`parseSearchArgs` at `snapshot.mjs:1215`, handler at
  `index.ts:1181-1210`): **unchanged parser and non-paged behavior** — human-facing command
  stays `{pattern}` and simply benefits from the updated omitted-hits footer text.
  (`afterSeq` is a model-tool pagination affordance; adding a CLI flag grammar to slash
  commands is explicitly out of scope.)
- `wiring-selftest.mjs`:
  - Replace the `vcc_search schema keys unchanged` check (`:201`) with keys check
    `["afterSeq", "pattern"]` properties / `["pattern"]` required, plus `afterSeq`
    description check, acceptance of `{pattern, afterSeq: 0}` and `{pattern, afterSeq: 12}`,
    rejection of negative `afterSeq` and non-integer `afterSeq` (copy the `vcc_recall`
    `offset` reject pattern at `:183-192`).
  - Add an end-to-end tool-level page-walk check on the harness: >50 matching events →
    page 1 without `afterSeq` (footer advertises concrete `afterSeq`) → subsequent calls
    passing `afterSeq` until `no next afterSeq` collect exactly the set of durable seqs
    of matching messages with no duplicates.

### 2.3 Scope honesty (horizon vs page completeness)

`vcc_search` already calls `formatSearchReply(pattern, found, snapshotHorizonSummary(...))`
(`index.ts:1425`), which appends
`[search scope: retained snapshot only — horizon partial...; older evicted or aged tool-body content is outside snapshot retention]`
only when `horizon.partial === true` (`snapshot.mjs:1704-1708`, `recall-horizon.md` spec).

- Keep that function and suffix behavior intact (all existing `/vcc-status` and horizon
  selftests pass unchanged).
- Document in tool description and README that "no next afterSeq / all listed" means
  **all matching events currently in the retained snapshot** — if the horizon note
  reports partial horizon (`evictedSeqs > 0` or `agedToolResults > 0`), older evicted or
  aged-out tool bodies cannot match and are outside that completeness claim. Never claim
  whole-session L0 completeness.

### 2.4 TDD red→green vectors (`selftest.mjs` + `wiring-selftest.mjs`)

Write failing tests first, confirm they fail for the intended reason on `HEAD`, then
implement the minimum code to pass. New unit vectors in `selftest.mjs`:

1. `searchSnapshot` without `options` and with `omitted === 0` and `truncated === false`
   is **byte-identical** to pre-change expected strings (including differential parity
   with `engine/search.mjs` non-windowed cases).
2. `>50` matching events across distinct seqs: page 1 emits 50 hits, `omitted > 0`,
   concrete `next afterSeq=<50th seq>`; page 2 (`afterSeq`) starts strictly above that
   seq; walking to terminal emits the **exact set of matching durable seqs** with zero
   duplicates and zero skips — verified against brute-force filter over `cleanedMessages`.
3. Budget-pressure paging: small `maxRecallTokens` (e.g. 400) with many long-line matches
   → walk terminates in bounded steps, every cursor strictly increases, concatenated
   listed/cut seq accounting covers every matching seq (`listed ∪ cutSeqs` enumerated
   once), `cutSeqs` named for every `kept.truncated` block, and **never emits a
   non-advancing `next afterSeq`**.
4. `afterSeq` equal to high-water (`nextSeq - 1`) or beyond it → 0 new matches, terminal
   `no next afterSeq` receipt on first call (no infinite loop).
5. `afterSeq` ordering robustness: pass `cleanedMessages` with deliberately shuffled
   array order (same `vccSeq` values) → page sequence and `next afterSeq` values are
   identical to monotonic input (proves seq sort makes cursor order-independent).
6. Invalid `afterSeq` (`-1`, `1.5`, `NaN`, `Infinity`, `Number.MAX_SAFE_INTEGER + 1`) →
   throws the exact validation error (rejected by `vcc_search` schema at tool layer and
   by pure function).
7. Per-event >10 matching lines (`cappedLineSeqs`) and regex-vs-literal parity: page walk
   returns every matching event; receipt names line-capped seqs so model knows to use
   `vcc_recall query` (literal) or `offset` paging for remaining lines of that one event.
8. Aged (`aged: true`) and evicted seqs: searching a needle present only in an aged-out
   tool body yields `0` matches and `formatSearchReply` carries the horizon-partial scope
   note (`partial === true`); searching a retained younger body yields the hit and
   terminal page receipt. Never serves aged content.
9. Legacy unsequenced snapshot (`snapshotIsLegacy` true, `vccSeq` absent): either paged
   calls explicitly refuse with a clear `unnumbered/legacy snapshot does not support
   afterSeq paging` message **or** page over the positional fallback seqs with an explicit
   legacy label — decide one and pin in test (recommended: **allow positional fallback
   seqs with explicit legacy label in page receipt**, since `searchSnapshot` already
   prints those seqs today and `snapshotHorizonSummary` already flags legacy `partial`).
10. Determinism: identical input + `afterSeq` double-run produces byte-identical output;
    regex metacharacter literal search (`compileSearchPattern` fallback) unaffected.
11. Wiring (`wiring-selftest.mjs`): updated schema pins above + full multi-page tool walk
    across >50 tool/assistant rows + parity between `vcc_search` tool output and
    `formatSearchReply` direct call on the same `stored` envelope.

### 2.5 Docs and spec updates on Phase 1 implementation

- `README.md` — `vcc_search` tool arguments and cursor paging example; clarify exhaustive
  paging is over retained snapshot horizon (link `/vcc-status` horizon line). Do not alter
  persisted checkpoint marker or package name.
- `.vcc-brain/specs/recall-horizon.md` — add the `afterSeq` page receipt and
  completeness-scope contract (events vs lines vs horizon), noting legacy fallback
  behavior and unchanged `formatSearchReply` horizon suffix. (Do this **after** code lands
  green so spec states shipped truth in present tense.)
- `CHANGELOG.md` is generated by `scripts/changelog.sh` at release time — do not
  hand-edit `[Unreleased]` sections.

### 2.6 Phase 1 verification matrix and done criteria

- `npm run test` (engine + selftest + fidelity selftest — all pass, including new vectors
  that failed red before implementation).
- `npm run test:wiring` (`wiring-selftest.mjs`).
- `npm run typecheck` (`node --check index.ts` + server and TUI `tsc`).
- `npm run lint` (Biome on owned files; `engine/` untouched).
- `npm run bench:retention` and `npm run check:clones` (part of release validation — run
  to catch retention perf or helper-clone drift early; both scripts exist in `package.json`).
- `npm run lint:md` and `npm run lint` on changed files.
- Fresh `.dev-framework/review.md` (pattern-guardian/style-enforcer/code-reviewer battery
  per ODF standard profile — either ODF review-block battery or manual read-only battery,
  never both on unchanged scope), then `dev_framework_verify` PASS.
- Local commit only when owner/plan workflow permits (conventional `feat:` subject, docs
  and evidence only; never push; no release cut without owner request).

---

## 3. Phase 2 — Offline-first reference-aware snapshot payload retention study

**Scope boundary for this plan:** Phase 2 is **offline research only** until its
pre-registered gates pass and the owner explicitly approves a follow-up implementation
plan for a runtime config knob. Do **not** modify `ageSnapshotPayloads` behavior for
existing callers, `retainSnapshotMessages` defaults, `buildConfig`, or `configHash` in
Phase 2's offline deliverable.

### 3.1 Why naive `stepsAgo` is not the proposed product policy

Penro Part B already tested causal text-mention `stepsAgo` at equal body budget and found
it is **not** a general winner (`penro-loop-concept-borrows.md:170-231`). Re-running only
that comparison and shipping it would repeat a falsified hypothesis. The unproven,
plausible question left open by Part B/C is narrower:

> At **equal unaged payload byte budget**, can a policy that distinguishes
> **disk-reproducible `read` outputs** from **non-reproducible command/tool outputs**
> (and/or uses stronger causal signals than prose mentions) raise **exact-body
> availability for non-reproducible targets** without collapsing overall or cold-item
> coverage below best equal-byte positional retention?

### 3.2 New offline study script and determinism rules

- New standalone script `scripts/study-snapshot-payload-retention.mjs` (LLM-free, pure
  Node + `node:sqlite`/existing read-only DB access pattern used by
  `scripts/study-penro-concepts.mjs` Part C — reuse that script's exact DB read-only
  helpers/`query_only = ON` / fixed initial `max(rowid)` high-water snapshot approach;
  check existing imports before writing any new SQL helper).
- Follow `study-penro-concepts.mjs` discipline: deterministic double-run (`node` run
  twice → `cmp` byte-identical JSON output including fixed high-water), no wall-clock
  randomness (seeded PRNG only), aggregate-only reporting on real DB traces (**never
  print message text, file paths tied to user content, or secrets** — use opaque hashes
  or synthetic tag IDs for oracle targets).
- Put pure candidate policy functions inside the study script (or a pure helper module
  imported by the script and unit-tested with vectors in `selftest.mjs` only if/when they
  graduate to runtime). **Do not import anything from `archive/`** and do not touch
  `engine/`. Reuse production `ageSnapshotPayloads` / `retainSnapshotMessages` from
  `snapshot.mjs` for the positional baseline arms so baselines cannot drift from shipped
  behavior.

### 3.3 Policy arms (all compared at matched budget)

Each arm receives the running retained snapshot list and produces `{messages}` with
`aged: true` markers applied **monotonically** (already-aged parts never un-age).
Measure both matched-unaged-count parity and matched-unaged-bytes parity; headline
comparisons use **equal unaged body bytes** (matching Part B's budget-parity method, plus
an equal-byte-absolute budget cap across arms):

1. `pos-K` baseline grid: production `ageSnapshotPayloads(list, K)` for
   `K ∈ {20, 60, 100, 150}` (mirrors `SNAPSHOT_FULL_PAYLOAD_MESSAGES` family).
2. `best-equal-byte-pos`: for any candidate policy, the positional `K` (including
   fractional-free integer search over `K`) with **nearest unaged body bytes** (and
   report second-nearest bracketing `K-1`/`K+1` so a policy never wins only because it
   spent 8% more bytes — interpolate or require candidate ≤ baseline bytes for a win
   declaration). Pre-register the exact budget-matching rule in the script README header
   before looking at results.
3. `repro-split` (causal, zero extra state, zero read tracking): `tool-result` `name`
   classifies output into non-reproducible class (`bash`, command/shell tools, unknown
   non-file tools) vs disk-refreshable class (`read` tool — verified `part.name` values in
   local OpenCode DB aggregate audit first so classification covers real tool names in
   this environment). Keep newest `B_nonrepro` slots' non-reproducible bodies unaged while
   allowing `read` bodies older than a small floor `K_min` (e.g. `K_min` ∈ {8, 20} slots)
   to age first when budget binds; fill remaining budget by recency. Never age bodies
   younger than `K_min` slots regardless of class (protects active debugging loop).
4. `repro-split + causal touch` (causal, synthetic/replay touches only): same as (3) plus
   pins among non-reproducible bodies by smallest `stepsAgo` since last **causal tool
   touch** (re-run of the same command signature, or `tool-call` `input` overlap — never
   future demand events and never model prose mentions). If touches are only synthetically
   generated, label it synthetic-oracle-bounded.
5. Optional diagnostic upper-bound arm (explicitly non-causal / oracle-flagged, reported
   separately and never eligible for the product gate): perfect future-knowledge
   retention — upper bound on how much any retention policy could gain on that trace.

### 3.4 Workloads and demand oracles (honest proxies labeled as proxies)

Two suites, reported separately (never pooled into one flattering average):

- **Suite A — Synthetic falsification suite (re-run Part B regimes):**
  maintained short-lag, stale-signal boundary, and memoryless null from Part B, plus a
  **mixed-class workload** with non-reproducible (`bash`-like) and disk-refreshable
  (`read`-like) interleaved. Exact-tag oracle checks whether *that exact historical
  tagged body* is still unaged in the store (`result` non-null and contains tag, never
  merely a newer read of the same file).
- **Suite B — Replay over real local OpenCode session trajectories (read-only):**
  reconstruct cleaned tool-bearing message sequences from local session history up to a
  fixed high-water (read-only `query_only = ON`, aggregate-only outputs; do not write
  anything into user OpenCode DBs). Since real `vcc_recall` demand is not observable
  without live probes, use **three distinct pre-registered proxy demand oracles** and
  label each a proxy:
  - *Non-reproducible tail needles:* fixed synthetic tags planted into held-out replay
     Use **unique existing substrings already present in historical non-reproducible
     (`bash`) outputs** (hashed to opaque IDs for all reported output — never echoed in
     cleartext or modified in the replayed bodies), and measure exact-body coverage when
     a scheduled later demand event targets them at lags drawn from (i) short-lag
     empirical quantiles and (ii) the heavy right tail (60–300 message rows from Part C's
     empirical repeat-gap quantiles). Because needles are existing substrings, no
     historical body text is altered by planting tags.
  - *Reproducible `read` control:* same for `read` outputs, verifying `read` outputs need
    less protection at equal budget (a prediction that can itself fail).
  - *Uniform cold-demand baseline:* uniform random retained `bash` body at each step —
    tests cold-item displacement cost.
  - Explicit caveat section in results doc: proxy tag-needle demand ≠ real model
    `vcc_recall` invocation rates (Part C caveat `penro-loop-concept-borrows.md:256-263`),
    and a fresh disk `read` or re-run `bash` can sometimes substitute — exact-body
    coverage measures *snapshot recoverability*, which is the offline L0/L1 metric, not
    end-task accuracy.

### 3.5 Monotonicity and horizon-contract invariants (must all hold or arm is disqualified)

Tested on 100% of replayed steps for every non-oracle arm:

1. Monotonic aging: once a part is `aged: true`, it stays `aged: true` and `result: null`
   in every subsequent snapshot (no resurrection from nothing, no oscillation).
2. Non-`tool-result` parts are byte-identical to positional baseline; only `result` and
   `aged` on `tool-result` parts differ.
3. Envelope size stays within existing guardrails: measure mean/p95/max envelope bytes via
   `snapshotWriteBytes` (`snapshot.mjs:1744`) — median and p95 `MAX_SNAPSHOT_WRITE_BYTES`
   (1 MB warn) crossing rate must not increase vs positional-60 on the same traces.
4. `vccSeq` values and `rawSeqs` alignment untouched by policy (policy receives and
   returns same row identities in same order).
5. Recall on an aged part still yields the existing explicit `[payload aged out]` /
   aged fail-closed receipt (`recall-horizon.md` spec), and on an unaged part recalls
   byte-exact text — verified with existing `recallFromSnapshot` selftests plus study
   spot-checks.

### 3.6 Pre-registered decision gates (written before running Suite B results)

Freeze numeric thresholds in the script before executing Suite B (record commit hash
of pre-registration before results, or write pre-registration section with hash prior
to run — no remote push needed). Recommended thresholds to confirm before freezing:

- **Go (justifies proposing an opt-in, default-off runtime flag in a separate plan):**
  a causal arm beats `best-equal-byte-pos` (and the positional `K` grid) on target
  non-reproducible cohort exact-body coverage by **≥ +5 percentage points absolute**
  overall and on the heavy right-tail lag cohort, across **both** synthetic mixed-class
  and ≥2 distinct real-trace replay families, with **no** regression worse than **1
  percentage point** on memoryless-null overall coverage or stale-signal overall
  coverage vs equal-byte positional, **and** all §3.5 invariants green.
- **Null / reject (default outcome accepted):** if gates fail, record a null or
  regime-bounded negative verdict document (`docs/research/snapshot-payload-retention-verdict.md`)
  with the full arm tables, add no runtime knob and no config key (following precedent of
  Live Compact #3 non-borrow in `live-compact-135-audit.md` and `elidePriorCheckpoints`
  default staying `false` after the stock-cap pilot).
- **Storage/perf sanity:** linear or near-linear per-refresh overhead (pure JS pass over
  ≤500 retained rows); measure refresh CPU ms mean/p95 on Suite B so retention policy
  never becomes a hook-latency tax.

### 3.7 Follow-on (NOT authorized by this plan — separate approval needed)

If and only if Phase 2 passes its pre-registered gate and the owner approves a runtime
follow-up:

- Add an opt-in config key (provisional name e.g. `snapshotPayloadPolicy: "positional" | ...`,
  default `"positional"`, exact string validated in `buildConfig`) — noting explicitly
  that any new `buildConfig` key changes `configHash` (`adapter.mjs:594`) and must be
  documented as such.
- Update `specs/recall-horizon.md` and README defaults only after implementation is green.
- Optional live pilot on OpenCode only: pre-registered A/B with explicit owner approval,
  `--model`, cwd `examples/`, and the **unconfounded protocol** from
  `docs/research/tool-payload-horizon-verdict.md` (on-disk source files deleted and
  read/shell for the target files denied so models cannot silently refresh from disk
  instead of `vcc_recall` — otherwise the quiz confound documented in
  `keep-tail-tier-a-live-verdict.md` recurs). Compare L0/L1 byte-exact recovery,
  `vcc_recall` call count, uncached input tokens / `cache.read` share, and fabrication rate
  separately (three metric families — never merge into one score).

---

## 4. Execution order and dependency graph

1. **Phase 1 first** (self-contained; no dependency on Phase 2):
   - Step 1.1: read `selftest.mjs` search parity helper to confirm how intentional footer
     differences from `engine/search.mjs` are filtered in differential parity tests.
   - Step 1.2: write §2.4 red tests in `selftest.mjs` and `wiring-selftest.mjs`; run and
     record failing output (red evidence).
   - Step 1.3: implement `searchSnapshot` `options.afterSeq` wrapper in `snapshot.mjs`
     (no `engine/` edits) and `vcc_search` schema/description/4th-arg wiring in `index.ts`.
   - Step 1.4: run narrow tests → full §2.6 verification matrix → fresh review battery +
     `.dev-framework/review.md` → `dev_framework_verify` PASS.
   - Step 1.5: update `README.md` and `.vcc-brain/specs/recall-horizon.md` (and
     `.vcc-brain/index/index.md` if new research docs added); re-run `lint:md` after last
     doc edit; commit locally (`feat:` conventional subject; no review artifacts, no push).
2. **Phase 2 second** (independent offline study; benefits from Phase 1 merged so any
   cursor-aware search simulations use production code, but not blocked on Phase 1's
   live adoption — Phase 1 needs no live pilot):
   - Step 2.1: verify local DB read-only helper reuse in `scripts/study-penro-concepts.mjs`
     (Part C) and real `tool-result` `name` distribution aggregate.
   - Step 2.2: write study script with pre-registered thresholds frozen in code; commit
     script locally first with `test:` subject (precedent `efb5887 test: add offline
     snapshot payload-horizon benchmark`) **before** executing Suite B so pre-registration
     commit timestamp precedes all result files. (`docs:` for study scripts/docs also has
     precedent in `b5124a3`.)
   - Step 2.3: run double-run determinism check, Suite A and Suite B, write verdict doc
     (`docs/research/snapshot-payload-retention-verdict.md`) with observed tables (go or
     null per §3.6), update `.vcc-brain/index/index.md`, run full gate (`typecheck`,
     `test`, `lint`, `lint:md`), fresh review.md, verify, commit with `docs:` subject
     (precedent `b5124a3`).
3. **Stop points:** Phase 2 null outcome is a complete, valuable deliverable. Phase 3
   (runtime flag / live pilot / any release cut or tag push) waits for a fresh owner ask.

## 5. Risks and mitigations summary

| Risk | Mitigation |
|---|---|
| Cursor advances past a budget-cut hit whose body was lost | Track and emit `cutSeqs` (and guard header presence in `kept.text`); never emit non-advancing cursor; `vcc_recall type:"seq"` guidance names exact seqs. |
| Model mistakes "no next afterSeq" for whole-session completeness | Explicit scope wording in receipt/tool description; keep `snapshotHorizonSummary` suffix on partial horizon; spec documents event vs line vs horizon completeness. |
| Intentional non-paged omitted-footer change breaks byte-parity pins | Keep non-truncated/non-omitted default byte-identical; update parity test allowlist explicitly with red→green record. |
| `afterSeq` schema addition breaks pinned `wiring-selftest.mjs:201` | Planned deliberate update with optional-field reject/accept/description vectors. |
| Phase 2 repeats falsified `stepsAgo` claim or beats only a weak baseline | Compare against best **equal-byte** positional `K`; re-include Part B stale-signal and memoryless null falsification suites; pre-register thresholds before Suite B run. |
| Phase 2 claims real recall gains from repeat-read proxies | Label proxy oracles explicitly; use exact historical tagged-body oracle; defer any live claim to an approved unconfounded `vcc_recall` A/B with disk sources isolated. |
| Scope creep into `engine/`, checkpoint text, or `configHash` | Wrapper-only in `snapshot.mjs`/`index.ts` for Phase 1; offline-only script for Phase 2; zero `buildConfig` additions during this plan. |

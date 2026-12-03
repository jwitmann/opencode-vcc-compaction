# Engine improvement findings

Date: 2026-12-03. Scope: `engine/` (`tokenize.mjs`, `compile.mjs`,
`recall.mjs`, `search.mjs`, `session-compat.mjs`) plus engine/adapter
plumbing (`adapter.mjs`, `snapshot.mjs`). Two audit passes consolidated;
duplicates merged.

Constraint: `engine/` is a verbatim upstream port pinned by byte-identical
selftest goldens (`engine/selftest.mjs`). Items marked **golden-safe** change
no fixture output. Items marked **golden-breaking** need a documented
deviation, a design note, and golden updates — do not bundle them with
safe fixes.

## 1. Correctness bugs (golden-safe unless noted)

### 1.3 `excerptToolResult(body, 0)` returns the full text

`engine/compile.mjs` (`excerptToolResult`):

```js
if (budget <= 0 || !overBudget) return text;
```

A zero budget short-circuits to *untruncated*; `truncateTokens` handles 0
correctly (note only). Return the elision marker for `budget <= 0`.

### 1.6 Foreign-shape config bugs in `compileNodes`

`engine/compile.mjs` (~line 521): `toolArgTools: "read"` (string) turns
`argTools.includes(name)` into a substring check; `hideTools: "read"` turns
`new Set("read")` into `{'r','e','a','d'}`; non-array `noisePatterns` iterates
chars. Guard with `Array.isArray` + string-element filtering (the adapter
already does this; the engine should too).

### 1.7 Tiny-budget excerpt overshoot

`excerptToolResult`: `headLimit = max(8, half)`,
`tailLimit = max(8, budget - head)`. Any budget under 16 emits up to ~16
tokens. Stats count actuals so the cap holds, but the knob lies below 16.
Scale floors proportionally or document the minimum effective excerpt.

## 2. Robustness / hardening

### 2.2 `session-compat` trusts non-arrays

`hasSessionEventAccess` returns true for any non-null `events`, and
`sessionEvents` returns it verbatim. `events: 42` passes the probe, then
`sessionEventAt` throws on `for…of 42` inside `recallSession` (no try/catch).
Add `Array.isArray` guards in both functions.

### 2.3 `parseToolArguments` assumes a string

Non-string input (already-parsed object from a direct caller) stringifies to
`"[object Object]"`, fails to parse, and silently degrades the one-liner to
name-only. Return as-is when the input is already an object.

### 2.7 Recall budget `NaN` degrades to unlimited

Snapshot wrappers validate budgets; raw `recallSession` does not. `NaN`
flows into `Math.max(32, NaN)` → `NaN` comparisons → unlimited output.
Coerce invalid budgets to the default.

### 2.8 Smaller robustness items

- `oneLineArg`: whitespace-only first line (`"  \nbar"` → `"  "`) survives;
  pick the first non-blank line and pre-cap huge single-line args (~500
  chars) before `truncateTokens` sees them.
- `sanitize`: leaves `\uFEFF`/`\u200B`, drops numeric text. Coerce numbers,
  strip zero-width chars.
- `debugLog` fires both `debugSink` and `console.error` — every debug line
  logs twice when a sink is installed.
- `COMPILER_REV` (`vcc-compilation-debug-2`) and `dsh-compaction-vcc` log
  prefixes are stale branding from the port.

## 3. Performance (bench-relevant, all golden-safe)

### 3.1 `truncateTokens`/`tailTokens` tokenize the whole string for tiny limits

`text.match(TOKEN_RE)` allocates the full token array, then the loop breaks
after `limit`. A 1 MB tool result with an 8-token budget pays full
tokenization. A streaming cut (manual `exec` loop, same token definition,
early break) is the single biggest engine win. Measure with
`scripts/bench.mjs` before/after.

### 3.2 Cap passes are O(n²)

Each drop does `findIndex` (O(n) scan) + `splice` (O(n) shift). At bench
scale (~50k entries, mostly tool rows) Phase A alone shifts ~10⁸ elements. A
single stable-partition pass yields the identical drop set
(oldest-low-value-first) in O(n).

### 3.3 Rescale loop recompiles identically after flooring

Once budgets hit `BUDGET_FLOORS`, `scaleBudgets` is a fixed point, but the
loop still burns up to 3 full recompiles. Break when budgets stop changing.
Related: the loop only scales *text* budgets, so tool-result-dominated
overage recompiles byte-identically 4× before elision does the real work —
skip straight to elision when text budgets are already floored.

### 3.4 Double/triple tokenization everywhere

- `estimateEntryTokens` = `countTokens` (full tokenize) +
  `estimateDeepSeekTokens` (full char scan): two passes per call.
- `compileNodes.pushEntry` re-estimates text just truncated (same string
  tokenized twice per entry); the cap passes re-estimate dropped text just
  to subtract it.
- `recallSession`: truncate (tokenize) → estimate (tokenize) → final
  `reduce` re-estimates everything (tokenize #3). Same per-hit pattern in
  search.
Thread computed counts through entries instead of recomputing. Pure
plumbing, no output change.

### 3.5 Search scans every line of every event

A 1 MB tool result splits into ~10k lines, each regex-tested, though only
the event-level hit + first 10 lines matter. Stop scanning an event after 10
matched lines (note: the `more` count becomes approximate — gate behind a
decision) and prefer the literal fast-path from 2.6.

### 3.6 `findMemorySnapshotSpans` allocates per block

`text.slice(cursor, close)` per memory block plus closure-allocating
marker search per iteration. Use a `lastIndex`-bounded regex over the
original string. Minor at current checkpoint sizes; note for growth.

## 4. Adapter ↔ engine plumbing gaps

### 4.1 Documented engine knobs are unreachable

`compileNodes` reads `elideSourceKinds`, `toolKeyFields`/`toolArgTools`,
`elideCheckpointInjectedBodies`, `stripNoiseXml`, but `adapter.mjs`
`buildConfig` never sets them (always `undefined` → defaults). In production
elision is permanently off and tool vocabulary is permanently default.
Either wire them through `opencode.jsonc` options or remove the paths.

### 4.2 `checkpointOrdinals` is never built

`compileRegion` reads `config.checkpointOrdinals?.get(seq)` for dropped
checkpoints, but nobody constructs the Map — markers always degrade to
`@ seq N`. Build ordinals from checkpoint seqs in the adapter or drop the
feature.

### 4.3 Multi-result tool messages link the first part only

Documented in the adapter; the remaining results compile as text but are
unreachable via `result N` pointers. Synthesizing per-part seqs would break
contiguity — parked, not proposed.

## 5. Deferred / golden-breaking (do not bundle with safe fixes)

- **Tokenizer splits surrogate pairs** — selftest pins
  `tokenize("a😀b") === ["a","\ud83d","\ude00","b"]`; emoji counts as 2
  tokens. Code-point-aware tokenization changes every downstream count.
  Major-rev only.
- **CJK coverage holes** — `isCjkChar` misses Extension B–F
  (`0x20000–0x3FFFF`), Yi, Tibetan, Mongolian, and others. Affects density
  weights for those scripts only.
- **Grapheme-unsafe truncation** — `completeCodePointAt*` fixes surrogate
  halves but splits ZWJ sequences, flags, and combining marks.
  `Intl.Segmenter` (available at the Node 18 engine floor) would fix it.
- **`frameCheckpoint(entries, headerLine, introLine, …)`** — signature order
  (header-then-intro) contradicts body order (intro-then-header). Options
  object would fix; the positional adapter call makes it breaking.

## 6. Suggested batches

1. **Correctness batch (golden-safe):** 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.4 —
   each with a new selftest vector proving before/after.
2. **Perf batch:** 3.1 (streaming truncate, bench before/after), then 3.2,
   3.3, 3.4.
3. **Plumbing decision:** 4.1, 4.2 — wire or remove; needs an owner call
   before code.
4. **Parked:** section 5 items plus 4.3.

## 7. Status

Partially implemented 2026-12-03: 1.1, 1.2, 1.4, 1.5, 2.1, 2.4, 2.5, 2.6 are done
with vectors (see `engine-improvements-plan.md`); their sections were deleted per the
shrink-to-empty convention. Resolve a remaining item the same way.

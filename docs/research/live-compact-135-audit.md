# Live Compact 1.3.5 code audit: long-line search windows and `vcc_recall` query/offset

**Status:** implemented and verified offline (2026-12-29). Code changes: #1
match-centered long-line windows + honest search receipt in `searchSnapshot`
(`snapshot.mjs:2310`) and #2 optional `query`/`offset` windowed recall in
`recallFromSnapshot` (`snapshot.mjs:2002`) and `vcc_recall` (`index.ts:1362`).
`engine/` remains verbatim and untouched.

## 1. Provenance and scope

- Audited upstream `v1.3.5` release tarball (`lc.tgz` unpacked to
  `/tmp/lc-1.3.5-audit/package`, temporary only, never imported by the repo):
  GitHub asset SHA-256 `69ccc3a2543dfe0a1a604ca18e04e1c9fd017aa590358240ff8ff4d39f987a9b`
  matched the locally computed digest.
- Followed releases `v1.3.4` (2026-12-27) and `v1.3.5` (2026-12-28) plus the
  post-tag `1M` benchmark README/chart commit `4f818ba`. Prior repo review in
  `recall-recovery-and-fork-fallback-plan.md` covered through `1.3.3`.
- Tarball ships source modules and no test suite. Benchmark claims were treated
  separately from code facts (1M chart had README + PNG only, no per-task JSON;
  LongDS gain was efficiency `-36.67%` input with `L1=135 / L2=103 / L3=0`, not
  accuracy `41.38% -> 42.76%`). This audit traced implementation code directly.
- License note: package is MIT, but `penro-structure-view.js` and
  `penro-tables.js` carry Apache-2.0 Penro Loop derivation headers. Our changes
  are clean-room written in `snapshot.mjs` (no upstream code copied).

## 2. Code findings in Live Compact 1.3.5 (tarball-relative paths)

### 2.1 Verbatim JSON / numeric-table previews (`penro-json-fields.js`, `penro-structure-view.js`, `penro-tables.js`)

- `jsonFields` (`penro-json-fields.js:4`) validates with `JSON.parse` and indexes
  **source spans** (`{start, end}`) rather than JS values, decoding only keys so
  escaped aliases collide and large integer/float spelling never rounds through
  `Number`. Refuses input >200,000 chars, depth >32, >8,192 fields, or duplicate
  keys. Output slicing is raw `text.slice(start, end)` (`jsonSample`,
  `penro-structure-view.js:8`, cuts only between complete lexer tokens and
  appends `… [partial]`). `jsonArrayEdges` (`:25`) emits verbatim First/Last row
  slices (≤500 chars each).
- Readable archive views (`pretty`, `readable`, `recoverBody`,
  `penro-structure-view.js:49-115`) insert whitespace/newlines for readability
  while storing exact whitespace gaps under an `@@json-layout` header and split
  >3,000-byte lines into `@@continued N` JSON-encoded ≤1,000-byte chunks, so
  `recoverBody()` reconstructs exact original bytes. This exists to satisfy
  their line-based disk archive reader — unnecessary for our JSON-string
  message snapshot store.
- `tablePreview` (`penro-structure-view.js:138`) is narrow: 3–4,096 rows, ≤32
  columns, numeric values only, row spans ≤320 chars, and flags **exactly one
  interior key-set/width outlier row** (refuses when the variant is the last row).
- `{{i}}` range templates (`penro-tables.js:56` `template`, `:101` `ranges`,
  `:144` `numericTable`) compress only runs where changing digits literally equal
  the **0-based** array index `i`, and re-verify every row via source-slice
  `replaceAll` reconstruction. Verified experimentally: 0-based `{row:0..4}`
  compresses; 1-based `{row:1..5}`, `{row:i,v:i+10}`, and ordinary float tables
  return `{complete:false}` or `undefined`. `envelope` (`penro-tables.js:75`)
  preserves non-array sibling fields verbatim via `{{rows:k}}` placeholders.

### 2.2 Long-line `hit` windows (`penro-vault.js:329-405`)

- `matchWindow` (`:329`) emits a UTF-16 surrogate-safe slice of
  `[max(0, matchColumn - 128), min(len, matchColumn + query.length + 192)]` plus
  `{line, column, matchColumn, more}`. `readArchive` (`:340`) keeps `query` as a
  **literal** line filter and deliberately leaves `nextOffset`/`nextColumn`
  paging sequential so concatenating pages never loses lines; when row trimming
  removes the match from a first-page segment it attaches `result.hit`.
- Budget guard (`:391-397`): if adding `hit` breaks the ~3,900-token page budget
  and empties `row.text`, `hit` is dropped and the paging row is kept — the hint
  can never corrupt paging. Our `searchSnapshot` windowed footer borrows this
  principle: hints/snippets never promise recovery when budget cuts occur.

### 2.3 Provenance `evidence` and incremental fork cursors (`penro-evidence.js`, `penro-inheritance.js`)

- `evidenceBindings` (`penro-evidence.js:15`) and `findEvidence` (`:72`) bridge
  folded/cut cards back to original disk-shadow archives by walking host
  replacement headers (`sourceEventSeqs`/`shadowedSeqs`/prune ranges), capped at
  4 proofs / 256 seqs / 256 KB, refusing seeded/forked/subagent sessions or
  surfaces >4,096 nodes, requiring a **unique** match across candidates, and
  re-checking `session.seq` after async reads. This solves disk-shadow provenance
  indirection we do not have: our snapshots store verbatim retained messages
  addressed by durable `vccSeq`.
- `penro-inheritance.js:77` keeps a one-entry `WeakMap` cursor scanning 256 host
  events per page with post-scan `session.seq`/`inheritedEventCount` verification.
  Our fork parent fallback does not scan event logs at recall time — it checks
  `lineage.seededSeqs` and reads the retained parent snapshot map directly.

## 3. Verified defect on our pre-change code (read-path reachability)

Before changes, on one retained unaged ~360 KB tool result on a single line
(`"a1b2".repeat(40000)` + `CANARY_CODE=ZX-901-ALPHA` + `"c3d4".repeat(40000)`):

- `searchSnapshot` returned `totalMatches: 1`, `hitLen: 16044` of leading `a1b2…`
  and `needleVisibleInOutput: false` (engine `TOKEN_RE` treats alternating letter
  and digit runs as separate tokens so `a1b2` costs ~1 token/char, exhausting the
  16,000-token budget after ~16 KB).
- `recallFromSnapshot` on that seq returned `truncated: true`, `textLen: 16050`,
  `needleInRecall: false` (`engine/recall.mjs:306` head-only `truncateTokens`).
- `vcc_recall` schema accepted only `{type, id}`, so neither `vcc_recall` nor the
  `/vcc-recall` command could reach the needle, while the search footer still
  advised `use recall with a (seq N) pointer to restore any hit's full original
  content`.

The snapshot bytes were **not** lost — this was a read-path blind spot inside the
retention horizon, and the earlier "within-retention recall is lossless" claim was
only proven for entries fitting the recall budget.

## 4. What shipped (#1 and #2) — exact contracts and non-goals

### #1 Long-line search windows + honest receipt (`snapshot.mjs:2310`)

- `searchSnapshot` is a **single-pass** loop over `makeSnapshotSession` events using
  engine `compileSearchPattern` + verbatim `truncateTokens` for block budgets —
  it does not run `searchSession` and discard its rendering (one matcher, one
  budget authority, one regex scan per line). Pre-windowing inside
  `deriveEventMessage` was deliberately avoided for search because
  `searchSession` re-tests each rendered line against the pattern, and adding
  a range label could break end-anchored regexes like `needle$` and drop the
  hit. Matched lines ≤800 chars keep `N: text` byte-identical; matched lines
  >800 chars render a ≤700-char window around the match (regex via
  `pattern.exec`, literal via escaped `iu` regex — never lowercased index math
  or `indexOf(pattern.source)`), labelled `[chars A-B of L]`, surrogate-safe.
- Each block is passed through verbatim `truncateTokens(block, budget, "search
  budget")` and decrements `budget` by `estimateEntryTokens(kept.text)` exactly
  like `engine/search.mjs:138-140`, so tiny budgets cannot bypass the cap and
  `truncated` always agrees with `kept.truncated` / hit or budget exhaustion.
- When windowing or budget truncation occurred, the unconditional "restore
  any hit's full original content" footer is replaced by `vcc_recall`
  `query`/`offset` guidance. Non-windowed differential selftests pin all
  structured outputs byte-identical to engine `searchSession` (and full text
  byte-identical on uncut short-line searches). `engine/` untouched.

### #2 Windowed `vcc_recall` (`snapshot.mjs:2002`, `index.ts:1362`)

- `recallFromSnapshot` gains optional 5th argument `options: { query?, offset? }`.
  Omitted/`{}` takes the exact prior `recallSession` path (all prior tests and
  callers unchanged). `vcc_recall` schema adds optional `query` (string, schema-checked 1–500
  chars) and `offset` (schema-checked safe integer ≥0); `type`/`id` remain the
  only required fields. Slash `/vcc-recall` is unchanged. Direct JS callers
  passing invalid options get `[invalid recall window: ...]` with `recalled: 0`.
- Offsets are 0-based UTF-16 code-unit offsets into the message's **projected
  text** (`projectMessageText`, excluding `[seq N: role]` header). `query` is an
  escaped **literal** case-insensitive substring (never regex; 1–500 chars) and
  `offset` is the position from which `query` search begins. Match windows start
  240 chars before the match for context; `offset`-only windows start at `offset`
  (or 1 code unit later if a manual `offset` landed mid-surrogate, so slices never
  split a surrogate pair; `next offset` values always sit on pair boundaries).
  Under an extreme tiny-budget char-ceiling cut inside a pure leading whitespace
  run (where `truncateTokens` rstrip even removes the header newline), the reply
  emits an explicit non-range `whitespace-only cut skipped chars A-B (all
  whitespace, 0 non-whitespace skipped); next offset=B` receipt advancing to
  the first non-whitespace char rather than a fake `chars A-B` slice range.
- Implementation pre-slices each projected body inside a `deriveEventMessage`
  wrapper and still delegates token budgeting, 5,000-seq request caps and
  `missing` placeholders to verbatim `recallSession`. Because
  `truncateTokens` may further trim a slice on small budgets, `recallFromSnapshot`
  computes exact emitted char length from the returned entry body (stripping only
  the known `...(truncated from recall budget)` suffix, which remains in `text`)
  and appends exact trailers:
  `[window: seq N chars A-B of L; query match at chars M-K; next offset=B]`
  (or `end of message reached`). Feeding `next offset` into the next call reads a
  contiguous prefix with no skipped bytes. To keep batch trailers from stacking
  unbudgeted tokens on top of full-budget bodies, a bounded note reserve
  (`min(2000, max(96, approxSeqs*48))` tokens, bodies budgeted to the remainder)
  caps `noteText` via `truncateTokens(..., "window notes budget")` and flags
  `truncated: true` plus a narrow-range hint if notes themselves were capped.
- Fail-closed / non-misleading states stay distinct: expired/evicted seqs keep
  the `has expired` rewrite, now applied **per standalone entry in `out.entries`**
  (`rewriteExpiredRecallText`, `snapshot.mjs:2166`) instead of splitting `out.text`
  on `\n\n` — so a literal paragraph `[seq K: not found in this session]` quoted
  inside a recalled slice is never rewritten and `A-B` ranges stay byte-exact
  (this also removes the pre-existing ambiguity on plain recalls); `query` miss on a retained seq emits
  `[query not found at or after char offset O (text length L)]` with
  `missing: 0`; `offset > L` emits `past end of message`; invalid options return
  `[invalid recall window: ...]` with `recalled: 0` and never throw (this
  soft receipt is for direct `recallFromSnapshot` JS callers; the `vcc_recall`
  tool schema rejects invalid `offset` and out-of-range `query` at decode time).
- Windowed `vcc_recall` calls read the session's retained snapshot only and
  **skip fork parent fallback** (`index.ts`) so the fork-parent contract (only
  full, non-truncated, provenance-exact parent bodies are ever substituted) is
  preserved. Compaction `RECALL_GUIDE` lives in verbatim `engine/compile.mjs` and
  is unchanged; discovery comes from the `vcc_recall` tool schema and the
  `vcc_search` guidance footer.
- Non-goal: #1/#2 do not extend the retention horizon (`snapshotMaxMessages` /
  `snapshotFullPayloadMessages`) and never recover aged `[payload aged out]` or
  evicted content.

## 5. Test grounding and performance

- Red before implementation: `node selftest.mjs` failed **15** new assertions
  (exit 1) with default-recall and short-search regression sentinels green;
  `node wiring-selftest.mjs` failed **6** new assertions. One intermediate test
  bug (selftest `check(name, actual, expected)` signature) was corrected and
  clean red re-confirmed before implementing.
- Green after implementation: `npm run typecheck`, `npm test` (engine selftest,
  `selftest.mjs`, `fidelity-selftest.mjs`), and `npm run test:wiring` all exit 0;
  `npm run lint` passes with no warnings. New vectors cover deep literal and
  regex long-line windows, regex source ≠ match text, tight search budgets,
  short-line footer stability, query seek byte-exactness, contiguous `offset`
  paging concatenation, `query`+`offset` lower bound, query miss vs expiry
  separation, past-end offset, invalid option rejection, surrogate-pair
  boundaries, expired seq under window options, non-window differential parity
  vs engine `searchSession` (including tight budgets and maxHits caps), literal
  placeholder paragraphs inside slices, regex-metachar literal queries,
  `offset === length` / `offset: null`, tiny search budgets, budget-capped batch
  window notes, whitespace-heavy contiguous paging, Effect schema acceptance and
  negative/fractional offset + bad query length rejection, and end-to-end tool execution.
- Throughput check (500-message ~554 KB snapshot envelope, 10-run averages):
  `searchSnapshot` ~4.07 ms, windowed `recallFromSnapshot` ~1.28 ms. Linear scan
  of retained snapshots is already millisecond-scale.

## 6. Evidence on "#3" (the ideas recommended NOT to borrow)

On the original recommendation list, **#3 was the group labelled "Skip
borrowing"** (`@@json-layout`/`@@continued` wrappers, `{{i}}` row-index table
templates, host replacement-chain `evidence` walkers, fork event-log scan
cursors). Reproducible aggregate-only measurement script:
`node scripts/analyze-json-table-borrows.mjs` (read-only SQLite `query_only=ON`,
never prints message content; optional `--db` / `--parts` / `--lc-tables` flags;
dev-only script requiring Node ≥22.5 for `node:sqlite` — plugin runtime keeps
`engines: ">=18"` and never imports `node:sqlite`).
Observed 2026-12-29 over the most recent 10,000 OpenCode `part` rows:

```json
{
  "dbAvailable": true,
  "lcAvailable": true,
  "partsScanned": 10000,
  "toolOutputs": 2360,
  "largeToolOutputs": 468,
  "numericTableComplete": 0,
  "numericTableSaving25": 0,
  "parsedTopArrays": 4,
  "uniformNumericArrays": 1,
  "indexRunTemplateArrays": 0,
  "toolOutputsWithLineOver800": 13,
  "toolOutputsWithLineOver16K": 0
}
```

A wider aggregate scan of the most recent **50,059 tool outputs** separately
counted lines >16,000 chars in **7** (~0.014%, ~1 in 7,150 tool outputs), lines
>800 chars in **344** (~0.69%), and bodies >64 KB in **3**. The 7 very-long lines
sit deeper than the latest 10,000 `part` rows (hence 0 in the 2,360-tool-output
window above — reported explicitly so the denominators are not conflated).

What this proves and does **not** prove, per #3 item:

- **`{{i}}` table templates:** measured **0/468** large real outputs produced a
  complete verified `numericTable` result (let alone ≥25% size savings), and 0
  uniform numeric arrays had 10-row 0-based index runs. On this corpus the
  narrow rule pays off **0%** of the time. *Falsifiable revisit condition:* a
  corpus (e.g. scientific JSONL logs or numerical benchmark output fixtures)
  where ≥5% of large tool outputs verify byte-exact index runs with substantial
  measured compression and downstream recall/quiz accuracy holds at equal or
  lower input tokens.
- **Token-boundary JSON clipping (`jsonSample`):** avoids rounding big integers
  and cutting mid-number/mid-escape in previews. Our compile tool-result
  previews are explicitly text excerpts and `vcc_recall` restores exact bytes
  (now reachable anywhere via #2 for large entries). In the 10,000-part sample,
  an 800-char boundary slice on the few long lines never landed inside a
  multi-digit number (0/13, very small denominator — weak evidence either way).
  *Falsifiable revisit condition:* an offline replay on real sessions showing
  a measurable rate of corrupted numeric values in *non-recovered* excerpts and
  a model accuracy gain from token-boundary JSON previews vs current excerpts.
- **`@@json-layout` / `@@continued` view wrappers:** require a line-based
  archive reader with 2,048-token per-line limits. Our snapshots store JSON
  strings and #2 slices by character offset directly; no compatible target seam
  exists to justify proof on our architecture.
- **Host replacement-chain `evidence` walkers and fork event-log cursors:** our
  snapshot lookup measured ~4 ms for search and ~1.3 ms for windowed recall on a
  554 KB envelope. *Falsifiable revisit condition:* a measured latency/profile
  regression on retained-500-message sessions that our current O(snapshot) scan
  fails to meet — not a property of upstream's disk-vault architecture.

## 7. Review battery resolutions (2026-12-29)

Manual read-only battery (pattern-guardian, style-enforcer, code-reviewer; DSH
subagents, reports consolidated before completion):

- **pattern-guardian (1 Blocking, 2 Should-fix, notes):** Blocking dual-pass
  search (running `searchSession` then discarding its rendering for a competing
  rebuild loop) → replaced by the single-pass `compileSearchPattern` +
  `truncateTokens` loop with differential engine-parity tests. Literal/regex
  position lookup unified (no `exec` duck-typing, no `.trim()`, no
  `toLowerCase()` index math). `windowSession` reduced to spread + only
  `deriveEventMessage` override; `index.ts` passes plain
  `{ query, offset }`; script `flagValue` and Node-version notes tightened.
- **code-reviewer (1 Blocking, 2 Should-fix, notes):** Blocking placeholder
  rewrite on multi-paragraph `out.text` → per-entry exact placeholder match in
  `out.entries` (with regression vector). First-line budget bypass and
  `truncated` mismatch in rebuilt search → eliminated by delegating every
  block to `truncateTokens`. Unbudgeted batch window notes → bounded
  `noteReserve` budget with honest `truncated` flag and recomputed exact
  `tokens`. Test gaps (metachar query, `offset: null`, `offset === length`,
  whitespace paging, batch note cap) added.
- **style-enforcer (0 Blocking, 3 Should-fix):** doc JSON snippet missing
  `dbAvailable`/`lcAvailable` → added verbatim; script JSDoc `0/-` claim and
  flag list → corrected; redundant pass-through methods on `windowSession` →
  removed. Notes on `-33` magic length → `RECALL_TRUNCATE_MARK` imported by
  selftest; README `lineLength` placeholder → `L`. Follow-up counterexample review caught `truncateTokens` rstrip removing the
  header newline on a 300-space pure-whitespace slice at tiny budget 40
  (producing false `chars 0-13` range and `next offset=13`); fixed by stripping
  marker from whole entry before header match, exact `header` length slicing,
  and explicit non-range `whitespace-only cut` receipts with verified next
  offset. Reconfirmed closed by pattern-guardian. Full verification re-run by lead after every fix.

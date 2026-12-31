# Notes

Parked side findings observed during other tasks. Triage and spin off
dedicated tasks as needed.

Format: append a one-line entry under a dated `## YYYY-MM-DD` heading —
`- [location] short description (found while: <task>)`. No analysis, no
proposed fixes, no questions in this file. When a finding is resolved,
delete its entry (no `FIXED:` annotations; this file holds open findings
only, so empty is the healthy steady state).

## 2026-12-08

(none open)

## 2026-12-27

(none open)

## 2026-12-28

(none open)

## 2026-12-30

- [adapter.mjs:160 / snapshot.mjs:1823] `projectResultValue` renders `type === "error"` object `value` (`{ error: { message, type }, content }`) as `[error] [object Object]` via `String(value)`, which also makes `vcc_recall` return `[error] [object Object]` and `vcc_search` match 0 hits for error message text (found while: diagnosing `ses_d3a8582d2ffe2raedeNpRokEz4` compaction incident; recall/search impact proven in `docs/research/upstream-head-impact-audit.md` F1)

## 2026-12-31

- [index.ts:1539] `vcc_recall` description claims `tools.vcc_recall` returns `{content: string}` in Code Mode, but host `resultValue` returns a `string` (or `null`); both `vcc_*` tools are also unpinned CodeMode-only tools when `execute` permission is allowed (found while: upstream HEAD impact audit `docs/research/upstream-head-impact-audit.md` F2)
- [index.ts:145-162] `liveRowIdsOf` includes non-projected row ids (`agent-switched`, cross-model `model-switched`, empty `user`, tool-only `meaningful.length===0` assistant rows), allowing false-positive `isPrefixSlice` bridge on full-context cuts (no data loss; found while: upstream HEAD impact audit F3)
- [index.ts:469-481] `/btw` side threads are indistinguishable from regular forks via `ctx.session.get` (`fork.sessionID`/`fork.boundary` set, side marker stripped from metadata), so cold side threads fork-seed from main session snapshot and share its namespace (fail-closed; `side_threads` flag off in release builds; found while: upstream HEAD impact audit §3.2)
- [engine/compile.mjs:987] `seqRangeOf` uses unsorted `dropped[0]`/`dropped[last]` so elision notes can print inverted ranges like `seqs 4323-367` (upstream verbatim port — do not patch in port; found while: same incident)

- [incident-doc/README framing] Background slice precompute is not new in host v2.7.0: logs show `background compaction` discard/failure lines back to 2026-12-13 while running v2.5.1 (before v2.6.0 on Dec 17; normal precompute logs nothing so this is earliest logged trace, not proven introduction version), a 2026-12-20 03:34 (2.6.x era) auto VCC native cut (`seq` 7540) already froze a 6-message `native.messages` slice window (`keepID` row 7276, tail ending row 7302) dropping 25 rows incl. user row 7405 before cut row 7540, and Dec 20 07:53 logs show slice `oH` `Nothing to compact yet` precompute failures (found while: answering whether background precompute is new in 2.7.0; exact 2.6.7→2.7.0 code diff unavailable locally without old binary).

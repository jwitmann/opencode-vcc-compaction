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

- [adapter.mjs:160] `projectResultValue` renders `type === "error"` object `value` as `[error] [object Object]` via `String(value)` (found while: diagnosing `ses_d3a8582d2ffe2raedeNpRokEz4` compaction incident)
- [engine/compile.mjs:987] `seqRangeOf` uses unsorted `dropped[0]`/`dropped[last]` so elision notes can print inverted ranges like `seqs 4323-367` (upstream verbatim port — do not patch in port; found while: same incident)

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

- [engine/compile.mjs:1241] cap-elision comment claims a dropped prior checkpoint can be restored "in full", but `recallSession` head-truncates single bodies over `maxRecallTokens` (16,000 default) — verbatim port so not edited here (found while: elidePriorCheckpoints verdict)

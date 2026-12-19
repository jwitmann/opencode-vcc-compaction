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

## 2026-12-19

- [README.md:303, engine/compile.mjs:65] tail-cut cap-floor wording omits surviving fail-open error rows from the "only below floor exceeds maxTokens" claim (found while: tail-priority closing-question fix)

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

## 2026-12-20

- [snapshot/recall] session fork/revert renumbering vs stored `(seq N)`
  pointers + per-session snapshot key — check whether a forked or
  reverted OpenCode session can recall wrong text (pi-tuck 1.19.2–1.19.3
  blocks numbered reads in recognized forks) (found while: pi-tuck
  1.19.x review)

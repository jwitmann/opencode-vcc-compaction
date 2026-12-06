# Notes

Parked side findings observed during other tasks. Triage and spin off
dedicated tasks as needed.

Format: append a one-line entry under a dated `## YYYY-MM-DD` heading —
`- [location] short description (found while: <task>)`. No analysis, no
proposed fixes, no questions in this file. When a finding is resolved,
delete its entry (no `FIXED:` annotations; this file holds open findings
only, so empty is the healthy steady state).

## 2026-12-06

- [index.ts] `seen` snapshot cache grows one entry per sessionID with no eviction (found while: tail-shield review).
- [engine/compile.mjs] Phase B cap pass can drop the Phase A tool-elision marker, losing its detail from checkpoint text (found while: tail-shield review).

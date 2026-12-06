# Notes

Parked side findings observed during other tasks. Triage and spin off
dedicated tasks as needed.

Format: append a one-line entry under a dated `## YYYY-MM-DD` heading —
`- [location] short description (found while: <task>)`. No analysis, no
proposed fixes, no questions in this file. When a finding is resolved,
delete its entry (no `FIXED:` annotations; this file holds open findings
only, so empty is the healthy steady state).

## 2026-12-06

- [index.ts + host] plugin console.* output is unobservable in production (server stdout/stderr → /dev/null; zero plugin console lines in any server log ever) — warn-and-continue paths and the eviction notice fire blind. (found while: LRU live probe).

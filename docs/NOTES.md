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

## 2026-12-26

- [upstream `~/dsh-compaction-vcc` `src/compiler.js:63,175` and `src/recall.js:263` at `47113e1`] OSC payloads still leak through `ANSI_RE` in `sanitize` and `recallSession` still calls unguarded `JSON.stringify(event.data).slice(...)` (already fixed in this repo's engine; verified still present on upstream branch, found while: retiring obsolete 1.0.2 proposals doc).
- [upstream `~/dsh-compaction-vcc` `src/search.js:48` at `47113e1` and `upstream/main` `9e045ab`] Model-facing search still compiles unvalidated V8 `new RegExp(trimmed, "iu")` over the full log with no complexity bound, and DSH-3 multi-compaction content-identity chain fixtures remain unimplemented upstream (found while: retiring obsolete 1.0.2 proposals doc).

# Notes

Parked side findings observed during other tasks. Triage and spin off
dedicated tasks as needed.

Format: append a one-line entry under a dated `## YYYY-MM-DD` heading —
`- [location] short description (found while: <task>)`. No analysis, no
proposed fixes, no questions in this file. When a finding is resolved,
delete its entry (no `FIXED:` annotations; this file holds open findings
only, so empty is the healthy steady state).

## 2026-12-08

- [adapter.mjs / snapshot.mjs] Request-local seq/result/checkpoint pointers drift after retention, replay merges, and later compactions (found while: native keep-tail repair).
- [index.ts / engine/recall.mjs / events.mjs] Checkpoint recall guidance reaches only manual bounded slash-command/TUI replies, not model-callable tools (found while: native keep-tail repair).

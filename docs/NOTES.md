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

- [wiring-selftest.mjs line ~1180] check label string `plugin default keepTokens 10000 picks token-budgeted tail rather than 6 messages` still says 10000 after default changed to 2500 (assertion itself passes; label text only) (found while: running wiring selftest for description annotations).

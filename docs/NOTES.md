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

- [index.ts vcc_search/vcc_recall schemas] deepseek-v4.1-flash repeatedly passed `query` instead of `pattern` to `vcc_search` and `{type:"result", id:"4"}` when targeting seq 4 during code-mode calls (found while: unconfounded live recall proof).
- [scripts/ live probe scripts] Live Tier A and clean-recall harnesses ran from `/tmp` Python scripts not committed to the repo, so live reruns require rebuilding the harness (found while: tool-payload horizon benchmark).

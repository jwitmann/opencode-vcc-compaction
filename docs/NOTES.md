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

- [scripts/replay-pressure.mjs:32, scripts/prove-recall.mjs:186,189] label strings say `(default)` for `keepTokens: 10000` and `default snapshot 50/20` after defaults moved to 2500 / 500/60 (explicit options/regimes and all 18 doc rows match; label wording only) (found while: pressure tuning retrospective audit).

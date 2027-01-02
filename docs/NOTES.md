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

(none open)

## 2026-12-30

(none open)

## 2026-12-31

(none open)

## 2027-01-02

- [engine/compile.mjs compileRegion cap loop] Phase A/B unshift their elision summary markers after the token loop exits without re-checking maxTokens, so when the newest entry is already tiny (e.g. bigRegion at maxTokens 200) `stats.tokens` can overshoot the cap (204 vs 200; upstream 708ae12 itself gives 208) (found while: upstream excerptToolResult budget port)

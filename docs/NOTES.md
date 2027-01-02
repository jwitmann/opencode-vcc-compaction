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

- [README.md:534-535] `elidePriorCheckpoints` section still claims default-off keeps stock checkpoints byte-identical, which 1.8.0 default-on inner framing strip changed (`vccConfigHash` flag inclusion itself remains true) (found while: review of prove:checkpoints fix)

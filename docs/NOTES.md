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

- [scripts/prove-prior-checkpoints.mjs:214] `npm run prove:checkpoints` fails on clean `HEAD` (`7fd41ca`): `verbatim` arm expects `<compacted-checkpoint>` tag count 1..16 despite 1.8.0 default inner framing strip (found while: resolving cap reconciliation note)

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

- [index.ts:669-742 / snapshot.mjs:940+] Cold fork/`/btw` seed stores parent-id snapshot entries, while host re-mints copied child row ids (`<event>_<seq>`); first child `remember` merge keeps both identities, duplicating copied tail rows under fresh vccSeq (inherited seqs still resolve; snapshot bloat/duplicate search hits; existing fork wiring tests reuse parent ids directly; found while: addressing `/btw` side-thread note)

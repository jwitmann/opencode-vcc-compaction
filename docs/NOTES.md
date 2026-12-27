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

- [scripts/probe-expiry-receipt-pilot.mjs:392] Biome warns `trial` parameter of `writeCanaries(dir, trial)` is unused (found while: running `npm run lint` for #2 parent-fallback probe work)
- [snapshot.mjs `retainSnapshotMessages`] At `snapshotMaxMessages: 24` smaller than the host context-hook request, evicted-from-`prev` messages still present in the request are treated as unseen, re-sequenced at high `vccSeq` (child `nextSeq` reached 747 in ~25 turns), appended after `prev` so `capSnapshotMessages` scrambles order, and child-local search hits (`vcc_search` then `vcc_recall` one turn later) expire before recall (found while: running live #2 fork parent-fallback probe `2026-12-27T07-11-56-032Z-forkfb`).

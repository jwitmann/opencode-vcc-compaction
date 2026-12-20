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

## 2026-12-20

- [switch] `/vcc-compaction off` does not inherit into fork children:
  `resolveCompactionSwitch` walks `info.parentID`, but forks set
  `parent_id: null` and expose only `info.fork.sessionID` (found while:
  fork namespace design)
- [fork] default `opencode run --fork` (no explicit `before`) picks the
  latest idle row as boundary, which the parent snapshot does not retain,
  so the child quarantines instead of seeding; explicit fork before a
  retained message seeds as designed (found while: fork namespace live
  validation)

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

- [scripts/probe-expiry-receipt-pilot.mjs:136 `inspectArmWorktree`] Dry-run branch calls `git -C /tmp/vcc-pilot-worktrees/{baseline,consolidated} rev-parse HEAD` and throws ENOENT/exit 1 when those post-pilot worktrees have been removed (found while: smoke-checking dry run after removing unused `trial` parameter).

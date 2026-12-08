# Notes

Parked side findings observed during other tasks. Triage and spin off
dedicated tasks as needed.

Format: append a one-line entry under a dated `## YYYY-MM-DD` heading —
`- [location] short description (found while: <task>)`. No analysis, no
proposed fixes, no questions in this file. When a finding is resolved,
delete its entry (no `FIXED:` annotations; this file holds open findings
only, so empty is the healthy steady state).

## 2026-12-08

- [adapter.mjs / snapshot.mjs] Request-local seq/result/checkpoint pointers drift after retention, replay merges, and later compactions (found while: native keep-tail repair).
- [snapshot.mjs] Id-less tool results duplicate on repeated merges, and count/lastID-only growth checks can skip fresh id-less content at the cap (found while: native keep-tail repair).
- [index.ts] Failed or malformed cold snapshot reads rebuild from empty and can overwrite the prior prefix (found while: native keep-tail repair).
- [index.ts / engine/recall.mjs / events.mjs] Checkpoint recall guidance reaches only manual bounded slash-command/TUI replies, not model-callable tools (found while: native keep-tail repair).
- [engine/compile.mjs] Tail shielding counts nodes rather than text-bearing entries, so trailing tool/reasoning nodes can consume the protected slots (found while: native keep-tail repair).
- [adapter.mjs] A compaction part mixed with effort/text/other parts misses the sole-compaction path and is dropped (found while: native keep-tail repair).
- [index.ts] Snapshot previous-read/retain/write sequences lack per-session serialization and can lose concurrent observations (found while: native keep-tail repair).
- [index.ts / selftest.mjs] Snapshot session-LRU recency, eviction, cold reload, and compaction-after-eviction behavior lack wiring-level regression coverage (found while: native keep-tail repair).
- [snapshot.mjs] Payload aging leaves valid-looking old result pointers whose recall content is empty (found while: native keep-tail repair).
- [adapter.mjs / selftest.mjs] Multi-result messages link only the first result, and replay matching lacks multi-part/host-added-part vectors (found while: native keep-tail repair).
- [scripts/bench-retention.mjs] Tight-cap retention retains only 1/2 exact error strings at HEAD (found while: native keep-tail repair).

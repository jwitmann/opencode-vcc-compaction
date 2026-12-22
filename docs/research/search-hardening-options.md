# Search hardening options for dsh-compaction-vcc

**Status:** reference note, 2026-12-22. No decision recorded; upstream
(`~/dsh-compaction-vcc`, 1.0.2) consideration only.

## Problem

`dsh-compaction-vcc` runs inside DeepSeek Harness with full access to the
append-only durable session log (`sessions` is injected; README.md:489;
`sessionEvents` / `sessionEventAt` in `src/session-compat.js:55-109`). Its
`search` tool scans **every event** in that log (`searchSession`,
`src/search.js:55-94`): it derives each message's text, splits it into lines,
and runs the pattern against every line. The scan continues after the hit or
token cap is reached so `totalMatches` can be reported (`src/search.js:78-81`)
— the full-corpus cost is paid on every query. The README benchmarks sessions
up to 3,181 nodes / 2.5M tokens (README.md:194).

The pattern is model- or user-supplied and compiled directly into a V8
regular expression with no length cap (`compileSearchPattern`,
`src/search.js:44-52`: `new RegExp(trimmed, "iu")`). The search executes
synchronously, single-threaded. An unbounded backtracking regex over an
unbounded corpus is therefore a worst-case hang (ReDoS) surface reachable from
the model-facing `search` tool (README.md:64) and the `/recall` command
(README.md:65). The tool description promises "keyword or regular expression
(case-insensitive, Unicode-aware)" (`src/tool.js`, `SEARCH_DESCRIPTION`), so
dropping regex is a contract change, not just a hardening tweak.

## Existing approaches (for comparison)

- **Our port's deviation 2.6** (`engine/search.mjs:19-23, 40-46, 69-99`):
  patterns longer than 200 chars are rejected; literal keywords (no regex
  metacharacters) use a case-insensitive `includes` fast path; any pattern
  with regex metacharacters still compiles and runs through V8 under the
  length cap. Catastrophic short patterns such as `(a+)+$` therefore remain
  possible. In our port the searchable corpus is capped at
  `SNAPSHOT_MAX_MESSAGES = 50` (`snapshot.mjs:215`; full payloads only for the
  newest `SNAPSHOT_FULL_PAYLOAD_MESSAGES = 20`, `snapshot.mjs:218`), so the
  exposure is currently theoretical here. Deviation 1.1 (`engine/search.mjs:14-18`)
  is a pure correctness fix for seq iteration and carries no trade-off.
- **pi-tuck 1.19.12** (`~/pi-tuck`): ranked search admits natural-language
  keywords only — the adapter strips regex metacharacters because "Upstream's
  regex mode cannot bound one catastrophic regex execution" (`src/tuck.ts:819-822`),
  and matches with a literal keyword matcher (`src/tuck/core/keyword-query.ts`).
  A 3,000 ms wall-clock budget is checked between entries, explicitly not a
  hard per-call ceiling because JavaScript cannot interrupt a running
  `RegExp.test` (`src/tuck/core/search-entries.ts:1-21`); document/term
  frequencies are capped at 4 MiB per call (`MAX_FREQUENCIES`,
  `search-entries.ts:22-24`). Keyword-only closes the ReDoS hole by removing
  regex, at the cost of exact-regex queries.

## Option 1 — Linear-time regex engine (RE2 / re2-wasm)

Replace the V8 regex matcher with a linear-time engine (RE2 native binding or
WASM build). Matching becomes O(n·m) with no backtracking by construction.

- **Pros:** removes the failure mode while keeping regex syntax for common
  patterns; deterministic results; synchronous; no timers or threads.
- **Cons:** would be upstream's first runtime dependency (`package.json`
  currently has no runtime dependencies); native build or WASM payload;
  RE2's regex subset lacks backreferences and lookarounds, and Unicode
  property / case-folding differences against JS `iu` must be pinned with
  tests.

## Option 2 — Static complexity validator in front of V8 regex

Before `new RegExp`, run a safe-regex / recheck-style structural analysis and
reject ambiguous shapes: nested quantifiers (`(a+)+`, `(a*)*`), quantified
groups containing quantified alternations, repetition combined with
backreferences, and similar. Combine with the literal `includes` fast path and
a per-line input-length cap.

- **Pros:** smallest diff for upstream; zero runtime dependencies;
  deterministic; preserves full V8 `iu` semantics for accepted patterns;
  catches the short catastrophic patterns a length cap misses.
- **Cons:** heuristic and conservative (some benign patterns rejected with a
  clear message); rules and tests must be maintained; an input-length cap
  alone does not stop exponential backtracking, so the validator is the
  load-bearing guard.

## Option 3 — Worker thread with hard deadline

Run the search in a `worker_threads` worker and terminate it at the deadline.
Termination is true preemption even when execution is stuck inside a single
`RegExp.test`, unlike both an in-thread timer and pi-tuck's cooperative
per-entry checkpoint.

- **Pros:** hard worst-case ceiling independent of pattern shape; full V8
  regex semantics preserved; loud abort.
- **Cons:** breaks the synchronous API into an async worker round-trip; the
  log data must be transferred/cloned per call (a persistent worker pool
  becomes necessary); packaging and teardown inside the DSH plugin; an aborted
  query's outcome is time-dependent.

## Trade-off summary

| Option | Regex kept | Worst-case bound | Determinism | Runtime deps | Diff size |
|---|---|---|---|---|---|
| 1. Linear-time engine | yes (subset) | O(n·m), structural | deterministic | new dep | medium–large |
| 2. Complexity validator | yes (V8 `iu`) | rejects unsafe shapes | deterministic | none | small |
| 3. Worker hard deadline | yes (V8 `iu`) | hard ceiling at deadline | abort is time-dependent | none | large (async) |

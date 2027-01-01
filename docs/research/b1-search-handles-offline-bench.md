# B1 offline prototype: structured `vcc_search` filters and `mode: "handles"`

> **Archive provenance (2027-01-01):** these offline results belong to the unmerged `mode:"handles"` prototype, NOT `main` (`main` searchSnapshot does not implement `mode` or the filter options). The runnable `scripts/bench-search-handles.mjs` and `package.json` `bench:search-handles` script were intentionally left out of `main` so `main` has no unrunnable script; run them from a checkout or git worktree of local tag `archive/b1-context-env-query` (`06e3ba5`).
**Status (2027-01-01):** Offline-only prototype on branch `feat/context-env-query`,
**unmerged** and not published. No live OpenCode session was run; a behavioral
live A/B still requires explicit owner approval and `--model` in an isolated
scratch directory. No sub-LLM calls (Direction B2 / RLM) are part of this branch.

## What changed

- `snapshot.mjs` `searchSnapshot` `options` gains `minSeq`/`maxSeq` (inclusive
  durable-seq bounds), `role` (matches projected `message.role`), `toolName`
  (matches `name` on `tool-call` or `tool-result` cleaned parts), and `mode`
  (`"text"` default, `"handles"` compact preview rows). Filters run before regex
  matching; filtered/handle runs deduplicate and seq-sort so non-paged and paged
  `afterSeq` hints never skip lower-seq matches. Omitting the new options (or
  passing explicit `undefined` / `mode: "text"`) is byte-identical to before.
- `index.ts` `vcc_search` exposes those optional fields (`pattern` remains the
  sole required argument), keeps `options.codemode.pinned: true`, and updates its
  description. Slash `/vcc-search` is unchanged (still non-paged, text mode).
- Handle blocks keep the `[seq N:` prefix for existing seq extraction and render
  `chars`, `matchedLines`, `tools`, `aged=yes` (when a tool-result body already
  aged out), plus up to 3 previews of <=160 chars and `vcc_recall` restore hints.
- TDD red-then-green vectors live in `selftest.mjs` and `wiring-selftest.mjs`
  (including schema pins, option validation, multi-page filtered handle walks,
  and end-to-end tool execution over stored snapshots).

## Offline benchmark (`npm run bench:search-handles`)

Deterministic 500-row tool-heavy fixture (`buildSnapshot` +
`ageSnapshotPayloads(..., 60)`, so older tool-result bodies age out exactly as
in production). Double-run SHA-256:
`2071970254b59e19bdf9a02c0b1f689b2b36c4f0ddad66e3a3bee4f6580056dd`.

| Scenario | Baseline | Handles / filtered handles | Result |
|---|---:|---:|---|
| Sparse short-line keyword (`CACHE_MISS_SPIKE`, 1–2 lines/event) | 2,811 chars | 3,994 chars | **Loss: 142.08% (+42.1%)** — metadata headers exceed tiny matched-line savings |
| Dense multi-line logs (`status=`, ~90 lines/event, capped at 10 text lines vs 3 handle previews) | 27,976 chars | 9,737 chars | **−65.2% chars** for identical enumerated seq set |
| Unaged tail `role:"tool"` + `toolName:"bash"` (`seq 441..500`, `status=`) | 27,976 chars `role:"tool"` all-tool text (15 events) vs 7,637 chars filtered text | 2,849 chars filtered handles (4 exact bash events) | **−62.69% vs filtered text, −89.82% vs `role:"tool"`-only text across tools**; seq set matches independent oracle exactly |

Additional verified invariants:

- Aged tool-result rows outside the 60-slot window match 0 occurrences of their
  pre-aging `status=` content (fail-closed horizon unchanged), and two-sided
  handle flag verification across 125 scanned rows matched `aged=yes` exactly
  125/125 (including 110 positive aged rows).
- Walking filtered `handles` pages to `no next afterSeq` produces exact oracle
  sets with zero skips or duplicates and strictly increasing cursors.
- Recalling 5 handle-picked unaged seqs via `recallFromSnapshot` recovers 5/5
  bodies (`truncated: false` at 64k budget) and exact first lines.

## Interpretation and recommendation

B1's honest win is **target discovery over dense logs and filtered candidate
sets** — narrowing many candidates to the exact `(seq N)` handles worth spending
`vcc_recall` on, especially inside default-on Code Mode loops. It is **not** a
free win on narrow one-line keyword hits, where plain `text` search is smaller,
and it does not lift the snapshot/aging horizon (that is Direction A's upstream
API gate).

Before merging or claiming model-facing benefit, run a pre-registered live A/B
on a branch worktree pair measuring evidence recall / task score and uncached
input tokens vs stock `v1.8.2` — offline byte ratios alone do not prove models
use handle rows better than matched lines.

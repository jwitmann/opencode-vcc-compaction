# Engine improvements plan — final cut

Date: 2026-12-03. Source: `docs/research/engine-improvements.md` (252 lines,
two audit passes consolidated). Scope: `engine/` + engine/adapter plumbing.

## Policy

Verbatim upstream port (`dsh-compaction-vcc@0.7.4`) is the default. We forego
it narrowly for the 8 items below — each has production impact (user-visible
corruption, availability, UX friction, or DoS/ReDoS). Every change is
golden-safe, header-documented per the asymmetric-cut precedent, and ships
with one selftest vector proving before/after. Delete the source entry on
resolve; no `FIXED` markers.

Proven **out** (do not implement): 1.3, 1.6, 2.2, 2.3, 2.7 (unreachable via
`buildConfig`/`snapshot.mjs` guards — `adapter.mjs:322-327`,
`snapshot.mjs:830-832/:855-857`); 1.7, 2.8 (docs-only); 3.1–3.6 (bench:
70ms→2.3s to 25k msgs, ~40ms per 1MB truncate — real but modest, parked until
a 50k-tool-row run shows superlinear pain); section 5, 4.3, branding
(major-rev / compat risk — `COMPILER_REV`
ships in `adapter.mjs:418/:432`, `snapshot.mjs:61`). (4.1/4.2 were on this
list as "wire-or-remove owner call" — wired 2026-12-03 per Status below.)

## Batch A — search + compile correctness (1.1, 1.2, 1.4, 1.5)

- **1.1** `engine/search.mjs:75-77` positional `events[seq]` + `event.seq === seq`
  never matches 1-based logs. Iterate `for (const event of sessionEvents(session))`,
  use `event.seq` directly; drop unused `sessionEventAt` import. Then remove
  the `snapshot.mjs:860` index-0-hole workaround (`aligned = [undefined, ...live]`)
  and the seq-0 filter — or keep as defense in depth (decide in review).
- **1.2** `engine/compile.mjs:79` `new RegExp(source, "s")` → `"gs"` so
  `stripNoiseXml` drops all duplicate noise blocks.
- **1.4** `engine/compile.mjs:285` `MEMORY_ROLE_HEAD` add `system` to the
  alternation — truncated memory followed by `[system]` checkpoint must stop.
- **1.5** Re-header surviving entries post cap-elision (first entry of a
  same-role run carries the header; splicing it orphans survivors + breaks
  tool-tool joining).

## Batch B — recall + search hardening (2.1, 2.4, 2.5, 2.6)

- **2.1** `engine/recall.mjs:100-127` port `compile.mjs` null guards:
  `Array.isArray(message.content)`, skip null blocks, coerce non-string
  `block.text` via `String()`.
- **2.4** `engine/recall.mjs:188-210` accept `seq` prefix on `result` refs and
  strip `[]` on `checkpoint` refs (`seq 3`, `[checkpoint 1]`); loop the paren
  strip (`((3))`). Error strings for genuinely invalid input stay identical.
- **2.5** Cap total expanded seqs (e.g. 5000) in `expandSelections` or
  `recallSession` — per-range `MAX_RECALL_SPAN` (1000) exists, part count does not.
- **2.6** `engine/search.mjs:55-63` length cap on `compileSearchPattern` +
  literal fast-path (`includes`, case-insensitive) when no regex
  metacharacters — kills ReDoS for the common keyword case.

## Verification per item

- One vector in `engine/selftest.mjs` (and `selftest.mjs` where the adapter or
  snapshot surface changes, e.g. 1.1 hole removal) failing before, passing after.
- `npm run typecheck`, `npm run test`
  (`node engine/selftest.mjs && node selftest.mjs`), `npm run lint` (Biome;
  `engine/` excluded — deviations are documented, never "fixed" into the port
  style), `npm run lint:md` for this doc.
- Fresh `.dev-framework/review.md` per batch (peer-review + code-review skills);
  resolve every blocking finding before commit. Commit locally per batch with
  conventional subjects (`fix:`); never push.

## Status

Batches A+B done and committed (see source-doc status). 2026-12-03 owner
call: 4.x **wire** — 4.1 knobs through `buildConfig` (guarded, 1.6 shapes
fall back to defaults), 4.2 ordinals per compile (excluded from the config
hash); vectors in root `selftest.mjs`. 3.x stays parked (linear modest cost,
no superlinear pain — needs the 50k-tool-row bench run to graduate).
2026-12-03 owner call: `elideCheckpointInjectedBodies` defaults ON — size is
the compaction performance driver (measured −69% on a memory-span
checkpoint, zero information loss via the recall pointer), and new
checkpoints should not pay to duplicate re-injected spans to protect old
sessions. Explicit `false` opts out. 2026-12-03 owner call: collapse-marker
wording translated to English (matches true upstream `lllyasviel/VCC`,
English-first; the Chinese was the DSH middle fork's layer) — deviation
documented in the `engine/compile.mjs` header, upstream credit retained.

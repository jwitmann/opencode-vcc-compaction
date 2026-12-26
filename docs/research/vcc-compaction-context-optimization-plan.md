# VCC compaction — context-optimization improvements plan

**Status: planning note (2026-12-22); VCC-3 implemented 2026-12-26 (see VCC-3 note).** Companion
plan for VCC Brain (`vcc-brain-context-optimization-plan.md`) was retired
2026-12-26 as superseded: VCC Brain's canonical plan is
`~/operator-memory/docs/dev/context-optimization-plan.md`, which closed
Phase 5 cache-cost policy gating ("measured and not justified") and skipped
the compile-preview (`VCC-4`) companion item.
(The 1.0.2-era author-facing DSH upstream proposals doc was retired
2026-12-26 as superseded by upstream 2.0.1 and branches
`origin/docs/readme-defaults` and `origin/fix/compiler-recall-small-bugs`;
details remain in git history.)
This document defines what belongs in the `opencode-vcc-compaction`
product repo and what should stay in VCC Brain so sessions can be
dispatched without duplicating ownership.

## Why this work exists

Operator field experience with DCP: repeated lossy compaction
compounds context loss after enough cuts. Sleev's optimization is
also lossy and AI-assisted, so it is likely exposed to the same class
of degradation unless it ships an exact recovery contract (not
established from its public material). VCC's architectural difference
is deterministic, LLM-free checkpoints plus exact pointer recall from
an original-content snapshot.

The remaining technical gap is not "add a lossy summarizer." It is:

1. make deterministic recovery survive long/chained compaction
   sessions, where the snapshot window currently bounds recall;
2. prove that chained cuts preserve pointers and tail fidelity;
3. provide clean metadata/status about the recall horizon;
4. optionally expose a validated deterministic compile primitive for
   a Brain-owned per-request scheduler, without creating a second
   recall surface.

Per-request cache-cost scheduling and trim belong to VCC Brain, not
this package. Keep the ownership split below intact.

## Current state (verified 2026-12-22)

- `index.ts` registers a `context` hook that only maintains the
  durable snapshot (`index.ts:794-805`); it does not rewrite the
  outgoing request.
- `index.ts` registers the `compaction` hook that compiles the cut
  with the deterministic engine and installs the checkpoint only after
  `isValidCompactionOutcome`; invalid/unsupported input abstains to
  host fallback (`index.ts:808-985`).
- `adapter.mjs` owns message projection, cut selection, validation,
  and `compileCompaction` (`adapter.mjs:528-631`).
  `engine/compile.mjs` already exports pure primitives
  (`compileNodes`, `compileRegion`, `frameCheckpoint`,
  `elideCheckpointInjectedBodies`, etc.) used by the adapter.
- `snapshot.mjs` bounds retained history: `SNAPSHOT_MAX_MESSAGES = 50`
  and `SNAPSHOT_FULL_PAYLOAD_MESSAGES = 20`
  (`snapshot.mjs:215-218`), with aging/retention and fail-closed
  expired seqs. `/vcc-recall`, `/vcc-search`, `vcc_recall`, and
  `vcc_search` resolve only against that snapshot.
- `/vcc-status` already reports cut history with per-cut saved
  percentages and cumulative totals (see
  `.vcc-brain/specs/cut-history-stats.md`).
- `docs/research/session-history-access-plan.md` already records the
  DSH full-log parity target and the host-history adoption path for
  >50-message recall/search; it is not implemented.
- `docs/research/search-hardening-options.md` records the whole-log
  regex ReDoS decision that must land before unbounded log search.

## Ownership split

| Concern | Owner | Why |
|---|---|---|
| Deterministic compaction checkpoint at host fire | `opencode-vcc-compaction` | Compaction hook and engine live here |
| Durable snapshot, seq/checkpoint numbering, exact recall/search | `opencode-vcc-compaction` | Existing `vcc-*` surface and frozen pointer contract |
| Chained-cut fidelity and recall horizon | `opencode-vcc-compaction` | Compiler/engine/snapshot behavior |
| Per-request trim, cache-cost gate, trigger scheduling | VCC Brain | It owns the `context` request seam, trim/omission store, triggers, receipts, and provider token telemetry |
| Preamble/Brain durable memory and task anchor | VCC Brain | Durable knowledge and anchor already live there |
| One shaping provider / one recall surface | Shared contract | Existing coexistence spec forbids duplicate stacks |

If VCC is installed in OpenCode sessions, VCC Brain yields shaping,
snapshots, its recall/search/anchor tools, and ratio/hard-cap pressure
scheduling; it keeps trim, `read_omitted`, `prune`, preamble, refresh,
and brain updates. Do not add a catch-all trim or a second recall tool
to this package.

## Workstreams

### VCC-1 — Full-history recall parity (highest priority for long-session loss)

Implement the path already scoped in
`docs/research/session-history-access-plan.md` when the host exposes a
history seam:

- Add capability detection for a read-only host history accessor; keep
  the snapshot-only path unchanged on older hosts (peer dependency
  supports `@opencode/plugin ^2.0.0`; live-verified through host 2.6.6).
- Project host rows into the existing message/event shape and preserve
  durable `vccSeq` and checkpoint ordinals by message identity. Older
  rows need an identity-to-seq index or stored mapping; never renumber
  retained pointers. Unseen rows start above stored high-water marks;
  quarantined/untrusted lineage remains fail-closed.
- Lift the 50-message ceiling for explicit recall/search only, with
  paged reads and byte/message caps; never scan full history on every
  hook. Keep DSH-compatible hit/line/token budgets.
- Resolve regex ReDoS exposure before unbounded search: decide RE2,
  validator, or worker deadline per `search-hardening-options.md`.
- Preserve exact projection: reasoning text, raw tool arguments, tool
  result content, media labels; return honest expired markers when
  neither snapshot nor host history supplies the content.
- Use host history to replace the timing-dependent fork-boundary proof
  where available, while keeping the current fail-closed fallback.

Acceptance: vectors beyond 50 messages (hundreds/thousands), evicted
seq/checkpoint recall, old-host fallback, malformed/partial host rows,
paged search caps, regex budget tests, and unchanged snapshot-only
behavior when capability is absent.

### VCC-2 — Chained-compaction fidelity proof

Add regression coverage and fix any defects for repeated cuts in one
session:

- Fixture chains with at least 3, 5, and 10 compactions over mixed
  user/assistant/tool/error/checkpoint rows; assert every checkpoint
  pointer either resolves to the intended source or reports an honest
  expiry, with no silent renumbering.
- Exercise prior-checkpoint re-entry and
  `elideCheckpointInjectedBodies` across chained cuts; verify that
  pointer lines and task-orientation references survive verbatim.
- Exercise snapshot retention/aging after many cuts: confirm full
  payloads beyond the newest 20 age honestly, seqs remain stable, and
  recall failure modes stay explicit.
- Keep fork/import namespace seeding and quarantine interactions covered
  in the chained fixtures.
- Audit `engine/compile.mjs` and `adapter.mjs` for any path where a
  chained checkpoint could drop a pointer or produce a non-shrinking
  frame; abstain to host fallback rather than install a broken frame.

Acceptance: new fixtures in `engine/selftest.mjs` / `fidelity-selftest.mjs`
or existing test files, deterministic double-run proof unchanged, and
no persisted marker/format change.

### VCC-3 — Recall-horizon visibility in status/receipts

**Status: implemented 2026-12-26.** Added the additive `/vcc-status` `recall horizon:`
line and shared missing-snapshot phrase across commands/tools, plus a
partial-horizon note on `/vcc-search` and `vcc_search` replies; saved-percentage
math and snapshot/checkpoint storage shapes are unchanged.

Make long-session loss observable without altering stored formats:

- Extend `/vcc-status` (and, where useful, cut-history rendering) to
  report the snapshot recall horizon: oldest retained seq, retained
  message/full-payload counts, and whether recall coverage is partial.
  Read existing snapshot metadata; do not change snapshot storage shape
  or the checkpoint marker.
- Ensure `/vcc-recall`, `/vcc-search`, `vcc_recall`, and `vcc_search`
  distinguish "expired/outside retention" from "not found" or
  "snapshot missing" consistently across command and model-tool paths.
- Extend cut-history/status tests for the new fields and keep the
  existing saved-percentage contract intact (`cut-history-stats.md`).

Acceptance: status/tool tests for fresh, aged, expired, and missing
snapshots; no checkpoint-marker or package identity change.

### VCC-4 — Optional validated compile preview for Brain's scheduler (coordination-gated)

Only start this after the VCC Brain session resolves pointer/recall
ownership for transient per-request frames (Brain doc `WB-5`). The
engine already has pure primitives; the open question is an interface
contract, not compiler internals.

If needed:

- Add a pure, validated function that compiles a bounded completed span
  into a deterministic frame with exact source pointers and token
  accounting, without touching host state or tool-call inputs.
- Return an explicit abstain when the frame would not shrink, would
  break a provider replay boundary, or would touch pending/errored rows.
- Require durable seq alignment through the existing snapshot/pointer
  contract; never register a second recall surface or a second
  `vcc-brain-read_omitted`-style store.
- If Brain can use its existing in-tree compiler port
  (`packages/core/src/context/compiler.ts`), skip this workstream
  entirely and record that decision; avoid duplicate compiler APIs.

Acceptance: pure-API tests with validation/abstain cases and a written
ownership note in both dispatch docs.

### VCC-5 — Cut-cost accounting and evaluation hooks

The deterministic compiler is free of inference cost, but a scheduler
needs trustworthy token accounting for decisions and reporting:

- Keep `inputTokens` / checkpoint `tokens` / saved-percentage semantics
  exact under the frozen `cut-history-stats` contract; add vectors for
  chained and capped cuts.
- Expose enough per-cut metadata (without raw content) for an operator
  or scheduler to tune thresholds: message count, pre/post estimate,
  capped/kept-error flags, checkpoint token size.
- Do not add a cache-price model here; provider cache counters belong
  to VCC Brain (`WB-1`). This package does not receive the step token
  telemetry needed for cache break-even.

Acceptance: accounting vectors and tests; no model calls; no persisted
checkpoint marker/config-hash change.

## Non-goals / boundaries

- No per-request trim, omission store, cache-cost gate, or pressure
  scheduler in this package. That is VCC Brain's seam and would create
  a second reduction/recall system.
- No lossy model-based compression beyond the existing host fallback.
- No transport/gateway interception and no cross-harness adapter work
  here; DeepSeek uses upstream `dsh-compaction-vcc`, Pi uses its own
  adapter/`pi-tuck`, Claude has upstream skill-based VCC, Codex is
  memory-only.
- No checkpoint marker, package name, snapshot v2 format, durable seq
  namespace, or pointer-format change without explicit user approval.
- No live `opencode run` session without explicit approval and an
  explicit `--model`; always run from `examples/`.

## Verification

- `npm run typecheck`
- `npm run test` (engine, adapter/snapshot, fidelity selftests)
- `npm run test:wiring`
- `npm run lint` and `npm run lint:md` as applicable
- Chained/repeated-cut vectors and old-host capability-fallback vectors
  for any host-history work
- Docs-only changes: `npm run lint:md` only, re-run after the final edit

## Dispatch checklist

1. **VCC-A — full-history recall and chain fidelity:** implement VCC-1
   and VCC-2 first; they directly address loss after enough
   compactions. Keep the snapshot contract frozen and update
   `session-history-access-plan.md` with an implementation record when
   done.
2. **VCC-B — status horizon and accounting:** VCC-3 and VCC-5, small
   self-contained changes with tests.
3. **VCC-C — compile preview:** only if the Brain scheduler workstream
   needs it; otherwise record "reuse Brain in-tree compiler" and close
   the workstream.

Each session should re-read `AGENTS.md`, park unrelated findings in
`docs/NOTES.md`, and write a fresh `.dev-framework/review.md` before
declaring done.

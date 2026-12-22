# VCC Brain — cache-cost-aware context-optimization plan

**Status: planning note (2026-12-22). No implementation.** Companion
document for VCC compaction:
[`vcc-compaction-context-optimization-plan.md`](vcc-compaction-context-optimization-plan.md).
Upstream DSH engine proposals are in
[`dsh-compaction-vcc-upstream-proposals.md`](dsh-compaction-vcc-upstream-proposals.md).
This document defines what belongs in the VCC Brain repository
(`~/operator-memory`). Brain interaction with `opencode-vcc-compaction`
is already governed by Brain's shared coexistence contract (see
Current state); this plan extends Brain behavior within that contract
so each improvement can be dispatched as a bounded session.

## Why this work exists

Operator field experience with DCP: repeated lossy compaction
compounds context loss after enough cuts. Sleev uses AI-assisted,
lossy context optimization, so it is likely exposed to the same class
of degradation unless it has an exact recovery contract. VCC plus VCC
Brain avoids that failure mode through deterministic checkpoints,
exact pointer recall, durable Brain files, and task anchors.

The competitive gap to close is not transport or cross-harness
interception. On hosts with an outgoing request hook (OpenCode V2,
Pi), VCC Brain already sees the full request. The gap is **policy**:

- trim currently fires on ratio/hard-cap thresholds without asking
  whether rewriting the request will invalidate a warm provider prompt
  cache;
- trim, pressure compaction, and preamble refresh are separate
  decisions with no shared planner;
- receipts record removed tokens but not realized cache effects or
  cost;
- deterministic prose reduction only happens at compaction fire, not
  at cache-cheap moments between fires.

## Current state (verified 2026-12-22)

- Provider step counts are already captured:
  `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite` in
  `packages/core/src/context/tokens.ts:60-91`; the OpenCode adapter
  projects them in `packages/opencode-v2/src/events.ts`, and the
  context estimator anchors on `input + cacheRead + cacheWrite`.
- Cache coldness already exists:
  `packages/core/src/preamble-refresh.ts:93` returns cold when there is
  no prior step or `cacheRead === 0`.
- Cache-aware scheduling is already implemented for preamble refresh:
  `packages/opencode-v2/src/refresh.ts` waits for cold cache plus
  `REFRESH_FLOOR_TOKENS = 4000`, and bypasses both after compaction
  because compaction flushed the cache by construction (DeepSeek and Pi
  adapters use the same core helper).
- OpenCode's context hook
  (`packages/opencode-v2/src/context.ts:89-152`) estimates request
  tokens on every request, trims whenever ratio/hard-cap thresholds
  are exceeded, writes a trim receipt, then requests pressure
  compaction if still over threshold (pressure requests are suppressed
  when a foreign engine owns shaping; task-complete relief still
  forwards). Trim has no cache-cost gate today. Hook mutations are
  transient and re-applied deterministically each request;
  omission-store IDs make re-trimming byte-identical.
- Trim rules live in `packages/core/src/context/trim.ts:313-380`:
  completed `read` outputs are always omitted when trimming, `task`
  outputs over 512 words/4096 chars, other completed outputs over 128
  words/1024 chars, `skill`/`todowrite` are replaced with direct notes,
  `question` is preserved, and pending/errored calls, user messages,
  and tool-call inputs are never touched. Omitted payloads are stored
  under `~/.vcc-brain/state/omitted` with a 200-payload/32 MiB/30-day
  retention bound; `vcc-brain-read_omitted` restores them.
- Triggers live in `packages/core/src/context/triggers.ts`: ratio,
  hard-cap, and task-complete, with per-kind growth-delta dedup so a
  fired trigger does not loop until estimates grow.
- Context-management defaults
  (`packages/opencode-v2/src/context-config.ts`) are disabled by
  default: `ratio: 0.8`, `hardCapTokens: 250000`,
  `keepRecentTurns: 3`, `compactOnComplete: true`,
  `compactFloorTokens: 32000`.
- The shared coexistence contract already exists
  (`~/operator-memory/.vcc-brain-shared/specs/reference/coexistence.md`,
  with per-adapter detail in `specs/opencode-v2/implementation.md`):
  one compactor per session, detection over declaration. When a foreign
  compaction engine owns the seam, Brain yields compaction-hook
  shaping, per-turn snapshots, `vcc-brain-recall`/`vcc-brain-search`
  tools, and ratio/hard-cap pressure requests; it keeps trim,
  `read_omitted`, `prune`, preamble injection/refresh, and brain
  updates.
- Detection and stand-down are already implemented for OpenCode:
  `packages/opencode-v2/src/provider-detect.ts` inspects loaded plugins
  and tools for `vcc-recall`/`vcc-search`/`vcc_recall`/`vcc_search` and
  the external engine path/id, with a deferred re-check on first session
  activity; `packages/opencode-v2/src/index.ts` auto-disables at setup
  or on late detection and exposes `isShapingActive`
  (`runtime.ts:134-138`), which `context.ts:66` and
  `forwardCompactionRequest` consume. `compaction-snapshot.ts` also has
  the foreign-checkpoint header handoff for detection misses.
- Brain already ships its own deterministic VCC compaction stack for
  sessions where it is the sole provider: in-tree compiler
  `packages/core/src/context/compiler.ts`, instant compaction and
  checkpoint framing `packages/opencode-v2/src/compaction-compiler.ts`,
  and per-session snapshot + `vcc-brain-recall`/`vcc-brain-search` in
  `packages/opencode-v2/src/compaction-snapshot.ts`. New work extends
  this existing stack; it does not add a second compiler or recall
  surface.
- Pi adapter has full context management and checkpoint mappings but
  its host exposes no prompt-cache report, so its cold-cache gate
  always passes and the estimate floor applies
  (`specs/pi/implementation.md`).
- DeepSeek/DSH has no trim port because the host freezes agent-loop
  requests (`docs/harnesses/deepseek.md:49`). Claude Code and Codex are
  Tier-2 memory-only adapters.

## Ownership split

| Concern | Owner | Notes |
|---|---|---|
| Deterministic compaction checkpoint at host fire | VCC compaction | Keep VCC hook as the compiler/installer |
| Durable snapshot, `vcc-*` pointer namespace and recall tools | VCC compaction | No second recall surface |
| Per-request trim, trim omission store, cache-cost policy, triggers | VCC Brain | It owns the `context` hook and step telemetry |
| Preamble, Brain files, task anchor, brain updates | VCC Brain | Existing Brain behavior |
| Pressure-compaction scheduling | Shared (existing coexistence contract) | Existing contract makes Brain yield pressure scheduling to a foreign engine (`forwardCompactionRequest` keeps only task-complete relief); changing this requires amending the existing shared spec |

## Workstreams

### WB-1 — Pure cache-cost policy model (`packages/core`)

Add a deterministic module, following existing core patterns, e.g.
`packages/core/src/context/cache-cost.ts`, with no I/O and no model
calls:

- Inputs: existing `StepTokenCounts`, estimated context tokens and
  message count, candidate replacement position/removed tokens,
  configured model pricing/cache multipliers, and a scheduling horizon
  (in turns or estimated remaining requests).
- Outputs: cold/warm classification, estimated prompt-cache rewrite
  penalty for rewriting at that position, expected saved tokens over
  the horizon, and a conservative `apply` / `defer` decision plus
  reason and estimated net savings.
- Provider cache internals are opaque; treat the formula as a
  conservative heuristic, not an exact provider model. Keep pricing
  configuration explicit (per-model input/cache-read/cache-write
  multipliers); never hardcode one provider's prices as truth.
- Default policy remains the current behavior when the new config is
  absent or disabled. Suggested new block under
  `vcc-brain.contextManagement`:
  `cacheCost: { enabled: false, mode: "conservative", horizonTurns,
  minSavingsTokens, prices }`; exact field names should follow
  existing config convention and be validated with the same
  fail-loud parsing as other options.
- Conservation rule: never trim, compile, or request compaction solely
  because cache-cost math says so if it would violate the existing
  safety exclusions or shrink guarantees.

Tests: table-driven cases for cold cache, warm cache with large/small
suffix, missing prices conservative fallback, zero/negative savings,
horizon changes, and disabled/legacy behavior.

### WB-2 — Cache-aware trim gate and coalescing (`opencode-v2`, then `pi`)

Wire WB-1 into request reduction:

- In `packages/opencode-v2/src/context.ts`, replace the unconditional
  "trim whenever over threshold" path with a planner decision:
  wait / trim now / trim selected tail items only. When the cache is
  warm, prefer replacements nearest the tail (shorter invalidated
  suffix) or defer until a cache-cold/post-compaction point; when cold
  or after compaction, trim broadly as today.
- Coalesce trim epochs: do not rewrite the same prefix repeatedly for
  small gains; keep omission keys/idempotency and byte-identical
  rebuilt replacements. Respect the existing dedup/backoff for
  compaction requests.
- Extend receipts additively with cache-state and expected-savings
  fields (provider token counts, estimated removed tokens, decision,
  estimated penalty/net). Do not put payload content in receipts;
  preserve existing receipt shape compatibility for readers.
- Keep `keepRecentTurns`, ratio/hard-cap, `read_omitted`, and all
  existing exclusions. Do not trim tool-call inputs, user messages,
  pending/running/errored calls, or preamble/system parts.
- Pi: wire the same decision path if its adapter exposes the needed
  counters; because Pi has no host prompt-cache report, use the
  conservative floor/horizon fallback and document that coldness is
  unknown rather than measured. DSH remains out of scope (no request
  seam).

Tests: fail-before/pass-after unit tests proving a warm-cache trim is
deferred when net-negative and applied when net-positive; safety
vectors; idempotent re-trim; receipt shape; Pi fallback; disabled
config leaves legacy behavior unchanged.

### WB-3 — Unified planner and pressure-compaction ownership (contract-gated)

Decide one per-request policy across trim, preamble refresh, and
pressure compaction:

- Phase 1 (safe, no coexistence change): Brain's planner owns cache
  gating and coalescing for trim and preamble refresh; existing
  pressure triggers remain as configured, still yielded when a
  foreign compaction engine owns shaping.
- Phase 2 (requires explicit contract update): if Brain is to schedule
  pressure relief while VCC owns shaping, update
  the existing shared coexistence spec
  (`~/operator-memory/.vcc-brain-shared/specs/reference/coexistence.md`)
  and `specs/opencode-v2/implementation.md` so Brain may request
  pressure through the host compaction service while VCC remains the
  sole shaping provider and sole recall surface. No new cross-repo
  contract is needed: detection and `isShapingActive` stand-down already
  exist; this is an amendment to the existing contract. Brain still
  registers no competing checkpoints/snapshots/recall tools. Validate
  against external-engine detection and stand-down tests
  (`provider-detect.test.ts`, `index.test.ts`, `context.test.ts`).
- Compare actions in one deterministic cost decision: wait, trim now,
  request compaction now (when owned), or refresh preamble (existing
  cold-cache rule). Coalesce so a planned compaction and trim do not
  pay prefix invalidation twice.
- Avoid changing task-complete compaction semantics; it is separate
  from pressure scheduling and has its own floor.

Tests: planner decision table; coexistence stand-down with scheduler
enabled; no duplicate recall tools; compaction request dedup/backoff
preserved; task-complete still flows.

### WB-4 — Realized cache-cost telemetry and calibration

Turn captured step counts into feedback:

- Extend trim/compact/refresh receipt summaries (context-log under
  `~/.vcc-brain/state/context-log/<sessionID>.log`) with optional
  fields: cache state before, next-step `cacheRead`/`cacheWrite`,
  predicted vs observed change, estimated net token/cost savings.
- Add a summary path through the existing status surface (where the
  adapter exposes one) showing recent trim/compaction decisions,
  cache-miss indicators, and cumulative estimated savings. Keep raw
  payloads out of summaries and logs; preserve redaction behavior for
  any model-bound output.
- Provide calibration tests using synthetic provider counts: a trim
  followed by a cacheRead collapse is recorded as a miss; a benign
  trim on a warm prefix records its actual effect. Do not assert
  provider prices as facts; report configured estimates and observed
  token deltas separately.

Tests: receipt backward compatibility, redaction unaffected, synthetic
provider counters, status rendering, failure paths best-effort.

### WB-5 — Deterministic transient frames beyond compaction fire (stretch, Brain-owned shaping only)

Use the in-tree VCC region compiler
(`packages/core/src/context/compiler.ts`) to compile stale completed
spans transiently at cache-cheap points between compaction fires:

- Replace old completed assistant/tool spans with deterministic frames
  carrying exact `(seq N)` pointers; keep the snapshot original on
  disk; abstain when the framed view is not smaller or validation
  fails.
- This widens deterministic coverage toward Sleev-like continuous
  reduction without inference calls, but it depends on recall
  ownership:
  - Brain already owns its compiler, per-session snapshot, and
    `vcc-brain-recall`/`vcc-brain-search` surface when it is the sole
    provider. Brain-only transient frames extend that existing stack
    behind the cache-cost gate; no new compiler or recall surface.
  - When VCC owns shaping, the existing shared coexistence contract
    already disables Brain shaping, snapshots, recall tools, and
    pressure scheduling; `isShapingActive` is the implemented
    stand-down switch. Transient frames therefore stay off in that
    mode by honoring the existing holster rule — no new detection, no
    new off-switch, and no new cross-repo contract. Enabling Brain
    frames alongside VCC would require amending the existing shared
    coexistence spec and is not planned here.
- Preserve all safety exclusions; never mutate tool-call inputs,
  user messages, pending/errored calls; keep fork/quarantine
  fail-closed behavior.

Tests: token-shrink abstain, pointer resolution, snapshot original
preservation, cache-aware gating, coexistence off-switch.

### WB-6 — Specs, config, docs, and evaluation

- Add a shared spec in `~/operator-memory/.vcc-brain-shared/specs/`
  for cache-cost policy and scheduling (for example
  `specs/context-cost-scheduling.md`), covering coldness semantics,
  pricing config, trim eligibility, receipt fields, coexistence
  ownership, and safety invariants. Amend the existing
  `specs/reference/coexistence.md` only if ownership changes.
- Update `specs/opencode-v2/implementation.md`,
  `specs/pi/implementation.md`, `specs/reference/coexistence.md`,
  `docs/harnesses/opencode-v2.md`, `docs/harnesses/pi.md`,
  `docs/troubleshooting.md`, and package READMEs as behavior changes.
- Run the repository's existing test/typecheck/lint gates for any
  adapter touched.
- Offline evaluation: replay synthetic or captured step-token/message
  fixtures under legacy vs cache-aware policies; compare estimated
  input/cache-read/cache-write cost, cache-hit ratio, trim volume,
  compaction count, and recall availability. Live provider sessions
  require explicit user approval and explicit model selection; no
  savings claim before measured evidence.

## Non-goals / boundaries

- No local gateway, transparent proxy, or cross-harness interception;
  this is host-hook based.
- No changes to DeepSeek's frozen request contract, no trim on DSH.
- No changes to Claude Code/Codex beyond their existing memory-only
  adapters.
- No duplicate compaction stack or recall surface when VCC owns
  shaping.
- No change to VCC's checkpoint marker, package identity, or snapshot
  contract from this repo.
- No live threshold-filling sessions without explicit approval.

## Dispatch checklist

1. **Brain-A — policy core:** WB-1 cache-cost model + config parsing +
   tests. Depends on nothing else; do not touch adapter behavior yet.
2. **Brain-B — OpenCode trim gate:** WB-2 OpenCode integration +
   receipts + calibration tests, using existing `isCacheCold` and step
   counts. Depends on Brain-A.
3. **Brain-C — telemetry/status:** WB-4 realized-savings fields and
   summary rendering; can run in parallel with Brain-B after receipt
   field contract is agreed.
4. **Brain-D — coexistence planner:** WB-3 contract change and planner;
   start only after an explicit ownership decision and update the
   coexistence spec first.
5. **Brain-E — Pi parity:** WB-2 Pi fallback + docs; optional after
   OpenCode proof.
6. **Brain-F — transient frames:** WB-5; Brain-owned shaping only
   (existing `isShapingActive` holster keeps it off when VCC is
   active); depends on Brain-A/B for the cache gate and reuses the
   existing compiler/snapshot/recall stack.

Each Brain session should update the shared specs and catalogs in
`~/operator-memory`, add fail-before/pass-after tests, and run the
repository's own verification commands before declaring done.

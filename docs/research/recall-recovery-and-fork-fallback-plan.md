# Plan: recall recovery receipts (#1) and fork parent-snapshot fallback (#2)

**Status (updated after implementation and live pilot, 2026-12-27):**

- **#1:** slim hygiene version implemented and committed locally as `96ad8d7`
  (single consolidated expiry error per failure, drops misleading
  `re-compact or search` advice, bounds listed seqs to 12; `formatRecallReply`
  and `[payload aged out]` intentionally unchanged). Pre-registered 2×4 live
  A/B pilot (`expiry-receipt-pilot.md`, runId
  `2026-12-27T06-31-56-850Z-d441`, `opencode-go/deepseek-v4.1-flash` on host
  v2.6.7) tested legacy vs new expiry strings on neutral-prompt quizzes:
  **NO demonstrated behavioral benefit** (both arms 0 fabrications and 16/16
  `UNVERIFIED` abstentions per arm; exposure gate 4/4 each). Conclusion: keep
  the hygiene fix for truthful advice and bounded multi-seq strings, make NO
  anti-fabrication benefit claim, and do not add aged-body footers.
- **#2:** still parked / conditional (no trigger observed).
The original design/open-questions sections below are retained as the record
of what was planned before implementation and the pilot.

## Provenance

Source: review on 2026-12-27 of upstream
[`Tranquillitatis-Lab/dsh-live-compact`](https://github.com/Tranquillitatis-Lab/dsh-live-compact)
releases **1.1.23 through 1.3.3** (1.3.3 released 2026-12-27). The previous
review (`vcc-v2-comparison-plan.md`, dated 2026-12-20) covered up to 1.1.22.

Two upstream mechanisms were triaged as borrowing candidates for this repo;
the rest of 1.1.23–1.3.3 was judged non-applicable (see Excluded ideas below):

- **#1** ← upstream **1.3.2 (#187)**: after backing up native
  `compaction/summary` output to `official-*.txt`, Live Compact appends a
  `[shadow:official:<id>]` recall pointer and an explicit guardrail forbidding
  the model from inventing missing code tables/mappings — telling it to read
  the archive or ask the parent agent/operator instead (motivated by non-team
  subagents fabricating initial task mappings when `read_own_chat`/`recall`
  were restricted).
- **#2** ← upstream **1.2.3 (#131/#132)** and **1.3.3 (#207/#209)**: V4
  `rewind`/`fork` sessions read-only map parent-session archives on recall
  demand after verifying the inheritance boundary and original event; they
  refuse when unverifiable and label the result when only a summary/preview
  was inherited.

## Plan #1 — Actionable anti-fabrication recovery receipts (candidate, to design next)

### Goal

When recall cannot return original content (evicted seq/checkpoint, aged tool
body, or unresolved reference), the **receipt returned at the moment of
failure** must steer the model away from fabricating codes/mappings/constraints
and away from useless recovery loops — without weakening fail-closed semantics
or editing verbatim `engine/`.

### Current failure surfaces (mapped 2026-12-27)

All are produced in `snapshot.mjs` and shared by `vcc_recall` and `/vcc-recall`:

1. **Evicted / expired reference errors** — `resolveRecallSelections`:
   - `snapshot.mjs:1060`: `checkpoint ${ordinal} has expired (bounded retention: re-compact or search for its content)`
   - `snapshot.mjs:1085` (`type: "seq"`) and `:1106` (evicted `result` seq):
     `seq ${seq} has expired (bounded retention: re-compact or search for its content)`
   - Delivery: on any error `vcc_recall` returns `resolved.errors.join("; ")`
     directly as `{ content }` (`index.ts:1337-1338`) and `/vcc-recall` replies
     `**/vcc-recall** — ${errors.join("; ")}` (`index.ts:1106-1111`).
   - Two defects: (a) **"re-compact" is misleading** — compaction compiles the
     live message window and cannot un-expire a bounded snapshot payload;
     (b) the message says nothing about not guessing or where else to get the
     value. Also, if `N` seqs expire in one request, the full sentence repeats
     `N` times via `.map` + `join("; ")` (token waste that grows with miss size).
2. **Inline expired-seq placeholders** — `recallFromSnapshot`
   (`snapshot.mjs:1871-1884`): rewrites the verbatim engine placeholder
   `[seq N: not found in this session]` (`engine/recall.mjs:299`) to
   `[seq ${seq} has expired: no longer retained (bounded retention)]` when
   `seq < session.nextSeq`. Surfaced through `formatRecallReply`
   (`snapshot.mjs:1596-1598`, header shows `, N missing`).
   - Note: for `type: "seq"`, `resolveRecallSelections` already returns
     `selections: []` when *any* requested seq is evicted, so this inline path
     is largely defensive today — worth confirming before investing wording
     effort here.
3. **Aged tool-result bodies (the common partial miss)** — `recallBlock`
   (`snapshot.mjs:1708-1709`): when a message is still retained inside the
   500-message cap but its tool payload aged past
   `snapshotFullPayloadMessages` (default 60), recall succeeds with the
   message's other parts and substitutes
   `[payload aged out: original tool result is no longer retained]`.
   - This is the **most frequent** real-world incomplete recall, returns a
     success-shaped `formatRecallReply`, and carries no guidance on what to do
     next (nor any caution that disk contents may have changed since the cut).
4. **Beyond-high-water / never-existing `not found`** — `snapshot.mjs:1062`
   and unmapped `engine/recall.mjs:228` errors. Distinct contract: must NOT be
   relabeled as expired (`wiring-selftest.mjs:239,243` asserts both surfaces
   keep `has expired` and `not found` mutually exclusive).

### Invariants and constraints

- **Fail closed:** never substitute a neighboring seq, never return silent
  partial content as if complete, never merge expired and `not found`.
- **Verbatim engine untouched:** `engine/recall.mjs` strings are pinned by
  `engine/selftest.mjs:693,722-723`; keep all edits in `snapshot.mjs` (and
  `index.ts` only if call-site formatting or tool description changes).
- **Compatibility tokens:** `scripts/prove-recall.mjs:153` checks
  `e.includes("has expired")`; `wiring-selftest.mjs:239,243` checks
  `has expired` / `not found`. Keeping the `has expired` phrase and the
  `not found` separation avoids breaking proof tooling.
- **Shared command/tool consistency:** today both surfaces share
  `resolveRecallSelections` + `formatRecallReply`. A design that gives the
  model richer recovery instructions but keeps the operator's slash reply
  short must do so deliberately (e.g., shared core receipt vs tool-only
  suffix), and `wiring-selftest.mjs` parity assertions updated accordingly —
  or keep both identical and budget the shared text tightly.
- **Spec sync on implementation:** `.vcc-brain/specs/recall-horizon.md` (lines
  5 and 15, fail-closed + shared missing/expired/not-found receipt contracts)
  must be updated when the wording lands, not before.

### Open design choices for the next discussion (implementation efficiency)

- **Scope:** only (1) expired `resolveRecallSelections` errors, or also (3)
  the high-frequency `[payload aged out]` marker (and (2) for consistency)?
  Including (3) likely captures most of the real behavioral benefit.
- **Deduplication / structure:** avoid `N` copies of a long hint. Options to
  weigh: single consolidated error line listing expired seqs plus one shared
  guidance sentence, versus a structured return / formatter-level footer so
  `index.ts` does not string-munge `errors.join("; ")`. Keep `selftest.mjs`
  churn minimal (exact-string assertions currently at `selftest.mjs:1018,
  1055,2207,2217` and `fidelity-selftest.mjs:236`).
- **Recovery alternatives to name (and their caveats):**
  - `vcc_search` with a specific keyword/needle to locate surviving checkpoint
    excerpts or retained neighboring text (already `RECALL_GUIDE` advice).
  - Re-reading a source file from disk — **caveat:** disk now ≠ exact historical
    bytes at cut time; helpful for current code/constraints, wrong if the
    question asks for historical output. Wording must distinguish "current
    state" from "exact original output".
  - Asking the operator (or parent agent when in a subagent) for the exact
    code table / constraint, and explicitly marking the value unrecovered
    rather than reconstructing it from memory.

### Test and proof sketch (to refine before coding)

- **Offline / deterministic (must pass):**
  - TDD: new/updated failing vectors first in `selftest.mjs` and
    `fidelity-selftest.mjs`, plus `wiring-selftest.mjs` coverage for both
    `vcc_recall` and `/vcc-recall` across: evicted seq, expired checkpoint
    ordinal, evicted `result` id, aged tool body (partial payload), and
    beyond-high-water `not found` (negative control: unchanged semantics, no
    `has expired`).
  - Assert multi-miss receipts do not repeat the guidance block `N` times.
  - Gates: `npm run test`, `npm run test:wiring`, `npm run typecheck`,
    `npm run lint`, `npm run lint:md`, `npm run prove:recall` (still 0 silent
    losses, 300/300 wide retained recall).
- **Live behavioral proof (requires explicit owner approval + explicit
  `--model`, run from `examples/`, never window-filling):**
  - **Ceiling-effect trap to avoid:** the existing CURR20 quiz in
    `tool-payload-horizon-verdict.md` already produced **0 fabrications** with
    current wording (model wrote `NOT-RECOVERED` and 0/8 recovered). Re-running
    that same quiz before vs after can show 0 → 0 and prove nothing.
  - To measure an improvement, use paired baseline-vs-treatment arms on a
    model/quiz that actually fails sometimes, with tasks where guessing is
    tempting (e.g., non-obvious code tables/mappings, opaque identifiers, or
    withheld config keys rather than well-formatted `NOT-RECOVERED` prompts),
    and/or subagent contexts where the operator is not directly addressable.
    Isolate on-disk source files only if testing pure archive recall; run a
    separate condition if measuring the "re-read from disk" branch (with files
    either unchanged or deliberately modified to test stale-vs-current
    handling).
  - Metrics: fabrication rate (invented codes presented as fact), honest
    unrecovered reporting, wasted-action rate (re-calling `vcc_recall` on the
    same expired seqs, or attempting compaction expecting `re-compact` to
    help), successful legitimate fallback (`vcc_search` hit, correct disk
    re-read, or correctly directed question), and added receipt token cost.
  - Tag evidence with `opencodeVersion` + `pluginVersion`; no live run without
    explicit user approval.

## Plan #2 — Read-only parent-snapshot recall fallback after fork (parked / conditional)

### Gap relative to our current fork design

We already ship namespace-based fork seeding (`planForkSeed` in
`snapshot.mjs:389`, `docs/research/fork-namespace-design.md` and live verdict):
retained parent messages up to a verified boundary are copied into the child's
snapshot namespace (with quarantine fallback on unverifiable lineage). Items
**outside** that seeded copy — aged out of the parent's own bounded snapshot,
or skipped by seeding rules — fail closed in the child.

### Idea (only if unparked)

On a child recall miss for a reference at or below the **verified** fork
boundary, perform a **read-only** lookup in the parent session's stored
snapshot envelope rather than mutating or widening the child's namespace:

- Strictly filter parent rows to the verified boundary (by durable parent seq
  identity / fork high-water — never positional index, never child namespace),
  so parent activity *after* the fork can never leak into the child.
- Never renumber (`vccSeq` stays original); never write back into the child
  snapshot on a read (or define an explicit, separately reviewed backfill
  rule — default no write).
- Honor quarantine/untrusted-lineage states fail-closed: if lineage is
  quarantined, refuse parent fallback just as seeding does.
- Label provenance in the receipt (e.g., read from parent snapshot, and state
  when only summary/preview survives) so the model knows content origin.
- Bound cross-session storage reads and consider multi-fork chains (parent of
  a parent): cap chain depth to 1 unless explicitly designed otherwise.

### Why parked, and unpark trigger

Namespace isolation was chosen deliberately after fork namespace bugs, and
Live Compact's lazy mapping exists because its DSH V4 fork does not seed a
child copy. Unpark only if **observed real fork recall misses** show pre-fork
targets present in the parent snapshot (or expected recoverable) failing in
the child — not speculatively. If unparked, needs offline lineage/quarantine
vectors plus a live fork recall verdict before release.

## Excluded ideas from 1.1.23–1.3.3 (recorded so they are not re-proposed)

- **Full-line-only host prune-marker matching (their #159, v1.3.1):** their
  bug was inferring "already pruned" by scanning text for marker literals. We
  never derive cut/prune state from scanned markers — excerpts are pure size
  budgets and our elision markers are emitted at compile time. Not applicable.
- **Penro Loop L1/L3 adaptive economics (decaying archive-miss penalties, λ
  presets, `turnEndMinGain` / 8× rewrite deferral):** these tune continuous
  per-turn ingress-offload and model stage-folding loops. For checkpoint-at-fire,
  abstaining on a low-gain cut hands off to host native LLM summarization (which
  `vcc-v2-comparison-plan.md` arm B proved drops needles and pointers), not to
  a later turn of our own deterministic cut. Stateful miss-driven cut budgets
  would also complicate `configHash` determinism for unproven gain.
- **L3 model stage-folding presets / `<penro_directory>` / `toolOperation`
  ingress read protection / Web capsule & Freeze UI:** depend on their per-turn
  shaving or LLM-folding architecture. Per-session pause is already shipped as
  `/vcc-compaction on|off`. Model stage folding remains on the standing
  skipped list in `vcc-v2-comparison-plan.md`.

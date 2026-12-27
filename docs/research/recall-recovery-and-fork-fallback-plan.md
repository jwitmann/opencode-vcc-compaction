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
- **#2:** narrow Gap-1-only read-only variant implemented locally as `b1ccd95`
  (owner chose "Offline TDD + #2 impl + live probe script" after reviewing the
  tradeoffs). Scope narrowed from the original open-ended plan: `type: "seq"`
  only, only originally inherited seqs persisted in `lineage.seededSeqs`, never
  on child `not found` misses, never on quarantine/namespace mismatch/legacy
  seeds without `seededSeqs`. Offline TDD red→green + all offline gates passed;
  **live mechanism probe EXECUTED 2026-12-27** on `opencode-go/deepseek-v4.1-flash`
  (host `v2.6.7`, runId `2026-12-27T07-11-56-032Z-forkfb`, protocol + full results
  in `fork-parent-fallback-probe-plan.md` Section 8): #2 `targetOracle` and all
  post-fork leak/`not found` guards PASSED on TREATMENT while BASELINE expired
  and recovered 0 bytes; overall pre-registered `armPass` stayed `false` due to
  one auxiliary tiny-cap (`snapshotMaxMessages: 24`) child retention-churn guard
  (`childTailLocal`, identical in both arms — parked in `docs/NOTES.md`).
  Detailed implementation process record below.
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

## Plan #1 — Actionable anti-fabrication recovery receipts (closed — slim hygiene shipped, pilot null)

_Pre-implementation proposal retained below as historical record; final outcome is in the top Status block and `expiry-receipt-pilot.md`._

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
     `selections: []` when _any_ requested seq is evicted, so this inline path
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

## Plan #2 — Read-only parent-snapshot recall fallback after fork (executed — narrow variant implemented and live mechanism-tested)

_Pre-implementation parked proposal retained below as historical record; unparked by owner for narrow construction — final outcome, live results, and follow-up churn fix (`dd89667`) are in the top Status block and dated records below._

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
  so parent activity _after_ the fork can never leak into the child.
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

## 2026-12-27 implementation and process record for #2 (commit `b1ccd95`)

### Why #2 was unparked for construction despite no natural incident

Owner asked: "Can we build a TEST/PROBE for #2 even if we don't have this
scenario?" Before designing tests, a read-only `node -e` reproduction against
then-HEAD `031dddf` used the REAL `retainSnapshotMessages`, `planForkSeed`, and
`resolveRecallSelections` to manufacture Gap 1 with zero LLM calls:

- parent 30 messages retained; `planForkSeed` (`through` `fp30`) seeded all 30
  into a child; then under **default 500 cap** child added 520 messages → child
  retained 500 post-fork rows, parent still held `seq 2` with exact bytes
  `parent secret table row 2 code=CANARY-XYZ-2`, yet child resolution returned
  `seq 2 has expired (...)`. Same result at small cap 20 (30 child rows added).
Conclusion: the gap is deterministically constructible as a pure state of our
own snapshot envelopes — scarcity in real logs makes _frequency_ unknown, not
_testability_. The probe/tests prove mechanism correctness only, never
real-world frequency (explicit lesson carried over from #1's null pilot).

### Design narrowing decisions and non-obvious findings from code tracing

1. **Persist `lineage.seededSeqs` allowlist instead of deriving `cutSeq` later.**
   Earlier analysis (section Plan #2 and discussion) flagged that `boundary:
   { type, messageID }` alone cannot reliably bound a parent lookup at recall
   time: boundary rows can age out of the parent snapshot, and re-running the
   `boundaryBeyondSnapshot` active-context proof fails once the parent advances.
   Writing `seededSeqs` (sorted unique `vccSeq`s of `readyPlan.messages`) into
   `lineage` at `readySeed` time solves this AND Gap 2 simultaneously: for
   `boundaryBeyondSnapshot` / `activeSeedMessages` seeds, `readyPlan.messages`
   contains ONLY the active-proven rows actually copied, so omitted or reverted
   items never appear in `seededSeqs` and can never be served by fallback.
   `seededSeqs` survives warm child writes because `index.ts` already carries
   `prev.lineage` forward unchanged (pinned by a warm-write wiring check).
   Legacy `seeded` envelopes without `seededSeqs` abstain fail-closed.
2. **Shared post-fork `vccSeq` overlap discovery (why fallback must never fire
   on child `not found` or on child hits).** At seed time child `nextSeq` is
   initialized to parent `nextSeq` (`H`). Both parent and child then allocate new
   `vccSeq`s starting at `H` independently — so parent post-fork rows and child
   post-fork rows have **overlapping numeric `vccSeq`s** by design. A child's
   post-fork pointer `(seq N)` for `N >= H` legitimately refers to the CHILD's
   own row. Therefore `recallFromParentSnapshot` only runs when the child lookup
   already failed with `has expired` (i.e. `eventAt(seq) === undefined` and
   `seq < childSession.nextSeq`), and additionally requires every missing seq
   `∈ seededSeqs`. Child hits and `not found` (`seq >= nextSeq`) never consult
   the parent — also pinned by zero-parent-read `store.get` spy assertions.
3. **All-or-nothing missing set and read-only contract.** If a request mixes a
   missing originally seeded seq with a missing non-seeded child-only seq, or if
   parent itself no longer retains any needed seq, the pure function returns
   `undefined` (abstain → original expired receipt unchanged) rather than
   silently partial-substituting. Deep-frozen input envelopes in `selftest.mjs`
   verify zero mutation, and wiring checks assert child store object reference
   unchanged. Never backfills child storage on read.
4. **Single shared Effect helper in `index.ts`.** `recallFromSeededParent` is
   shared by `/vcc-recall` and `vcc_recall` and reuses existing `readStored`
   (so storage rejections become `__vccReadFailed` with warn-log and fail closed
   without crashing recall). Parent storage key is only read after cheap
   guards pass (type `seq`, `kind === "seeded"`, valid `seededSeqs` array,
   `parent` string, `numberedRecall !== false`, single expiry error containing
   `has expired` or `have expired`). On success both surfaces return identical
   text: `formatRecallReply(...)` plus one trailing `[provenance: ...]` line
   (`formatParentFallbackRecallReply`), keeping 3-arg `formatRecallReply`
   byte-identical for all existing callers and pinned vectors.

### TDD red → green evidence and full verification

- Red run BEFORE product implementation (on `031dddf` tree):
  - `node selftest.mjs` → exit 1 (`SyntaxError: ... does not provide an export
    named 'formatParentFallbackRecallReply'`), saved `/tmp/vcc-fb-red-selftest.log`.
  - `npm run test:wiring` → exit 1 with EXACTLY 3 failing checks, saved
    `/tmp/vcc-fb-red-wiring.log`:
    1. `fork child persists originally seeded vccSeq allowlist in lineage`
    2. `fork child warm write preserves seededSeqs allowlist`
    3. `fork parent fallback returns exact parent content + provenance on BOTH surfaces`
    Crucially, ALL negative-control wiring checks written in the same batch
    (beyond-high-water `not found` never consults parent, legacy `seeded`
    without `seededSeqs` abstains, quarantined child abstains, parent namespace
    mismatch fails closed) ALREADY PASSED on unpatched code — they are genuine
    regression guards against an over-broad implementation, not vacuous red
    checks. (One pre-red test fixture correction was made before capturing red:
    pointed the child-local retained check at tool-result row `pp3` carrying
    `TOOL-FORK-BODY` rather than tool-call row `pp2`.)
- Green run AFTER implementation: full battery
  `{ typecheck && test && test:wiring && lint && lint:md && prove:recall }` →
  exit 0 (log `/tmp/vcc-fb-gate.log`). One TS/JSDoc fix needed en route:
  `@param maxRecallTokens` → `@param [maxRecallTokens]` in
  `recallFromParentSnapshot` JSDoc so `tsc` treats arg 6 optional.
- New coverage added: 17 pure `selftest.mjs` checks + 7 new/extended
  `wiring-selftest.mjs` checks (real hook seeding of `seededSeqs` cold + warm,
  real `vcc_recall` tool and `/vcc-recall` command parity `cmdText === tool.content`,
  storage `gets` spy delta assertions). `engine/` untouched (verbatim port);
  checkpoint marker format unchanged; no config flag added.
- Code commits: implementation + tests `b1ccd95` (`feat: add read-only parent
  snapshot recall fallback for seeded forks`). Durable brain contract:
  local gitignored `.vcc-brain/specs/fork-parent-fallback.md` (indexed in
  `.vcc-brain/catalog.md`).

### Release boundary and live-proof status (updated post-live, 2026-12-27)

- Live host mechanism probe was executed after owner approval on
  `opencode-go/deepseek-v4.1-flash` — full results and incident log in
  `fork-parent-fallback-probe-plan.md` Sections 8–9, committed JSONL in
  `docs/research/live-evidence/2026-12-27T07-11-56-032Z-forkfb.jsonl` and
  `2026-12-27-forkfb-tail-supplement.json`. Temporary `/tmp/vcc-fb-worktrees`
  worktrees were cleanly removed after the run (recreate commands in probe doc).
- README / CHANGELOG do NOT make any recall-improvement or fork-pain claim yet;
  behavior ships as narrow, read-only, fail-closed, and zero-cost on child hits
  and non-seeded misses. Pre-existing side finding parked in `docs/NOTES.md`:
  unused `trial` param Biome warning in `scripts/probe-expiry-receipt-pilot.mjs:392`.

### Peer-review pass and remediation (pre-release, subagents `fb-*`)

Three investigation-only specialists (`peer-review` skill cadence) reviewed
`031dddf..b1ccd95` plus the uncommitted probe script. **0 Blocking findings.**
Remediation applied and verified:

- **style-enforcer** — fixed `readySeed` `lineage` indentation (now aligned to
  18/20 with sibling keys), fixed the `+ \`--model\`` doc wrap whose `- ` line
  continuation rendered as a nested list bullet inside a parenthesis, named
  the process-record heading explicitly, and standardized `arm` parameter
  naming across probe helpers and loop.
- **pattern-guardian** — aligned probe CLI with sibling conventions: `parseCli`
  wrapped in `try/catch` emitting `ERROR: ...` + exit 2, `--help` support,
  `--model` `provider/model` format validation, and dry-run gate `!yesLive ||
  !model` (so `--yes-live` alone is a side-effect-free dry run matching the
  header and siblings; `--yes-live` + bad-format `--model` exits 2 cleanly).
  Adopted `mkdtempSync(join(tmpdir(), "vcc-fork-fb-"))` and sibling `cleanup()`
  ODF `runtime-status.json` cleanup + `examples/opencode.jsonc` byte restore.
  Hoisted shared `MAX_RECALL_REF_CHARS` (4000) and `MAX_RECALL_SEQ_WIDTH` (6000)
  constants (message strings byte-identical, suites green). Deliberately did
  NOT refactor `planForkSeed`'s lineage-trust checks into a shared predicate
  (Note-level only, different `unavailable(reason)` return contract; avoiding
  extra churn on fork-critical seed paths). `index.ts` expiry pre-check string
  match retained per spec and documented in spec.
- **code-reviewer** — verified no leak/cross-namespace/child-substitution or
  writeback bugs. Two Should-fix items fixed with TDD evidence:
  (1) **Budget/cap truncation over-claim:** reviewer reproduced that
  `recallSession` budget/`MAX_REQUEST_SEQS` (5000) truncation leaves
  `missing: 0`, so `parentSeqs` listed seqs never emitted. Added failing pure
  check `recallFromParentSnapshot(..., "1-10", meta, 15)` → red log
  `/tmp/vcc-fb-trunc-red.log` (actual `seqs:[1], skipped:9, missing:0` yet
  `parentSeqs:[1..10]`). Fixed by abstaining whenever `recalled.truncated` or
  `skipped > 0` or `missing > 0`, plus intersecting `parentSeqs` with emitted
  `recalled.seqs`; green (`/tmp/vcc-fb-trunc-green.log`).
  (2) **Loose `vcc_search` matching in probe script:** `callToolWithAgent` now
  also requires `String(p.state?.input?.pattern) === token` for `vcc_search`,
  and `searchSeqForToken` asserts raw hit content contains the exact `token` —
  so `seqLeak`/`seqTarget` cannot come from an unrelated search call and pass
  a guard for the wrong reason. Reviewer Notes documented (5,000 `seededSeqs`
  defensive cap now in spec; mixed expired+future request may do one read-only
  parent read before pure abstention, zero leak; verified `opencode --version`
  runs before `tmpRoot` creation in actual file order so version failure does
  not orphan `/tmp` scratch dirs).

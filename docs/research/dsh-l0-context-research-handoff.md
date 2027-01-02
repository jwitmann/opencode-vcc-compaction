# DSH L0 context research — handoff brief for a DSH session

**Status:** Research handoff brief authored 2027-01-02 from the
`opencode-vcc-compaction` session. Intended reader: a fresh DSH session
with access to `/home/jerome/dsh-compaction-vcc`, a Cordis/DSH plugin
workspace, and the DSH installation docs. Nothing in this document is
implemented or scheduled in `opencode-vcc-compaction`; that repo remains
deterministic, LLM-free compaction/retrieval for OpenCode.

## 0. Starting point: what L0 already gives you on DSH

**Do not rebuild basic full-history search/recall.** On OpenCode, most of
`opencode-vcc-compaction`'s complexity (bounded snapshot mirror, 60-body
payload aging, `vccSeq` synthesis, fork paging allowlists) existed only
because plugins could not read full session history. On DSH, none of that
is needed.

Verified on 2027-01-02:

- Running DSH version: **`0.4.0-rc.2`** (read via `cordis` Runtime
  inspection). Earlier API notes in the OpenCode repo's survey cited
  `0.4.0-rc.1`; re-verify exact method signatures against installed
  `0.4.0-rc.2` types before coding.
- Local `dsh-compaction-vcc` checkout: `/home/jerome/dsh-compaction-vcc`
  at commit `19aba17` (`feat: add allOf cross-line conjunction to search`).
  Per its README and `src/` (`search.js`, `recall.js`, `compiler.js`), it
  already provides:
  - Deterministic, zero-model compaction (`/compact` compiles in well
    under a second; `(seq N)` and `result N` pointers).
  - `search` and `recall` tools plus `/recall` command reading the
    **entire append-only session log, including compacted spans** — no
    snapshot horizon, no tool-body aging.
  - Long-line search windows (>800 chars → ~windowed slice with
    `[chars A-B of L]`), `recall` `query`/`offset` with **4800-char**
    forward seek windows and `next offset` receipts, `search` cursor
    paging with `afterSeq` (exclusive) / `throughSeq` (inclusive fixed
    upper bound so new appends never extend a walk forever), and
    cross-line `allOf` (1–8 lowercase literal substrings).
  - Version 2.3.0 preset auto-takeover (wraps `agentPresets.register` to
    swap `compaction-basic` rows for VCC inside presets).
- Live Cordis services confirmed present in the `0.4.0-rc.2` Service
  catalog during authoring:
  - `ctx.compaction`: `compactIfNeeded`, `compactNow`, and
    **`compactRegion(start: SessionSeq, end: SessionSeq, agent, signal?)`**.
  - `ctx.tokenMeter`: `contextPressure(session)`, `measure(session, requestHeader?)`,
    `estimateMessage(message)`.
  - `ctx.toolResultPruner`: deterministic head/middle/tail transforms
    (`pruneContent`, `pruneSession`, `measureContent`).

**License caution:** `dsh-compaction-vcc` since 2.0.0 is **split-license**:
upstream/inherited parts MIT, fork additions/modifications **MITNA-1.0**
(source-available, non-OSI, "No Anthropic" field-of-use restriction).
Do **not** copy fork-only `dsh-compaction-vcc` source files wholesale into
MIT-only codebases without checking the `LICENSE` split. Calling its
mounted tools or writing an independent plugin against host APIs avoids
this entirely.

## 1. Research scope and non-goals

**In scope:** deterministic, log-grounded mechanisms built on native L0
(`session.events` / `readEvents` / `snapshotEvents`, durable surface
replacements, `fork(at)`), plus controlled offline/live evaluations.

**Out of scope / settled elsewhere:**

- **LLM subcall RLM and LLM-generated compaction summaries.** In VCC they
  violate the deterministic, byte-reproducible, LLM-free contract. A
  separate RLM harness effort on OpenCode (2027-01-01) was archived as
  **unproven, never cleanly tested live** (not falsified), after repeated
  harness bugs and an inline-context ceiling tie. RLM remains a valid
  research topic *elsewhere* if someone deliberately funds a
  non-LLM-free experiment, but it is **not** part of this plan.
- **Ephemeral per-request `raw/abstract/drop` flipping.** DSH does not
  expose a mutable full-history per-call hook (`agent/pre-step` rewrites
  only claimed incoming user messages; `agent/request` cannot mutate
  request messages). Durable surface rewrites on every turn append log
  events and thrash prefix caches. Per-request ephemeral policy sweeps
  belong on OpenCode (`context` hook), where VCC Brain already owns TRIM.
- **Direction A (lifting snapshot horizon on OpenCode).** Already
  resolved by using DSH's native log.

## 2. Three candidate research angles

### Angle 1 — `fork(at)` counterfactual branching as an experiment instrument (recommended infrastructure first)

**Hypothesis:** DSH's seq-exact forking removes cross-session variance that
dominates small-n A/B pilots, letting policy comparisons use far fewer
live trials at higher statistical power.

**Why L0 makes this different here:** `SessionForkOptions { at: SessionSeq }`
with native `inheritedEventCount` and `SessionHeader.parentSession` means
branch K and branch K+1 share a **byte-identical committed prefix** up to
an exact seq boundary S, rather than approximately similar sessions or
quarantine-prone seed allowlists. Every branch starts from the same
context tokens and (up to S) the same prefix-cache state.

**Experimental shape:**

1. Run or replay a real task session to a natural decision/compaction
   point at seq `S` (before quiz task is posed, or with task prompt
   delivered identically as the first post-fork user event on every branch).
2. Fork K branches at `at = S` (e.g. K = 3 arms × 4–6 paired scenario
   seeds — **same starting state per pair** instead of unrelated fresh
   sessions).
3. Apply one policy difference per branch (e.g. stock VCC vs
   `elidePriorCheckpoints` (prior-checkpoint elision); different
   `keepTokens`/tail policy; with vs without regional tool-result pruning).
4. Measure task exactness, fabrication count on negative controls,
   retrieval turns, and cumulative uncached input tokens + `cacheReadTokens`
   from committed `assistant/message` usage records.

**Offline pre-work (zero model tokens):** inspect real existing sessions
and their fork trees already under `~/.dsh/sessions/` to verify fork
parent/child linkage fields and how many real branch points exist at
compactable seqs. Build pure replay scoring over exported event JSON
before any live fork runs.

### Angle 2 — Regional compaction + L0 re-expansion vs retrieval-dependent checkpoints (recommended first policy test, run inside Angle 1's harness)

**Hypothesis to test (not assumed true):** full-range compaction hurts
primarily because it forces the model to *decide* to search and recover
elided facts (an unreliable, model-choice-dependent step). Replacing
selected sub-spans while restoring relevant spans verbatim from L0 can
reduce resident tokens without the retrieval-turn tax.

**Mechanism enabled by L0:**

- Instead of only whole-history compaction checkpoints, use targeted
  partial-range replacements over `[startSeq, endSeq]` (via
  `ctx.compaction.compactRegion` where appropriate, or plugin-driven
  deterministic `surfaceOp: { op: 'replace', startSeq, endSeq }`
  citing `sourceEventSeqs` — confirm exact event field shape in
  `0.4.0-rc.2` `@deepseek-ai/dsh-session` types first).
- Because original events are **shadowed, never deleted**, a span that
  was elided can later be **re-expanded to its verbatim original L0
  bytes** (or kept raw while neighboring dead spans stay elided), not
  approximated by a model summary.
- Compare three arms from the *same* `fork(at)` prefix on a follow-up
  task that requires detail from span R:
  - **Arm A (stock VCC whole-cut):** normal VCC checkpoint; model may
    call `search`/`recall` on its own.
  - **Arm B (regional elision only, no auto-restore):** spans outside
    target working set elided; tests whether regional cuts beat global cuts.
  - **Arm C (regional elision + deterministic relevant-span restore):**
    restore span R's raw bytes to the surface *before* the quiz turn
    (driven by deterministic rule or benchmark-given relevant range in
    a mechanism-only test, then by a deterministic relevance heuristic
    for a product-plausible test). Tests the **upper bound** of
    eliminating retrieval tool calls, separate from heuristic quality.

**The honest trap to measure, not ignore — prefix cache invalidation:**
Every durable surface `replace` appends an event and invalidates the
cached prefix suffix from `startSeq` onward (and advances surface
`replaceGeneration`). A policy that saves 5k resident tokens but
invalidates 150k cached tokens on re-expansion may **increase** total
uncached input. Therefore:

- Never flip a span back and forth repeatedly (one-way or few-transition
  schedules only).
- Measure with `ctx.tokenMeter.measure(session)` before/after policy
  transitions and `assistant/message` usage (`inputTokens`,
  `cacheReadTokens`, `cacheWriteTokens`) across post-policy turns.
- Report **net uncached input tokens per correct answer** and
  **retrieval turns per correct answer**, not raw chars saved. (Unlike
  `opencode-go` in OpenCode pilots where `cost` reported `0`, token-level
  cache accounting in DSH is native in usage records.)

### Angle 3 — Full-log programmatic query environment WITHOUT LLM subcalls

**Hypothesis:** for structured cross-event questions that have no single
grep needle ("which files did we edit *after* the failing test, and which
were edited again in a later branch?"), letting the model run plain,
deterministic JS over the full event log in a sandbox/REPL beats multi-hop
`search`/`recall` paging in context bytes and turns.

**What L0 unlocks that OpenCode Code Mode could not:** on OpenCode,
Code Mode JS could loop over `vcc_search`/`vcc_recall`, but those tools
only scanned a bounded 500-message mirror with aged tool bodies. On DSH,
code can iterate `session` committed events directly across the whole
history, join tool calls to tool results, filter by seq window and event
type, and **print only a compact projection into context**.

**Two hard DSH durability rules (non-negotiable):**

1. **Persistent PTC kernel memory is a cache, never truth.** `dsh-ptc-runtime`
   explicitly does not restore `retainsState` kernel memory from a
   Session (`ptc-runtime/state-lost` fires on permanent environment loss;
   fork/resume start fresh kernels). Anything held in REPL variables must
   be **rebuildable by pure replay of committed session events** (or use
   `ctx.sessionProjections.register({ key, stateSchema, init, apply, view, stateVersion })`
   to maintain an incremental, checkpointed fold derived from committed
   events). Never let a model rely on unlogged kernel state.
2. **Never append custom session event types.** Per DSH
   `references/practices.md`, unknown non-`ignorable` session event types
   block Session reopen, `Session.append()` cannot set `ignorable`, and
   `appendPluginRecord` is reserved. Keep plugin metadata in `sessionProjections`
   state or a Cordis storage service.

**Cleanest mechanism-only pilot:** run it in an isolated `DSH_PROFILE`
with PTC preset enabled and no competing context plugins; compare:

- Baseline: `dsh-compaction-vcc` `search`/`allOf`/`afterSeq` + `recall`.
- Treatment: same baseline tools **plus** a read-only code-query path
  (or PTC environment function bound to read-only session events — never
  exposing raw session mutation or arbitrary FS writes to the query sandbox).
Score exact answer rate, tool/code round trips, model-visible bytes
printed, and CPU latency per query. Keep all VCC compaction itself
untouched and LLM-free.

## 3. Recommended sequence

1. **Step 0 (offline, ~1 hour, zero model calls):** survey `~/.dsh/sessions`
   format on installed `0.4.0-rc.2` (committed events, surface snapshots /
   `surfaceOp` records, fork linkage, `assistant/message` usage fields).
   Confirm exact TypeScript signatures of `SessionForkOptions`,
   `compactRegion`, surface replacement events, and `sessionProjections`
   against installed `node_modules/@deepseek-ai/...` types, not this brief.
2. **Step 1 (offline, deterministic replay):** build an offline replay
   reader for exported DSH sessions and test Angle 3 query primitives and
   Angle 2 regional-elision byte/cache counterfactuals offline.
3. **Step 2 (isolated live infra smoke):** in a dedicated `DSH_PROFILE`
   with a minimal preset (VCC compaction + the single candidate plugin;
   unmount `vcc-brain` TRIM and other context plugins), verify live
   `fork(at)` and surface `replace`/re-expansion mechanics on tiny
   sessions with explicit model approval.
4. **Step 3 (pre-registered pilot):** run Angle 1 fork-paired harness on
   Angle 2's three arms with pre-registered exactness, fabrication,
   retrieval-turn, and cache-adjusted token gates written to a dated doc
   **before** the first scored run. Only run Angle 3 live if Angle 1's
   paired harness proves it cuts variance meaningfully.

## 4. Failure lessons imported from OpenCode pilots (checklist)

These cost real runs on 2026-12-30 – 2027-01-01. Bake each guard into the
harness from day one:

- **Inline-context ceiling tie (the big one):** in the RLM pilot with
  `compaction.auto: false`, 60 logs (~376k tokens) fit inside
  `deepseek-v4.1-flash`'s context window; treatment answered 8/8 exactly
  in **one turn with 0 tool calls and 0 plugin calls**. Offline keyword
  headroom proofs do **not** prove an LLM with 376k raw tokens inline will
  fail. **Gate:** before any post-cut quiz, assert from the session's
  active surface view (not just a compaction flag) that target raw bodies
  are **no longer resident inline** (or measure how many raw bytes remain
  in the kept tail — `keepTokens` keeps tail messages raw and they *can*
  contain target answers). Do **not** run window-filling threshold fills
  without explicit user approval; prefer explicit `/compact` or `compactNow`.
- **Retrieval-tool non-adoption:** models may answer from context or guess
  instead of calling the mechanism under test. Record both an **adoption
  metric** (fraction of trials actually invoking the mechanism) and
  end-task metrics; include an adoption floor in `LIVE_SUPPORT` gates so
  a lucky context-only trial cannot be misread as mechanism success.
- **Isolated profile contamination:** the default live DSH profile on
  this machine already mounts `dsh-compaction-vcc` `recall`/`search` and
  VCC Brain tools. Never run A/B pilots in the user's default profile.
  Use an isolated `DSH_PROFILE` directory and print the resolved plugin
  list before spending tokens.
- **Fixture oracle independence:** compute ground truth from generator
  metadata or tool-call records, never from the regex used to query.
  Verify pre-quiz that every target item is present and unaged/elided as
  expected; fail before quiz tokens rather than scoring a broken fixture.
- **Tool/part names differ by host:** on OpenCode v2.7 bash tool results
  carried part name `shell` (not `bash`) and content-array `result.value`.
  Inspect real committed `tool/result` event shapes in DSH `0.4.0-rc.2`
  and project tool text through one shared helper (or host projection)
  rather than ad-hoc `.value` string assumptions.
- **Plugin lifecycle self-test before live:** exercise actual plugin
  mount + hook/tool execution against a mock `ctx` (or a local test
  runner) with timeouts before spending model tokens. Two OpenCode pilot
  attempts died on errors static lint (`recommended` preset) missed —
  also run `noUndeclaredVariables` on JS harness files.
- **Plugin API only, no hand-rolled HTTP in plugins:** use typed Cordis
  `ctx.*` services and registered tools. If an external Node driver needs
  to drive sessions, use official DSH CLI/API client libraries rather
  than constructing internal route calls inside plugins. Always pass an
  explicit session identifier — never rely on "continue last session"
  inside a shared working directory (it can attach to an unrelated
  session).
- **Pre-registration discipline:** frozen SHAs (`git rev-parse HEAD`),
  clean worktrees, `dsh --version` + plugin version/commit recorded on
  every JSONL row, explicit `--model` on every live run, dry-run default,
  explicit owner approval before any live model spend, and terminal stop
  rules (`LIVE_NO_SIGNAL` or one negative batch does not get re-rolled
  with post-hoc filtered pairs).

## 5. Pointers back to source documents (in `opencode-vcc-compaction`)

Repo path: `/home/jerome/opencode-vcc-port` (local `main`, unpushed docs
commits may exist).

- `docs/research/lossless-context-directions-harness-fit.md` — full L0–L2
  SOTA survey and DSH vs OpenCode seam matrix (note DSH row versions were
  verified at `0.4.0-rc.1`).
- `docs/research/rlm-subcall-direction-closure.md` — closure record for
  LLM-subcall RLM in VCC (archive tag `archive/rlm-subcalls`, non-`v` tag).
- `docs/research/direction-c-vcc-brain-handoff.md` — what was delegated to
  VCC Brain on OpenCode (per-request elastic `context` views), useful as
  the boundary of what *not* to duplicate on DSH.
- `docs/research/allof-search-live-pilot-verdict.md` — example of a clean
  pre-registered paired A/B protocol and `LIVE_SUPPORT` gate format that
  succeeded on OpenCode (`LIVE_SUPPORT` only merges on pre-registered
  thresholds, never on offline byte math alone).

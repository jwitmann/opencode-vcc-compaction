# Lossless context-compression directions and DSH vs OpenCode research fit

**Status:** Research survey and harness-fit analysis (2026-12-29). **No product code,
configuration, or shipped defaults changed.** No live model sessions were run.

**Scope:** L0–L2 context compression and control (archive losslessness, read-path
losslessness, and reversible working views). Forward-pass / bit-exact KV losslessness
("L3") and model-training tokenizer surgery are **out of scope** (owner decision
2026-12-29) and are excluded from the research tracks and recommendations below.

**Verified versions for harness claims:**

- OpenCode: installed `@opencode/plugin` `2.6.6`
  (`node_modules/@opencode/plugin/package.json:4`), matching the host line audited
  in `docs/research/session-history-access-plan.md` (host v2.6.6 / v2.6.7).
- DSH: running host `0.4.0-rc.1` (verified via `cordis_inspect` `Runtime.getVersion`),
  profile `dsh-tui`. Service/event contracts below were read live through
  `cordis_inspect` and cross-checked against the installed package READMEs and
  sources resolved from `DSH_INSTALL_DIR`. DSH is pre-1.0; re-verify signatures on
  upgrades rather than copying them forward.

External paper results quoted below come from the primary arXiv abstracts and
Anthropic's context-engineering article fetched on 2026-12-29. They are reported as
their authors state them, not independently reproduced here.

---

## 1. Executive answer: is this research easier inside DSH than OpenCode?

**Directionally yes for the largest cluster of "lossless" agent-context research —
lossless external logs, recall/search over full history, reversible elastic
working views, fork/branch studies, and code-driven programmatic context — but the
assumption is not universally correct.**

DSH has architectural primitives that match what the 2025–2026 literature calls
"lossless context control":

1. The append-only session log is the canonical store, directly readable by
   plugins (`Session.readEvents`, `snapshotEvents`, `eventAt`, native `SessionSeq`).
2. Compaction and pruning are **durable surface replacements over seq ranges**
   (`surfaceOp: { op: 'replace', startSeq, endSeq }` citing `sourceEventSeqs`) that
   shadow rather than erase original events — so L0 ground truth and deterministic
   replay are built into the host's storage model.
3. There is a dedicated abstract `ctx.compaction` backend service that a plugin
   subclasses to become *the* condensation policy, with partial-range
   `compactRegion`, plus a `tokenMeter` and a `compaction/prune` shadow-price
   protocol.
4. Fork lineage is native and seq-addressed (`SessionForkOptions { at: SessionSeq }`,
   `inheritedEventCount`).
5. DSH ships a first-class Programmatic Tool Calling (PTC) runtime
   (`ctx.ptcRuntime`, `dsh-tool-registry-ptc`, persistent Node `scoped-repl`) —
   close to the substrate Scroll and RLM papers build themselves.

On OpenCode, `opencode-vcc-compaction` spends a large fraction of its code and
operational complexity **compensating for missing plugin-side host seams**: a
bounded snapshot mirror, payload-aging windows, synthetic `vccSeq` numbering,
fork lineage allowlists/quarantine, 1 MB write tripwires, and hook-based command
fallbacks. Upstream `dsh-compaction-vcc` never needed most of that layer because it
reads the whole DSH log directly.

However, four qualifications flip or complicate the assumption:

- **Ephemeral per-request prompt counterfactuals are cleaner on OpenCode.**
  OpenCode's `context` hook receives the full outgoing request's mutable
  `messages` array and can rewrite it per model call without mutating durable
  session history. DSH's `agent/pre-step` only rewrites **claimed incoming user
  messages** (`messages: claimed`, `UserMessage[]`), not prior history, and
  `agent/request` cannot change request messages. DSH's sanctioned mid-context
  reductions are durable surface replacements. For testing ten prompt-shaping
  variants without touching the session log, OpenCode's `context` hook is easier.
- **Exact deterministic replay windows are an OpenCode strength.**
  OpenCode's `compaction` hook supports `result.native.messages`, a provider
  replacement window that replays verbatim instead of an LLM summary
  (`node_modules/@opencode/plugin/dist/effect/session.d.ts:45-55`). DSH's backend
  contract replaces the surface span with a summary checkpoint message.
- **This repo already owns a mature OpenCode A/B pilot harness.**
  `scripts/probe-*.mjs` worktree A/B machinery, pre-registered arms, dry-run guards,
  and the Brain-free `examples/` scratch project are built and battle-tested on
  OpenCode. Switching hosts for a *specific A/B pilot continuation* costs porting
  effort that swamps the host-seam benefit.
- **DSH's replay/durability discipline and pre-1.0 churn add friction.**
  Persistent PTC kernel memory is explicitly *not* restored from the session log
  (`@deepseek-ai/dsh-ptc-runtime/README.md:12`), DSH plugin practice discourages
  appending custom session event types (`practices.md:21`), and the live profile already mounts other
  context plugins (`dsh-compaction-vcc` `recall`/`search`, VCC Brain tools). DSH
  research must run in an isolated `DSH_PROFILE` with a minimal mount list.

**Practical recommendation:** use DSH (an isolated profile) to prototype new
*mechanisms* that exploit native log/surface/fork/PTC primitives, and keep
*ephemeral prompt-shaping counterfactuals* and *continuations of the existing VCC
live A/B program* on OpenCode. Keep policy code pure (like `engine/`) so winners
port across both adapters.

---

## 2. First define what "lossless" means

Most confusion in this field comes from conflating three levels. A system can be
rigorously L0-lossless while producing wrong answers, and a token sequence can be
byte-reversible while the model reads it differently.

| Level | What is preserved | What is *not* guaranteed |
|---|---|---|
| **L0 — Byte/archive lossless** | Original transcript/tool outputs exist and reconstruct byte-for-byte (`decode(encode(x)) == x`). | That the model sees them or knows they exist. |
| **L1 — Read-path lossless** | Every stored byte is reachable verbatim through tools within explicit bounds (paging, offsets, match windows, no silent caps). | That the agent's query finds the right span. |
| **L2 — Reversible working-view lossless** | Any item in the prompt can toggle `raw` / `abstract` / `drop` backed by L0 storage. | Answer equivalence to full verbatim context. |

Two constraints explain why the levels above do not collapse into one guarantee:

1. **Information theory limits universal in-place compression.** Arbitrary
   incompressible strings cannot all map to substantially fewer tokens. Highly
   redundant logs *can* be compressed losslessly at the string level — but that
   changes the input string, not how a model reasons over it.
2. **Reversibility of a text transform ≠ equivalence of model computation.**
   Replacing 20 tokens with dictionary token `§17` plus a key in the system prompt
   is trivially reversible for an external decoder. It is *not* guaranteed to
   induce the same answers in a frozen model (Direction D in §6 shows
   empirical gaps even in papers titled "lossless").

**Terminology traps to reject on sight:**

- LLMLingua family, gist/soft-prompt/ICAE compressors, learned latent tokens:
  lossy by design.
- KV eviction, sparse/approximate attention, low-bit KV quantization: lossy.
- Fixed-size recurrent/SSM states compressing unbounded history: not lossless in
  general.
- Summaries (Penro Loop's directories, Claude Code compaction, RLM summaries):
  lossy *representations*; they become L0-recoverable only when verbatim originals
  are retained behind them.
- Graph/ontology "lossless knowledge compression" such as OwlPath
  ([arXiv:2607.27249](https://arxiv.org/abs/2607.27249)): lossless *structural
  relations for its query language*, not byte-reversible source encoding.
- Neural entropy coding of stored text (arithmetic/diffusion coding): genuinely
  L0 on disk/wire, but decodes back to the exact original tokens before inference
  and therefore does **not** reduce active context pressure.

---

## 3. Direction A — Lossless external log + search/grep

**Thesis:** never summarize or embed the canonical history at all. Keep an
append-only plain-text/event log and give the model exact search plus windowed
read tools. Evict aggressively from the working view because ground truth survives.

- **GrepMem — "Forget Freely, Grep Later" (Nov 2026,
  [arXiv:2611.25123](https://arxiv.org/abs/2611.25123)).** Append-only plain-text
  log + regex search tool; no embeddings, index, memory-extraction pass, or
  auxiliary model. Trained with RL on Qwen3.5-9B across context-management
  strategies, it reports **95–97% on ContextBench vs ≤21% for lossy baselines**
  and +8.8 points over SUPO summarization on BCP-Multi, staying on the
  accuracy/token-cost Pareto frontier across five tasks.
- Why it works: future queries are unknowable at write time; index-free verbatim
  logs defer interpretation to read time and cannot suffer from stale vector
  indexes.

**Caveats:**

- GrepMem's headline numbers come with **RL training on the context-management
  policy** on a 9B model; untrained zero-shot plugin behavior on frontier API
  models is a separate empirical question.
- Lexical search struggles with paraphrase-level recall and "what did we decide
  about X?" without exact anchor strings.
- Read-path blind spots turn L0 into fake L1: regex ReDoS on whole logs, and
  head-only truncation hiding needles deep in a single 360 KB JSON line. This
  repo verified and fixed that exact failure mode in
  `docs/research/live-compact-135-audit.md` (match-centered windows plus
  `vcc_recall` `query`/`offset`).

**Relevance to VCC:** VCC's `searchSnapshot` + `vcc_recall` + durable seq pointers
are already in this family. However, the OpenCode port is **horizon-bounded
lossless, not perpetual L0**: `snapshotFullPayloadMessages` (60) ages tool bodies
into fail-closed markers and `snapshotMaxMessages` (500) bounds retained rows
(`.vcc-brain/specs/recall-horizon.md` and
`docs/research/tool-payload-horizon-verdict.md`). Strict L0 requires an unexpiring
source — which DSH already supplies natively as its durable session log.

---

## 4. Direction B — Context as an environment (programmatic inspection and recursion)

Keep history in a runtime/environment and let the model write code to query,
slice, aggregate, and recurse over it. **Only explicitly printed projections
enter the model's context.**

- **Scroll — "Context as an Environment" (Aug 2026,
  [arXiv:2608.21690](https://arxiv.org/abs/2608.21690)).** Append-only Event Log +
  persistent Python kernel holding typed variables across model calls. Stale
  spans are evicted from the working view but an **eviction index of compact
  landmarks tied to exact Event Log addresses** remains. With Qwen3.8-Max:
  94.8% LongMemEval_S, 73.1% BEAM_10M (+5.1 over best published memory system),
  86.7% LOCA_256K (+37.4 over best published long-horizon agent).
- **Recursive Language Models (Dec 2025, rev. May 2026,
  [arXiv:2512.24601](https://arxiv.org/abs/2512.24601)).** Prompt treated as an
  external environment variable; model inspects slices in code and launches
  recursive sub-LLM calls over chunks. Reports processing inputs up to two orders
  of magnitude beyond the context window with large gains over compaction
  scaffolds at comparable cost.

**Why it is a leading direction:** deterministic code over verbatim bytes gives
exact counting, joins, schema filtering, and exhaustive matching that neural
summarizers cannot guarantee.

**Limits:**

- **L0 storage does not make projections lossless.** Printing the wrong 200 lines
  or recursing over a non-exhaustive partition still yields wrong answers.
  Coverage must come from deterministic partitioning/manifests, not hope.
- **Derived-state drift and replay:** variables held in a persistent kernel are a
  second source of truth unless pinned to source event ranges/hashes — and after
  a process restart or fork, they must be reconstructible from the durable log.
- Sandbox lifecycle, isolation, per-round-trip latency, and model coding ability
  become part of the reliability budget.

---

## 5. Direction C — Reversible elastic working views and economics-driven paging

The canonical store is L0-lossless; the active prompt is dynamically orchestrated
per step or per turn.

- **ACE — Adaptive Context Elasticizer (Jun 2026,
  [arXiv:2606.31564](https://arxiv.org/abs/2606.31564)).** Stores raw messages and
  compressed abstractions per historical step, then reassigns each step
  **raw / abstract / drop at every decision step** based on task state. Drop is
  reversible because the maintenance layer retains everything.
- **Penro Loop (Dec 2026,
  [arXiv:2612.27532](https://arxiv.org/abs/2612.27532)).** Training-free
  task-model self-management over a multi-level summary directory: decides when
  to organize context, what to retain, and when to recall original text. Reports
  at 1M tokens across four long sessions ~90% aggregate cost reduction with higher
  task scores, but candidly reports lower scores than native policy at default
  thresholds on one lightweight model/window regime (raising the threshold
  improved both).
- **Anthropic's context engineering guidance**
  ([article](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)):
  lightweight identifiers + just-in-time loading (progressive disclosure),
  reversible tool-result clearing, and file-based memory alongside compaction
  (whose LLM-written summary is itself lossy).

Transferable control principles (several tested locally in
`docs/research/penro-loop-concept-borrows.md` and
`docs/research/stock-cap-cache-pilot.md`):

1. **Retain from observed reuse/misses, not position alone.** Reference-aware
   retention tracks observed read-backs and expands horizon on archive misses
   rather than discarding by fixed slot count.
2. **Price prefix-cache invalidation, not just tokens removed.** Mid-history
   rewrites break prefix caching and trigger expensive suffix re-prefill. Local
   offline measurement found cross-cut checkpoint longest-common-prefix around
   2%, and the stock-cap live pilot had to derive exact turn boundaries to audit
   `cache.read` share and uncached input — cache share is a first-order metric.
3. **Protect active work and pair boundaries.** Never split tool-call/tool-result
   pairs or prune the active debugging loop; elide completed episodes behind
   exact handles first.

---

## 6. Direction D — Reversible token/dictionary compression *inside* the prompt

This branch keeps content resident while making its text smaller and
byte-reversible. Its central lesson: **byte-reversible encoding does not imply
lossless model interpretation.**

- **LZ-style meta-tokens (Harvill et al.,
  [arXiv:2506.00307](https://arxiv.org/abs/2506.00307)).** Replaces repeated token
  subsequences with meta-tokens, cutting input length by **27% / 18%** on two
  tasks, trivially invertible — and reports **a small residual performance gap**
  vs uncompressed input.
- **Dictionary encoding + in-context learning (Campos et al.,
  [arXiv:2604.13066](https://arxiv.org/abs/2604.13066)).** Puts compact meta-tokens
  in place of frequent subsequences and the encoding dictionary in the system
  prompt. Up to **80% compression** on repetitive data; on decompression-as-proxy
  tests with Claude 3.7 Sonnet (LogHub 2.0), template compression exceeded **0.99
  exact match** while algorithmic compression averaged **>0.91 Levenshtein
  similarity** at 60–80% ratios.
  - Read that honestly: 0.91 similarity is *not* lossless model interpretation.
    Useful for bulky log analytics; unsafe for mentally expanding exact IDs,
    hashes, or line numbers inside the model.
- **Verified structural compression (the strongest deterministic variant):**
  Live Compact 1.3.5's discipline (audited in
  `docs/research/live-compact-135-audit.md`): slice JSON by raw source spans
  (never float round-trip), compress numeric index runs (`{{i}}`) only after
  verifying exact reconstruction via `replaceAll`, and otherwise fall back to
  verbatim.

> **Engineering rule:** make decompression a **deterministic harness function**
> (`expand(handle)` or exact window retrieval), not a mental decoding task for
> the model. The first is L1-lossless; the second is probabilistic.

---

## 7. The architecture converging across directions

The strongest practical pattern in 2026 is a **three-tier hierarchy**, not one
compressor:

1. **Immutable L0 log:** append-only events with native seqs, exact source spans,
   content identity, and fork/lineage ancestry. Never rewrite the only copy.
2. **Handle-and-landmark working view:** verbatim recent/active work plus compact
   handles (seq ranges, types, byte/token sizes, previews) pointing into the log.
   Prefer deterministic elision and verified templates; treat LLM summaries as
   disposable navigation indexes, never as ground truth.
3. **Programmatic + lexical recall with explicit coverage:** both grep/search
   and structured queries (JSONPath/SQL/typed filters) returning verbatim,
   source-located, budget-paginated windows with honest `truncated` / `nextOffset`
   receipts. For global questions ("all occurrences", counts), partition the log
   deterministically and verify coverage instead of trusting top-k.

Evaluate three separate quantities — never substitute one for another:

- **Byte-exact recoverability** of archived items (L0) and **read-path reachability**
  (L1: fraction of stored needles reachable without silent truncation).
- **Evidence recall coverage** (did the working set actually supplied to the model
  contain the needed evidence?).
- **End-task success and true cache-adjusted cost** (uncached input tokens,
  `cache.read` share, post-cut re-prefill, and extra retrieval round trips — plus
  fabrication rate on negative/expired controls).

---

## 8. DSH vs OpenCode: verified seam-by-seam comparison

All rows below reflect installed type surfaces or inspected contracts, not
assumed roadmap items.

| Research need | DSH `0.4.0-rc.1` | OpenCode `@opencode/plugin` `2.6.6` | Winner |
|---|---|---|---|
| **Read full un-compacted history from a plugin** | Native on `Session` / `sessionData`: `readEvents`, `snapshotEvents`, `eventAt`, `ownEvents`, native `seq`. Upstream `dsh-compaction-vcc` scans the whole log (`docs/research/session-history-access-plan.md:36-48`; `engine/session-compat.mjs:10-12`). | Typed `SessionDomain` (`session.d.ts:235`) picks `"context"` (post-compaction active view) and omits message listing. Full history exists on HTTP `GET /api/session/{id}/message` (`session-history-access-plan.md:22-32`), forcing VCC's mirror snapshot store. | **DSH, decisively** |
| **No-expiry L0 backing store** | Built-in durable session log; shadowed events are never deleted (`@deepseek-ai/dsh-compaction/README.md:12`). | Server DB retains messages outside typed plugin domain; VCC's own snapshot mirror ages tool bodies at 60 slots and caps at 500 rows to bound writes. | **DSH** |
| **Compaction backend swap** | Subclass the abstract `ctx.compaction` service (`compactIfNeeded`, `compactNow`, `compactRegion`) and mount it as a plugin — explicitly designed for fixed-template/remote backends (`dsh-compaction/README.md:32,49-51`). | `ctx.session.hook("compaction", ...)` sets `event.result` to short-circuit model compaction (`session.d.ts:45-55`, `index.ts:935`). | **DSH** for replacing whole policy incl. ranges; **OpenCode** for hook simplicity |
| **Exact deterministic replay window** | Summary rides one `user/message` surface replacement inside `compaction/start`–`compaction/end` bracket (`dsh-compaction/README.md:73-74`). | `SessionCompactionResult.native.messages` replays a provider window instead of `summary` (`session.d.ts:45-55`; `index.ts:48-62`). | **OpenCode** |
| **Mid-session working-view pruning** | Durable surface replacement: append replacement `tool/result` / `user/message` with `surfaceOp:{op:'replace',startSeq,endSeq}` and `sourceEventSeqs` (`dsh-session/README.md:78-80`), paired with `compaction/prune` priced via `tokenMeter` (`dsh-compaction-tool-result-pruner/README.md:77-82`). Originals stay replayable. | Ephemeral per-call edit via `context` hook on mutable `SessionContext.messages` (`session.d.ts:27-44,220`); no durable log entry required. | **DSH for auditable replay; OpenCode for non-mutating experiments** |
| **Can a hook rewrite full outgoing history ephemerally?** | **Not via `agent/pre-step`**: its `messages` are only `claimed` new user inputs (`dsh-agent-loop/src/agent.ts:304`, `UserMessage[]`). `agent/request` cannot change request messages (`dsh-doc/references/practices.md:18`). Durable surface replacement is the sanctioned lever. | **Yes** via `context` hook (`messages: Array<SessionRequestMessage>` mutable); already used by VCC Brain `context` TRIM (`docs/research/pressure-policy-design.md`). | **OpenCode** |
| **Elastic ACE raw/abstract/drop per step** | Expressible as durable surface replacements/re-expansions or custom `compaction` backend. Downside: each flip appends a log event and advances `replaceGeneration`; repeated flipping churns prefix cache and log size. | Expressible as ephemeral per-call `context` hook mapping over `event.messages` — zero durable mutations, flip policies freely. | **OpenCode for cheap policy sweeps; DSH for auditable policy** |
| **Tool-result transformation at source** | `tools/post-execute` waterfall can accept/replace/block normalized dispatch results; `toolResultPruner` service provides tested head/mid/tail transforms; `tools/ptc-dispatch-log` can replace durable log copy of PTC sub-dispatches (live `Event`/`Service` inspect). | Hook-based context manipulation + host pruner via Brain integration; tool registration via `ctx.tool`. | **DSH** (explicit post-execute + log-copy seams) |
| **Fork / branch lineage** | `SessionForkOptions { at: SessionSeq }`, `SessionData.fork`, `inheritedEventCount`, `SessionHeader.parentSession` in inspected types — seq-exact fork lineage built in. | `fork` hook + messageID boundaries required custom `planForkSeed`, `lineage.seededSeqs` allowlist, quarantine, and boundary proofs (`docs/research/fork-namespace-design.md`). | **DSH** |
| **Programmatic environment (Scroll / PTC)** | Native `ctx.ptcRuntime` + `dsh-tool-registry-ptc` + `dsh-ptc-runtime-node` with persistent `scoped-repl`, `stateOwner` / `retainsState`, `discardCompletion`, `registerEnvironmentInitializer` (`dsh-ptc-runtime/README.md:32-56`). | Host has codemode (`SessionIdleBackground` `kind: "codemode"`, `session.d.ts:158`), less documented as a plugin-facing persistent-kernel seam. | **DSH** |
| **RLM-style stateless recursive subcalls** | `ctx.llm.stream(GenerateOptions)` directly callable (cited in `dsh-compaction/README.md:82`); plugin supplies explicit slices. | `ctx.experimental.generate.text` explicitly stateless — "no session, history or tools" (`plugin.d.ts:39-42`). | **Tie** (both easy; keep subcall slices pure) |
| **Derived indexes / caching over session** | `ctx.sessionProjections.register({ key, stateSchema, init, apply, view, stateVersion })`: incremental fold over committed events, persisted checkpoints, zero-I/O `getProjectionsFromCache` (live `Service` inspect). Replaces hand-rolled mirror locks/caps. | `ctx.storage` key-value persistence + custom in-memory maps, locks (`withSnapshotLock`), and write guards (`index.ts:915-919`). | **DSH** |
| **Token & cache-cost telemetry** | `ctx.tokenMeter` (`contextPressure`, `measure`), `compaction/prune` shadow pricing, and `assistant/message.usage` carrying `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` (live inspected `SessionEventMap` / `TokenUsage`). | `TokenUsage.Info` on compaction results and session messages; `ctx.model.list()` for context window (`index.ts:128-135`). Turn-window attribution had to be fixed manually in `probe-stock-cap-cache.mjs`. | **DSH (slight)** — first-class pressure/prune pricing |
| **Durable custom event metadata** | `SessionEventMap` is merge-extensible in principle (`@deepseek-ai/dsh-session/README.md:78`), but `practices.md:21` tells plugin authors **not** to append new session event types: unknown non-`ignorable` types block Session reopen, live `Session.append()` cannot set `ignorable`, and `appendPluginRecord()` is reserved for DSH experimental packages. Recommended path: derive state from existing events (e.g. `sessionProjections` state) or keep plugin data in a storage service. (DSH's in-tree `SessionEventMap` changes follow the type-acknowledgement procedure in `docs/cookbook/reviewing-persistence-type-changes.md`; `practices.md:21` is the applicable rule for external plugins.) | `ctx.storage` JSON keys freely written by plugin without session-schema review. | **OpenCode** (less ceremony for plugin-owned metadata) |
| **Isolated live A/B harness readiness (this project)** | Separate `DSH_PROFILE` + `cordis.patch.yml` profiles exist, but must explicitly unmount/avoid competing context plugins (this session's live DSH profile already exposes `recall`/`search` from `dsh-compaction-vcc` plus `vcc-brain-*` tools). Pilot scripts would need porting to DSH session APIs. | Ready now: `examples/` Brain-free project, pre-registered worktree probes (`scripts/probe-*.mjs`), `--yes-live` + `--model` guards, established export-audit scripts. | **OpenCode (for this repo's existing program)** |

### Two DSH-specific traps worth internalizing

1. **Persistent PTC memory is not durable session state.**
   `dsh-ptc-runtime/README.md:12` states `retainsState` memory is retained per
   `stateOwner` until release and **"never restores that memory from a Session"**,
   with `ptc-runtime/state-lost` emitted when an environment dies permanently
   (`README.md:54`). A Scroll-style persistent kernel on DSH must therefore treat
   kernel variables as a *rebuildable cache* derived from the session log (or
   explicitly checkpoint/rehydrate its state from logged inputs). Otherwise
   fork, resume, and replay violate DSH principle #1: *anything the model sees
   must be reconstructable from committed session events*
   (`dsh-doc/references/practices.md:7`).
2. **Durable surface edits trade prefix cache for auditability — and vice versa.**
   DSH's surface replacement is wonderful for reproducibility: every trim records
   `sourceEventSeqs`, and `compaction/prune` records exact shadow token prices so
   offline replay can reconstruct *both* what the model saw and what the policy
   thought it saved. The trade-off is that each replacement appends a surface
   event and invalidates the replaced suffix of the cached prefix. OpenCode's
   ephemeral `context` edits avoid log churn per experiment, but if the plugin
   doesn't log its own edit ledger, the session transcript no longer reflects
   what the model actually saw on a given call — a confound for offline analysis.

### Why token-level meta-token schemes are host-agnostic

Token-level meta-token schemes (Harvill, Campos in Direction D) run on *either*
harness because they only transform outgoing text, but they are bounded by
model-side interpretation gaps regardless of host. The host choice in §8 matters
for L0–L2 policy mechanisms (storage, retrieval, surface replacement, and
programmatic access), not for text substitution itself.

---

## 9. Direction-by-direction recommendation: where to run what

| Research program | Recommended host | Why | First concrete experiment |
|---|---|---|---|
| Full-history L0/L1 grep/search/recall, no-expiry archive, cross-fork recall | **DSH** | Whole native log + native seqs + seq-exact `fork(at)` already exist; eliminates VCC snapshot/horizon/quarantine scaffolding. | Port this repo's `live-compact-135-audit` long-line needle vectors and `prove:recall` checks onto native DSH `sessionEvents` (upstream `dsh-compaction-vcc` already runs here) with `maxRecallTokens` budgets and exhaustive-scan receipts. |
| Shadow-priced elastic retention (Penro `tau` + ACE) as durable policy | **DSH** | Native surface `replace` citing `sourceEventSeqs` + `compaction/prune` + `tokenMeter.measure` gives exact replay and shadow prices for free. | Standalone DSH plugin backend or pruner policy on an isolated profile, offline-replayed first over recorded sessions; track uncached input, `cacheReadTokens` share, and evidence recall coverage. |
| Ephemeral raw/abstract/drop policy sweeps (hundreds of counterfactual variants per trajectory) | **OpenCode** | `context` hook edits outgoing `messages` without appending surface ops; easy to A/B many policies over the same stored trajectory. | Pure reducer over recorded request messages in `context` hook, logging an explicit shadow ledger (`variantId`, replaced message IDs, token delta) so offline replay stays unconfounded. |
| Context-as-environment (Scroll-style kernel + landmark eviction index) | **DSH (PTC preset/profile)** | `ctx.ptcRuntime` persistent `scoped-repl` + tool bindings give native execution; log events supply exact addresses. | Bind read-only query functions over the DSH session log into a PTC environment with `stateOwner`; rebuild kernel state from logged event addresses on `ptc-runtime/state-lost` and on resume; measure printed-projection coverage vs task score. |
| RLM-style recursive decomposition over long tool outputs | **Tie (OpenCode slightly simpler to script here)** | Both expose stateless LLM calls; OpenCode `experimental.generate.text` is explicitly session-free. | Pure partitioner + recursive `generate`/`llm.stream` subcalls with a deterministic manifest proving every input byte fell into exactly one leaf. |
| Continuation of VCC `elidePriorCheckpoints` / `keepTokens` / horizon live A/B pilots | **OpenCode** | Existing pre-registered worktree harness, export-audit fixes, and deterministic `native.messages` control arm. | Reuse `scripts/probe-*.mjs` patterns and the exact `assistantStepsForUser` boundary fix from the stock-cap pilot. |

**Status note (2027-01-01):** Direction C on the OpenCode side (*Ephemeral
raw/abstract/drop policy sweeps* and shadow-priced elastic retention policy in
the `context` hook) is **delegated to VCC Brain** via
`docs/research/direction-c-vcc-brain-handoff.md` — owned and tracked by VCC
Brain, not open work for `opencode-vcc-compaction`.

**Status note (2027-01-01, RLM row for OpenCode / this repo):** LLM-subcall RLM
(*RLM-style recursive decomposition over long tool outputs* via `experimental.generate.text`)
is **closed for `opencode-vcc-compaction` and ruled out for VCC's deterministic,
LLM-free core** (owner decision 2027-01-01; recorded as mis-scoped for this
product, **unproven — not falsified live**). Branch `feat/rlm-leaf-map` was deleted;
full tip pinned at local non-`v` tag `archive/rlm-subcalls` (`f2e8a29`). Full
rationale, archive locators, and reusable probe lessons:
`docs/research/rlm-subcall-direction-closure.md`. The survey row above is
retained unedited as the historical recommendation; RLM on DSH (`ptcRuntime` +
native full log) remains a DSH-side research avenue only, not an OpenCode queue
item here. Direction A (full-history access) remains gated on upstream host API
watch (`session-history-access-plan.md`, no code). The OpenCode deterministic
read-path work that did pass live — `afterSeq` (`1.7.0`), `contextChars` and `allOf`
(`1.9.0`, `allOf` live `LIVE_SUPPORT`) — is shipped and closed.

### How to keep the research portable across both hosts

Both codebases already share the pure deterministic core: `engine/` is a verbatim
DSH upstream port whose `session-compat.mjs` deliberately duck-types
`snapshotEvents`/`eventAt` with no DSH imports (`engine/session-compat.mjs:10-12`),
and the OpenCode `adapter.mjs` maps host messages into that engine. Preserve that
boundary for any new mechanism:

- Put retention scoring, structural templates, landmark/handle formatting, and
  query/projection functions in **pure, LLM-free modules** with offline vectors.
- Keep per-host adapters thin: DSH adapter folds `SessionEvent`s and emits
  surface-replacement events / a `compaction` backend; OpenCode adapter maps
  `context` / `compaction` hook events and (if needed) a bounded snapshot cache.
- Pre-register the same three metric families on both hosts (byte-exact L0/L1
  recovery, working-set evidence coverage, and cache-adjusted token/dollar cost
  with fabrication controls) so a win on DSH is falsifiable on OpenCode and vice
  versa — without ever running live threshold-filling or paid A/B sessions
  without explicit user approval.

---

## 10. Bottom line for `opencode-vcc-compaction`

Your OpenCode plugin's hardest subsystems — the snapshot mirror, payload-aging
horizon, `vccSeq` numbering, fork-seed allowlists, and storage tripwires — are
**host-seam compensation costs**, not intrinsic complexity of VCC compaction.
That is the strongest evidence for your intuition: **for research whose premise
is "the canonical lossless history is already addressable, and context control is
a reversible policy over it," DSH gives you the substrate natively.**

The caveat is that DSH's substrate is opinionated in return: it wants context
mutations recorded as replayable, seq-referenced surface replacements and
frowns on unlogged in-memory state. If your research question requires *ephemeral,
uncommitted* prompt mutations per model call, OpenCode's `context` hook is the
lighter instrument. If your research question is *reversible, auditable,
log-grounded* context control — which describes most of the SOTA directions in
this document — **DSH is the easier and cleaner laboratory, provided you run it in
an isolated profile and respect its durability rules.**

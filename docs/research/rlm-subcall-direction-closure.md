# Closure note: LLM-subcall RLM for `opencode-vcc-compaction` (2027-01-01)

**Status:** **Closed for this repository by owner decision 2027-01-01.** LLM-subcall
RLM has **no code on `main`**, does not merge into VCC's compaction, checkpoints, or
retrieval tools, and is **not an open avenue for this plugin**. Tag `v1.9.0` is
untouched.

## Epistemic status — unproven, NOT falsified live

This closure is a **product-fit and scope decision**, not a negative empirical
verdict that RLM failed on its merits:

- Our RLM research never produced a clean controlled live measurement. No batch
  ever reached scored control-vs-treatment quiz pairs for RLM: attempts ended in
  `RUN_ERROR` from local harness/plugin bugs before quiz spend or at a harness
  worktree path error after one uninformative treatment trial.
- Propose-verify (candidate handles → full-body binary verify → code union) had
  **zero completed live `rlm_synthesize` invocations**. The only two real subcall
  runs executed an older map + LLM-reduce prototype on n=1 seeds (5/8 and 1/8 target
  IDs — too noisy to judge). Two mechanism smokes on later builds proved only that
  31 plugin-driven `ctx.experimental.generate.text` calls per question execute
  cleanly with 0 grounding-filter false rejections.
- Where RLM subcalls remain a plausible research direction is a substrate with a
  native full log and a first-class programmatic runtime — **DSH**
  (`session.events` + `ctx.ptcRuntime`, per `lossless-context-directions-harness-fit.md`
  §9), not grafted onto a bounded-snapshot deterministic compaction plugin.

## Why proposing RLM subcalls for VCC was mis-scoped from the start

1. **Wrong invariant for this product.** VCC's core contract is deterministic,
   LLM-free compaction and retrieval (`engine/` byte-reproducible goldens, zero
   marginal subcall tokens). Subcall RLM by definition inserts non-deterministic
   LLM output (or LLM-dependent retrieval steps) into a system built to remove
   model rolls from context management. Even behind default-off flags or fail-open
   wrappers, it contradicts the product's reason to exist.
2. **Bounded host visibility on OpenCode.** Plugin `ctx.session` exposes only the
   post-compaction active `context` (`docs/research/session-history-access-plan.md`
   standing adoption gate: no speculative host-history plumbing until a documented
   plugin API lands). VCC's own snapshot caps at `snapshotMaxMessages` (500) rows and
   ages tool bodies past `snapshotFullPayloadMessages` (default 60). RLM over a
   side-plugin's hook messages or VCC's unaged window therefore inherits tight
   horizon bounds — while full-history RLM is gated on host API access.
3. **Inferior economics vs what already passed.** Deterministic read-path tools
   `allOf` and `contextChars` (`v1.9.0`) compose inside OpenCode's default-on Code
   Mode so the model's JS handles filtering/slicing with **zero** subcall LLM calls;
   `allOf` passed its pre-registered live A/B (`LIVE_SUPPORT`, −51.01% retrieval
   context bytes, `allof-search-live-pilot-verdict.md`). By contrast, measured RLM
   subcalls cost ~0.49–0.52M prompt chars (~120–130k approximate input tokens) per
   question on 30 leaves and add extraction/recall variance.

## Archive locator (complete branch tip preserved)

The deleted branch `feat/rlm-leaf-map` is pinned by annotated local tag
**`archive/rlm-subcalls`** at commit
**`f2e8a296dce3601cbe79bd1907a59c7c0e12a0f1`** (non-`v` tag — never triggers CI,
never pushed automatically). Read files with
`git show archive/rlm-subcalls:<path>`:

- Core + selftests: `scripts/rlm-leafmap-core.mjs`, `scripts/selftest-rlm-leafmap.mjs`,
  `scripts/rlm-pilot-corpus.mjs`, `scripts/prove-rlm-corpus-headroom.mjs`.
  The offline keyword-search headroom proof (0 of 1,311 exact-match keyword formulas
  on 24/24 seeds via production `searchSnapshot` — bounds single-query keyword
  search, NOT models reading inline context) passed with summary SHA-256
  `915997f06cfcd4865da169461ebc17ec79f555b94ec33ef4bb2ce4ce2827777e`.
- Side-plugin and harness: `scripts/rlm-harness-pkg/`, `scripts/probe-rlm-leafmap-live.mjs`,
  `scripts/smoke-rlm-leafmap-live.mjs`.
- Protocol and post-mortems: `docs/research/rlm-leafmap-offline-design.md`,
  `docs/research/rlm-leafmap-live-pilot-plan.md`, and
  `docs/research/rlm-leafmap-live-pilot-verdict.md` (append-only dated addenda,
  including the inline-context post-mortem).
- RLM live evidence JSONLs (inside the tag only; the `allOf` JSONL is already on
  `main`):
  - `docs/research/live-evidence/2027-01-01T12-10-41-675Z-0fbb.jsonl` (pre-run ReferenceError abort)
  - `docs/research/live-evidence/2027-01-01T12-14-33-995Z-74e9.jsonl` (`Effect.suspend` hook defect hang)
  - `docs/research/live-evidence/2027-01-01T12-47-08-896Z-4b93-smoke.jsonl` (smoke `genPath` path bug)
  - `docs/research/live-evidence/2027-01-01T12-49-15-762Z-c0f2-smoke.jsonl` (cursor object pagination HTTP 400)
  - `docs/research/live-evidence/2027-01-01T12-53-45-465Z-7e8f-smoke.jsonl` (pre-launch pin abort)
  - `docs/research/live-evidence/2027-01-01T12-54-05-900Z-b609-smoke.jsonl` (mechanism smoke 1 PASS, 5/8 non-gate)
  - `docs/research/live-evidence/2027-01-01T13-01-09-596Z-7497-smoke.jsonl` (mechanism smoke 2 PASS, 1/8 non-gate)
  - `docs/research/live-evidence/2027-01-01T13-20-24-797Z-b3f7.jsonl` and `...-tokens-audit.json` (§10 batch terminal `RUN_ERROR` + inline-context token audit)

## Reusable OpenCode V2 probe lessons (substrate facts, independent of RLM)

These general host facts were verified during the RLM attempts and remain valid
for future non-RLM probe harnesses on OpenCode V2 (host v2.7.0):

- **Plugin loading:** `plugins[].package` in config must be a **directory** (an
  absolute `.mjs` file is echoed by `/api/config` but skipped with warning
  `configured plugin path must be a directory`). A local plugin directory needs
  `package.json` mapping `main`/`exports` (`"."`, `"./server"`) to its entry file
  and resolves `effect`/`@opencode/plugin` via a `node_modules` symlink. Plugin
  `effect` bodies run at server boot; `ctx.tool.transform` callbacks run repeatedly.
- **`ctx.storage` isolation:** namespaces are per plugin ID — an external side-plugin
  cannot read VCC's `vcc-snapshot/<sessionID>` entries via `ctx.storage`. Inside
  VCC's own plugin closure `readStored` works; outside, read-only inspection of the
  isolated server SQLite `kv` table (`key LIKE '%:vcc-snapshot/<sid>'`) works for
  harness oracles.
- **Effect v4 callback rules in `.mjs` plugins:** `Effect.suspend(() => ...)` must
  return an `Effect`. Returning `undefined` or a plain object raises defect
  `Not a valid effect` (hangs main turns silently if thrown inside the `context`
  hook before a model step). Use `Effect.sync` for plain values/void. Synchronous
  `throw` inside `Effect.sync`/`Effect.suspend` is a Die defect **not** caught by
  `Effect.catch` — wrap `execute` and subcall boundaries with `Effect.catchCause`
  and serialize per-session budget checks with a `Semaphore`. Run mock-`ctx`
  `Effect.runPromise` tests on the real `plugin.effect` before any live run.
- **Host tool-part shape (v2.7.0):** bash commands produce tool parts named
  `shell` (not `bash`); `tool-result.result` is `{ type: "content", value: [{ type: "text", text: ... }] }`.
  Unwrap via production `projectResultValue` from `adapter.mjs` — never ad-hoc
  string checks on `result.value`.
- **Subcall seam:** `ctx.experimental.generate.text({ prompt, model })` resolves
  with `{ text }` directly, is stateless (`tools: []`), stores no session row, and
  fires no hooks. Always pin `model` explicitly (`model` is optional in schema).
- **Isolated XDG DBs and auth:** per-server isolated `XDG_DATA_HOME` avoids shared
  global `opencode.db` contention, but fresh DBs import stale on-disk `auth.json`
  API keys rather than the active keys in the global DB's `credential` table. Seed
  `credential` rows from global DB into isolated DB after bootstrap schema init.
- **Inline-context ceiling trap:** with `compaction.auto: false` and a corpus
  smaller than the model's context window, raw tool bodies stay inline at quiz time.
  `deepseek-v4.1-flash` solved 8/8 synthesis targets in 1 quiz step (`input: 375,739`
  tokens) with 0 retrieval/subcall tool calls. Retrieval/synthesis pilots must
  compact (or otherwise evict raw bodies) before quiz and assert inline absence.
  Post-compaction `context` hook `event.messages` are the compacted active view
  (checkpoint + tail), not pre-compaction raw tool bodies.
- **`opencode run` session attachment:** running `opencode run` without `--session`
  in a directory attaches to that directory's **previous session** instead of a
  fresh one (observed unexpectedly resuming an old task during a `PONG` check).
  Always pass a fresh explicit `--session` and a dedicated scratch cwd, never
  shared `examples/` without `--session`.

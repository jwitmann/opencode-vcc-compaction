# Plan: VCC vs V2 compaction contenders (comparison + borrow list)

**Scope:** ground the hypothetical VCC vs DCP/magic-compact question in the
V2 reality: DCP + magic-compact peer the v1 SDK (`@opencode-ai/plugin`)
and cannot load on this host. The stageable fight is VCC vs the single
top contender, `compaction-model` (the only other V2 summary-writer).
No code changes in this doc; live runs need explicit approval +
explicit `--model` per `AGENTS.md`.

## Base

- Host `opencode v2.3.2`, `@opencode/plugin 2.3.2`, `effect 4.1.0`
  (re-resolved 2026-11-21 via `XDG_DATA_HOME=/tmp/opencode-xdg opencode
  --version` + `package-lock.json`).
- Ours `opencode-vcc-compaction@0.3.3` (Effect-direct `compaction` hook,
  deterministic region compiler, `event.result = { summary, metadata:
  { keepID } }`, snapshot + `/vcc-recall|search|status`).
- Top contender (npm registry, fetched 2026-11-21):
  `@madsoftwaredev/opencode-compaction-model@0.1.3` — V2
  (`@opencode/plugin ^2.0.12`). Dedicated summarizer model/variant on
  the `compaction` hook; validates headings, retries once, falls back
  to host compaction; stamps `metadata.compactionModel`; abstains for
  `claude-code`.
- Not contenders (no summary rivalry): `@cesarus777/opencode-cgp@0.6.0`
  and `@esuyo/esuyo-opencode-compaction@1.0.0` govern trigger policy,
  not summary content; `@madsoftwaredev/opencode-compaction-fold@0.1.2`
  is display-layer. Any co-install check rides along inside the pilot
  session, not as its own harness.
  - v1 (not stageable same-host): `@tarquinen/opencode-dcp@3.2.1`
    (local clone 3.1.15), `magic-compact@1.2.2` — both peer
    `@opencode-ai/plugin` (v1 SDK).
- Read, not stageable (different host): `Tranquillitatis-Lab/dsh-live-compact@1.1.14`
  (releases checked 2026-12-03; was 1.1.12, fetched 2026-11-21) — the DSH original behind
  `opencode-live-compact`: per-turn in-place shaving on native DSH
  per-turn hooks, backup-before-cut, own `spine-checkpoint` cards.
  1.1.15 (prerelease) withdrew its own default: same quality, +32.7%
  wall-clock — their 1.1.16 bar is now quality parity + no repeatable
  regression + one repeatable improvement before default status.
  Update (2026-12-20): current release is 1.1.22 (1.1.20 shipped
  2026-12-14, 1.1.21 2026-12-15, 1.1.22 2026-12-17); 1.1.23 is in
  candidate gating for DSH `0.3.0` compatibility. Reviewed 1.1.16–1.1.22
  (the gap since the Dec 3 check): no new feature to borrow. 1.1.16–1.1.19
  are Desktop `app.asar`/Cordis 4.2 host compat, their per-turn planner
  (balanced tool-pair spans, oldest-window drain), Chinese heuristic
  tightening, and diagnostics (#80, #77, #83, #85, #89, #91); 1.1.20–1.1.22
  are takeover/preset fixes for DSH 0.3.0 (#97, #102), model-switch
  pressure fixes (#101), Chinese scientific-prose false-reject tuning
  (#91/#99), backup/estimate fallbacks (#19, #80, #89), and three-model
   cache/cost benchmarks.
   Update (2026-12-27): reviewed 1.1.23–1.3.3 (11 releases since the Dec 20
   check; 1.1.23 shipped Dec 20 and caused #104 V4 session reopen failures
   fixed in 1.2.0 with `repair-v4`; 1.2.0 adopted Penro Loop 4-layer
   architecture L1 ingress offload / L2 local cuts / L3 model stage folding /
   L4 native pressure compaction; 1.3.0 aligned Penro Loop v1.2.0 presets;
   1.3.3 released today). Architectural gap widened (they now default on
   model-driven stage folding and cache-rent economics). Two small borrow
   items recorded as planned in
   `recall-recovery-and-fork-fallback-plan.md` (#1 anti-fabrication recovery
   receipts on expired/aged recall; #2 parked read-only parent-snapshot
   fallback after fork); rest excluded there.
   Borrow list below; see `docs/research/vcc-livecompact-pilot.md` for
   why the OpenCode port never engaged headless.

## The fight

**VCC vs compaction-model** — same hook, opposite philosophy (verbatim
text with pointers and zero inference vs dedicated-model summaries).
Decider is the needle test + hallucination audit + billed usage (our rows carry
no usage fields; theirs must bill the summarizer).

## Method (when approved)

Same probe pattern as `compaction-probe-verdict.md`: one scratch
harness per side under `examples/`-style dirs, frozen scripted
histories (task-shaped, tool calls + results + planted needles),
version-tagged runs, frozen evidence, verdict in `docs/research/`.
Metrics per side: context tax, needle recovery rate, continuation
success, billed usage (usage-field presence), determinism double-run
(VCC only entrant), hook latency. No window-filling runs without
explicit approval.

## Borrowable ideas (fit / skip)

Fit (small, ours to take without changing philosophy):

- Explicit summary metadata (à la `compactionModel`): stamp engine rev
  and config hash in `metadata` beside `keepID` — cheap diagnostics.
  Done 2026-11-22: `metadata: { keepID, vccRev, vccConfigHash }`
  (`configHash` FNV-1a over a RegExp/Infinity-normalized projection).
- Invalid-summary discipline: validate headings, retry once, never
  install invalid, log reason without transcripts (their log hygiene).
  Done 2026-11-22, translated: `isValidCompactionOutcome` (non-blank
  summary + non-empty keepID) gates install; no retry — deterministic
  output cannot self-heal — invalid abstains straight to host fallback.
- Status-without-context (à la esuyo toast): keep `/vcc-status` read
  paths RPC-quiet — already aligned, hold the line.
- Checkpoint-degradation audit (à la live-compact `spine-checkpoint`):
  they dodge host `<compacted-summary>`/`compact-checkpoint` nodes
  because the host re-summarizes them (summary-of-summary shrinkage).
  Audit whether successive compactions degrade our checkpoint the same
  way — check what `session-compat.mjs` already does with our own prior
  markers, add a selftest vector if uncovered.

Park (needs owner decision / new surface — do not expand scope here):

- Per-session on/off switch (esuyo `/compaction on|off`, DCP `/dcp manual
  [on|off]` — persisted per-session, feedback via ignored message): would
  need a new command or storage flag.
   Update (2026-11-22): approved — single command with `on|off`
   (no separate commands; bare invocation reports state). Shipped
   (`a6b9dbc`, `/vcc-compaction` + `vcc-switch/` key + status line).
- Provider-specific abstain (their `claude-code` carve-out — note:
  `claude-code` is a provider *inside* OpenCode, typically the
  subscription/plan route via the `@openchamber/opencode-claude` bridge,
  with its own session/compaction bookkeeping): check whether any V2
  provider route bypasses `event.result` the way their bridge does.
  Update (2026-11-22): deferred — no evidence of harm on the
  routes in use; revisit if a route misbehaves with our result.
- Asymmetric cut policy (live-compact pointer rule): giant successful
  tool results → pointers, failures keep exit code + full diagnostics
  (skip the cut if diagnostics don't fit the budget). Translation sketch
  for our pipeline (current: every `role: "tool"` result gets the same
  `excerptToolResult(body, toolResultExcerptTokens)` head/tail cut,
  `engine/compile.mjs:685`): (1) classify at the adapter on the
  structured `type: "error"` signal and thread a per-block failure flag
  to the compiler — never re-derive from the "[error] " text prefix;
  (2) split the budget (`toolResultExcerptTokens` for successes, new
  larger `toolErrorExcerptTokens` for failures, optional pointer-only
  threshold for huge successes), defaults byte-identical to today;
  (3) the doesn't-fit path fails OPEN for errors (keep whole + stats
  flag + warn, never abstain the whole compaction to save one stack
  trace). Rationale: successes are replaceable (snapshot holds the
  original one `recall` away), failures are not. Would change compiler
  behavior. Shipped (`733cad4`; spec in
   `docs/research/asymmetric-cut-design.md`).
- Prefix-cache-aware cut floor (live-compact newest-card floor): never
  cut left of the newest card, never rewrite cached prefix. Optimizes
  cache survival, not just tokens; needs host cache-behavior grounding.
  Nuance: their floor fits per-turn shaving (stable cached front);
  checkpoint-at-fire puts a fresh summary at the front and busts prefix
  cache by construction, so a direct port would be cargo-culting. The
  version that fits us: our compiler is deterministic, so identical
  windows yield byte-identical summaries — retries/branches/recompiles
  of unchanged history are cache-friendly for free, where model-written
  summaries never are.
   Update (2026-11-22): investigated, no change. The floor rule fits
   per-turn shaving (confine mutation to the tail, keep the cached
   front stable); checkpoint-at-fire replaces the compacted span with
   a fresh front summary by construction, so there is no front-prefix
   mutation to restrain. The transferable properties already hold:
   keep tail rebuilt verbatim from `keepID` (never rewritten),
   deterministic byte-identical summaries on unchanged windows
   (engine double-run vectors), snapshot and `/vcc-*` reads outside
   the prompt. Anything further would need host cache-behavior
   grounding (provider, caching flags, hit exposure) we do not have;
   no compiler change.
- Round-unit tail protection (live-compact v1.1.16 pressure drain,
  `Tranquillitatis-Lab/dsh-live-compact` #80): protect the newest 3
  tool rounds as atomic units, cut closed recoverable rounds first.
  Credit: their release notes prompted the round-vs-entry evaluation
  (2026-12-08). Not pursued: newest-evidence fidelity under pressure
  is already failing-closed here (pointers, markers, recall, expired
  semantics), and whole-round exemption conflicts with fixed-cap
  budget physics (tool output is where the tokens live). Turn-awareness
  is partially covered by the snap-bound keep-cut; a fuller round
  definition would want durable group identity first.
   Update (2026-12-08): investigated, no change — shallow upside
   against a failing-closed system.
- Offset/limit recall paging (pi-tuck `tuck_recall` model: `{query?, entryId?, offset?, limit?}`, char paging, no range expansion).
  Credit: pi-tuck recall-contract comparison prompted the evaluation (2026-12-10). Not pursued: seq-range DoS is already closed here
  (4000-char id cap, 6000-seq total cap, max-request cap), and paging is a lateral rewrite of a shipped, gated contract — same content
  comes back either way. Revisit only if an input bypasses the caps or the checkpoint format changes for other reasons.
   Update (2026-12-10): investigated, no change — elegance over caps, no safety gap left to close.
   Update (2026-12-20): reviewed 1.19.0–1.19.9 (Dec 12–16, all
   releases since the 12-10 comparison; 1.19.9 latest, nothing Dec 17–20):
   no new feature to borrow — Ollama server window verification/footer
   (#4), fork-renumbered numbered-recall refusal + entry-ID summaries
   (1.19.2–1.19.3; parked to check our seq pointers under session
   fork), kept-read file re-verification (1.19.4), plugin-sourced
   follow-up marking and failed-command correction retention
   (1.19.5–1.19.7), recall-description wording (1.19.8), original-call
   attribution labels (1.19.9).

## Standing list (the whole board)

- Green-light anytime: metadata stamping + validate-before-install
  both shipped 2026-11-22 (see Fit notes above). Done 2026-11-21:
  checkpoint-degradation audit (offline vector + live verdict).
- Awaiting owner decision: none (all Park items resolved 2026-11-22).
- Deferred: provider-abstain investigation (item 5, revisit on evidence).
- Decided: asymmetric cut policy shipped (`733cad4`); prefix-cache cut
  floor investigated, no change (2026-11-22); per-session on/off switch
  shipped (`a6b9dbc`).
- Done (verdict in `docs/research/vcc-model-pilot.md`, rounds 2-5):
  VCC vs compaction-model comparison (plus co-install context).

Skipped ideas (different architecture or product — not recorded as
candidates): per-turn shaving, summarizer model, per-agent policies,
charts, debounce, config-watching, TUI folds. Triage rationale was in
git history; dropped 2026-11-22 as non-applicable.

## Verdict: checkpoint-degradation audit, live (2026-11-21)

Live leg of the audit (offline vector: "prior checkpoints survive
verbatim across compactions", committed with the plan update). Two
scratch arms, host `opencode v2.3.2`, contributor model
`opencode-go/muse-spark-1.3-contributor`, harness
`compaction.buffer 99%`, ours `maxTokens 2000 keepMessages 4`.
Needles: early `vault9-early-11` / `frost9-early-22` (phase 1),
mid `loft9-mid-33` / `heat9-mid-44` (phase-2 turn 1).

- Control (arm A, VCC-over-VCC, same session throughout): 3 VCC
  checkpoints. Counters exact against body structure every time
  (`15 msgs -> 19 entries` full verbatim; `3 -> 2` and `5 -> 4` as
  elided-group + verbatim sections). Early needles verbatim in ckpt1.
  Mid needles not verbatim in ckpt bodies (2000-token cap elided those
  spans to seq pointers) but alive in live rows + snapshot recall path.
  All 4 needles reachable post-3-compactions. No generic-sentence
  degradation anywhere.
- Test (arm B, plugin removed after 2 VCC checkpoints, 1 native
  compaction over them): native summary (866 chars, task-shaped
  Objective/Work-State) carries **0 of 4 needles, 0 of 30 verbatim
  lines shared with either VCC body, no `<details>` wrapper, no
  checkpoint header, no RECALL block, no mention of the needle files**.
  VCC rows stay in the session log but drop out of live context.
  Score: **missing across the board** (single sample; model-written
  summaries are model-dependent, but direction matches the DSH dodge
  rationale exactly).
- Host behavior noted: the compaction event carries an incremental span
  (3–15 messages per event here, not full history), so prior VCC rows
  normally survive as own rows in the keep window — the offline nesting
  path was not exercised live, no contradiction.

Implication: alternating VCC and native mid-session (e.g. uninstall
between compactions) drops checkpoint content from live context. No
code change (host owns the native summary); the DSH "dodge host
summary nodes" stance is confirmed from the other side.

Evidence: `/tmp` harness `pilot9-*` (arm A session
`ses_e01335a99ffeAtl0hV8qXcFK7Q`, 3 VCC rows; arm B session
`ses_e0131567effeTbEOv2Gtp`, 2 VCC + 1 native rows; step dumps copied
to `pilot9-b-step1/2-dump-*.json` before the driver reused filenames —
phase-1 per-turn dumps were overwritten by the step reruns, turn lines
survive in the logs).

## Update (2026-12-27): pi-tuck 1.19.15 → 1.21.1 review — no new borrow

Reviewed local `~/pi-tuck` (clean checkout, unchanged by review) from last
reviewed `d6c6029` (`v1.19.15`, reviewed 2026-12-24) to `8c5b9dc`
(`origin/main` at review time: `package.json` 1.21.1 plus 6 unreleased
post-tag commits — tag `v1.21.1` is at `5e8779d`). Range: 72 commits,
16 product source files (+889/−248 excluding tests/benchmarks).
Upstream test counts are author-reported (suite not re-run locally).

Changes reviewed (static code + CHANGELOG reading):

- **1.20.0 — summary tiers & keep marks above 128k window:** new
  `src/tiers.ts` (Tier 1 verbatim deduped user messages with `#entryId`
  handles, oldest become per-item head/tail clips then a count line naming
  omitted first/last IDs + `tuck_search`; Tier 2 last assistant text block
  per turn, 150+150 token clips, 12k-scaled cap); new `src/kept-texts.ts`
  (`details.piTuckKeep` strings verified verbatim via `includes`,
  credential-redacted, 12k-scaled cap); EOQ lean-line early trims
  (`lean.ts`) removed so paid models trim at normal/thrash line.
- **1.20.1 — reply-room length-stop guard:** doubling reply `maxTokens`
  after a length stop now requires `output >= 0.9 × (window − margin −
  prompt)` and complete usage numbers (`request-capacity.ts`), avoiding
  output-cap-caused false triggers. Mid-text/tool length cut-offs still
  end the run (listed "Not yet covered" upstream).
- **1.21.0 — `Reports` section (`src/reports.ts`):** carries assistant
  `bash` commands with prose-classified heredoc/quoted bodies plus a
  `Tool answer:` line (≤400 chars whole else 200+200, or `(empty)` /
  `no result recorded`) so refused/failed sends are not read as sent.
  Caveat: `answerLine` cost is deliberately not counted in `Reports`'s
  4k-scaled room; and in `tuck.ts` all extras are inserted after summary
  target pricing and dropped whole along a fallback ladder if over the
  trim line rather than scaled to remaining headroom.
- **1.21.1 — cold-cut install ownership and background-job generations:**
  cold-cache cut (`cold-cut.ts`, llama.cpp `prompt_progress` stream pause
  and swap) now installs only on cut request's own 2xx, re-checks `live()`
  and provider-hook change equivalence (`hookChange`/`sameChange`), bounds
  drain to 5s, and binds `mark` callbacks to owner generation. Author's
  notes: 10 of 17 new tests failed on 1.21.0; cold trim still confirmed on
  rig only, not yet seen in real use. `run-policy.ts` replaces global
  background job set with per-session `Gen` generations (idempotent
  close, `session_shutdown` retires only that generation's jobs).
  `ACT_NOW` moved to leaf `recovery-turn.ts` with exact
  `isActNowContent` matcher (string or single text block) excluded from
  `isOperatorInput`.
- **Unreleased post-tag on `main`:** `bb1ce2e` legacy cleanup resolves
  agent dir via `getAgentDir()` (honours `PI_CODING_AGENT_DIR`, issue #5)
  instead of hardcoded `~/.pi/agent`; benchmark scripts retired.

Verdict: reviewed, **no new borrow for `opencode-vcc-compaction`**. Why:

- Tiers duplicate what our LLM-free compiler already emits verbatim with
  durable `(seq N)` pointers and explicit fail-closed elision.
- `piTuckKeep` / `Reports` rely on Pi tool-result `details` conventions and
  heuristics; we already enforce tool-pair closure, cross-boundary result
  pointers, and error-row exemption from cap-elision passes — stronger
  structural guarantees than prose classification.
- Reply-room trigger math belongs to OpenCode host native compaction
  (we set `keepID`/summary and abstain on failure), and cold-cache
  stream interception is llama.cpp/OpenAI-completions SSE specific.
- Clean `Gen` background-job lifecycle pattern noted, but this plugin
  spawns no background process groups or synthetic user turns.

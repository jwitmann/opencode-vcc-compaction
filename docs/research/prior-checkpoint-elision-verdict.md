# Prior-checkpoint elision + checkpoint pinning verdict (offline PASS; live NOT RUN)

- Date: 2026-12-28
- Base commit: `47e80c7` (package `opencode-vcc-compaction@1.4.0`, working tree change on top)
- Environment: host CLI installed `opencode v2.6.7` (`opencode --version`); Node `v24.22.3`; offline runs used **no model, no network, no live host**.
- Status: **OFFLINE PASS** (unit + fidelity + real-`Plugin.effect` wiring + deterministic offline floor/chain/recall proof, double-run byte-identical). **Live OpenCode run: NOT RUN** (requires explicit owner approval, explicit `--model`, cwd `examples/` per `AGENTS.md`). Default remains `elidePriorCheckpoints: false`.
- **Dated status note (2026-12-28, later same day):** Live status above is historical to this offline record. A pre-registered live A/B pilot was subsequently executed on 2026-12-28 (host `opencode v2.6.7`, model `opencode-go/deepseek-v4.1-flash`, n=3 per arm, isolated `maxTokens: 32768` carry-over regime): directional PASS (`elide-prior-checkpoints-live-pilot.md` and `live-evidence/2026-12-28T09-54-30-161Z-eb4b.jsonl`). Its scope limits (stock `maxTokens: 8192` delta smaller; retrieval via `vcc_search`/`result` within 500-message snapshot; `type: "checkpoint"` deep-horizon recovery still not live-tested) mean default remains `false`.

## 1. Problem and independent design choice

In OpenCode V2 this plugin's compaction hook returns a one-line UI `summary` plus `native.messages = [checkpoint, ...keepTail]` (`adapter.mjs:865-876`). Older summaries remain on the live post-cut surface **only** because the compiler copies prior checkpoint bodies verbatim into the next checkpoint. Left uncapped by budget elision, repeated cuts nest `<compacted-checkpoint>` wrappers, RECALL guides, and prior prose — the post-compaction context floor ratchets up over cut count.

This was designed from OpenCode's own architecture (`native.messages` replay + bounded `ctx.storage` snapshot recall + durable `vccCheckpointOrdinal`), **not** as a port of `dsh-compaction-vcc` issue #7. OpenCode's differences drove the design:

1. Recall reads a **bounded snapshot**, not DSH's unbounded append-only log. A bare reference marker whose target checkpoint row is later evicted would make the elided summary permanently unrecoverable. Fix: pin the newest checkpoint rows in the snapshot store itself.
2. We must not edit `engine/` (verbatim upstream port). All compile-side substitution happens on `prefixNodes` in `adapter.mjs` **before** `compileRegion`, keeping `source: { kind: "compact-checkpoint" }` and `seq` intact so the engine's native checkpoint entry path (`kind: "checkpoint"`, late cap elision, `checkpointOrdinals` mapping, and dropped-checkpoint `[checkpoint N]` lines at `engine/compile.mjs:1240-1248`) works unchanged.
3. Bare `[checkpoint N]` in active checkpoints is parsed by `activeCheckpointPointerTargets` (`snapshot.mjs`) to pull referenced checkpoint rows into fork seeds (`activeSeedMessages`). The marker therefore uses **`[prior checkpoint N: ...]`**, which does **not** match `/\[checkpoint (\d+)\]/gu`.

## 2. Contract (what shipped in the working tree)

### 2.1 Compile side: opt-in `elidePriorCheckpoints` (`adapter.mjs`)

- Default and resolution: `DEFAULT_PLUGIN_CONFIG.elidePriorCheckpoints = false` (`adapter.mjs:114`); `buildConfig` resolves `input.elidePriorCheckpoints === true` (`adapter.mjs:540`) — exact same strict-boolean convention as `includeReasoning`, so `"true"` / `1` never enable it accidentally.
- Hash provenance: `buildConfig` includes the key in the resolved object, so `configHash` (and emitted `vccConfigHash`) differs when enabled (`selftest.mjs` pins this). Adding any new key to `buildConfig` also shifts the default config's FNV-1a hash value relative to 1.4.0's hash — consistent with prior `buildConfig` additions (`protectedTailEntries`, `snapshotMaxSessions`); hashes are provenance stamps, never compared across versions for equality (`selftest` only asserts intra-tree equal/different pairs).
- Substitution (`adapter.mjs:834-848`): when enabled, `prefixNodes` items with `isCheckpointSource(node.message?.source)` are shallow-copied with `content: [{ type: "text", text: priorCheckpointPointerText(node, ordinals) }]`. `priorCheckpointPointerText` (`adapter.mjs:703`) looks up `ordinals.get(node.seq)` — the **same** `Map` handed to `compileRegion` as `checkpointOrdinals` — so the marker's `N` always equals durable ordinal `N`, never a renumbered position.
- Exact marker text (`N` = durable ordinal):
  `[prior checkpoint N: summary elided from resident context — restore via vcc_recall type="checkpoint" id="N" or /vcc-recall checkpoint N; (seq N) details resolve only while retained in the snapshot horizon]`
  Defensive fallback when ordinal is absent: `[prior checkpoint @ seq <seq>: ... vcc_recall type="seq" id="<seq>" or /vcc-recall <seq> ...]` (relying on seq recall of the checkpoint event row; never reached on normal durable snapshot paths because `assignDurableIds` assigns `vccCheckpointOrdinal` to every checkpoint row).
- `inputTokens` is still computed from original unreplaced `prefixNodes` (`cut-history-stats.md` contract: raw prefix tokens before compaction, with elision counting as savings). Default (`false`/omitted) passes `prefixNodes` unmodified — output byte-identical to before (verified).

### 2.2 Snapshot side: checkpoint pinning (`snapshot.mjs`, applies in BOTH compile modes)

- Constants (`snapshot.mjs:223,226`): `PINNED_CHECKPOINTS_MAX = 12`, `PINNED_CHECKPOINTS_MAX_CHARS = 512000`.
- `capSnapshotMessages(messages, max)` (`snapshot.mjs:751`): when `list.length <= limit`, returns `list.slice()` unchanged. Otherwise positional tail = indices `list.length - limit`..end (kept unconditionally). Pin loop scans ONLY outside-tail indices `start - 1` down to `0` for rows carrying positive safe-integer `vccCheckpointOrdinal`, keeping up to `PINNED_CHECKPOINTS_MAX` (12) rows whose cumulative `part.text` char sum stays `<= PINNED_CHECKPOINTS_MAX_CHARS` (512,000), with two rules: (a) on the 2nd+ pinned row char overflow `break`s (contiguous newest suffix of outside-tail checkpoints, no ordinal holes), and (b) the FIRST (newest) outside-tail checkpoint is always pinned even if its body alone exceeds 512,000 chars — so an existing outside-tail checkpoint never yields an empty pin (which would otherwise immediately orphan a fresh `[prior checkpoint N]` marker pointing at that newest prior checkpoint). Tail checkpoints never consume `pinnedCount` or `pinnedChars`. Output preserves original `list` index order; pure, never mutates input.
- Retained checkpoint count: `(checkpoints inside positional tail) + min(checkpoints outside tail, 12)` while char budget fits (less only when the budget stops at an older outside-tail row — never below the newest outside-tail row itself). Reviewer-driven refinement (see §6): an earlier implementation pinned "newest 12 overall" and charged tail-overlap rows against the char budget, which code-review showed could starve outside-tail pins (tail checkpoint of 490k chars + small 30k outside-tail rows → budget exhausted at 490k) and produce an empty pin on an oversized newest body. Both fixed and pinned by red→green unit vectors.
- Pinning is unconditional (not gated on `elidePriorCheckpoints`): default-mode users also gain durable `checkpoint N` recall for recent checkpoints pushed outside the 500-message positional tail. `index.ts` required **zero changes** (wiring already passes `snapshotMaxMessages` / `snapshotFullPayloadMessages` and persists `nextCheckpointOrdinal` into envelope meta used by both `/vcc-recall` and `vcc_recall`).

### 2.3 Chain semantics and honest trade-offs

Reference substitution replaces the **entire** prior checkpoint body — which itself held a marker plus that epoch's delta — with one link to `N-1`:

- Resident context after cut `k` = current epoch's compiled delta + `[prior checkpoint N-1]` pointer (+ `keepTail`). Flat, O(1) in cut count.
- Stored checkpoint bodies form a backward chain (`body N` embeds marker `N-1`). The model can (a) recall `checkpoint N-1` directly, (b) follow embedded links back within the pin window (multi-step if walking link-by-link), (c) recall **any retained ordinal directly** (`vcc_recall type="checkpoint" id="<N>"` works without walking — ordinals are durable and never renumbered), or (d) use `vcc_search` by keyword. **Trade-off:** older epoch summaries are no longer inline on the surface; retrieval requires one tool/slash command (and multi-hop recall if navigating solely by embedded links).
- 16,000-token per-call recall budget (`DEFAULT_MAX_RECALL_TOKENS`, `engine/recall.mjs:43`): a recalled single summary over 16k tokens is head-truncated by `recallSession` with an explicit budget-truncation marker and `truncated: true` — never silent partial, and no intra-checkpoint paging exists. Reference-mode summaries here (~3.7k tokens) stay well under budget; giant nested verbatim summaries (~58k tokens) exceed it (measured below).
- Expiry past pin: ordinals evicted beyond BOTH the pin (or char ceiling) and positional tail fail closed via `checkpoint N has expired (...)` with zero selections (`meta.nextCheckpointOrdinal` high-water); never-issued `> highWater` stays `not found`. Raw `(seq N)` recall and `snapshotFullPayloadMessages` payload aging are unchanged.

## 3. Fail-before → pass-after evidence (`ground-in-tests`)

All tests were written before implementation:

1. **Initial run (missing export):** `node selftest.mjs` exited 1 at module instantiation (`SyntaxError: The requested module './snapshot.mjs' does not provide an export named 'PINNED_CHECKPOINTS_MAX'`) — failed before running any vector.
2. **Clean behavioral red** (constants exported only, no behavior change):
   - `node selftest.mjs` → exit 1, **9 FAIL cases** (`selftest FAILED: 9 case(s)`):
     - `elidePriorCheckpoints default is false, strict boolean, and hashed`
     - `elidePriorCheckpoints=true replaces prior body with one recall pointer, drops nested wrapper`
     - `elidePriorCheckpoints=true prefers durable checkpoint ordinals over renumbering`
     - `capSnapshotMessages pins newest K checkpoint ordinals outside positional tail in input order`
     - `pinned checkpoint char ceiling keeps newest contiguous suffix that fits budget`
     - `3 pinned checkpoints survive 660+ intervening messages beyond snapshotMaxMessages=500`
     - `every pinned checkpoint recalls its exact body after positional window evicts originals`
     - `recent checkpoints inside pin horizon survive a small positional cap`
     - `oldest still-pinned checkpoint recalls exact body past pin expiry of ordinal 1`
     - (Guard vectors that correctly passed pre-change and still pass: `elidePriorCheckpoints=false keeps verbatim prior checkpoint byte-identical`, `elided marker syntax does not pull old checkpoint rows into activeSeedMessages`, `checkpoints beyond pin horizon evict and fail closed as expired`.)
   - `node fidelity-selftest.mjs` → exit 1, **3 FAIL cases**: `16 reference cuts: newest checkpoint carries prior-epoch marker, not prior body`, `reference checkpoints stay far smaller than verbatim carried-forward chain`, `reference chain: newest 12 durable checkpoints still recall their exact full bodies`.
3. **Test-assumption corrections made transparently during red→green** (product code logic stayed constant after initial implementation except pin scan domain):
   - `pinUnitOut` vector initially miscounted how many pinned rows sit outside positional tail vs inside; corrected expected literal to 12 checkpoints (`9..20`) + 3 tail users = length 15.
   - Pin loop evolved through two test-verified iterations: (i) initial pre-tail scan kept 12 *additional* outside-tail pins but after first pass we briefly tried scanning all of `list` for "newest 12 overall" (which caused `CKPT_MANY` overlap to retain 13 rows); (ii) final reviewer-driven outside-tail scan (`index < start`, tail rows excluded from count/budget, newest outside-tail row always pinned) settled exact semantics. Added red-before edge vectors run against the intermediate code: `capSnapshotMessages pins newest K ... outside positional tail` (expected 7..20, len 17), `tail checkpoints never consume outside-tail pin char budget`, and `oversized newest outside-tail checkpoint (>512k chars) is still pinned (never empty pin)` all FAILED red on the intermediate loop and passed after the fix. Additional coverage added on reviewer request (already passing or aligned): `max=0` pins newest 12 outside-tail rows, `elidePriorCheckpoints @ seq fallback names seq recall and seq recall returns checkpoint body` (exact `type="seq" id="100"` marker + real `recallFromSnapshot` containing needle), and `engine cap-drop [checkpoint N] uses durable ordinal 41 and recalls` (`nextCheckpointOrdinal: 41` in snapshot meta → `maxTokens: 60` cap drop emits `[checkpoint 41]` and `checkpoint 41` recall returns exact first summary body). `fidelity-selftest.mjs` retention bound set to `maxMessages: 6` after observing that its 2-message/cut chain never exceeded `maxMessages: 12` (positional capping never engaged); now asserts ≥12 retained ordinals recall exact AND `retainedOrds[0] > 1` (non-vacuous eviction) with all ordinals `< retainedOrds[0]` failing closed `has expired`.
   - Existing `selftest.mjs` `CKPT_EVICTED` (`maxMessages: 3`) previously expected checkpoint 1 evicted. Pinning intentionally changes that expectation — replaced assertion with positive pin-survival check on ordinals 1–2 and moved exact-string `checkpoint 1 has expired (...)` + `checkpoint 99 not found` vectors to a 13-checkpoint chain (`CKPT_MANY`) that exceeds `PINNED_CHECKPOINTS_MAX = 12`. Expiry contract remains fully tested, not deleted.
   - Existing `out.config` exact golden (`selftest.mjs`) updated to include `elidePriorCheckpoints` and its `buildConfig` input override exercises `true`.
   - `fidelity-selftest.mjs` chain loop initially passed `refStore.rawSeqs` (retained before fresh turns appended) into `compileCompaction` and assumed cut 16's checkpoint already sat in pre-cut `store`. Aligned loop to real host order (`retainSnapshotMessages(context)` → compile with aligned `rawSeqs`/`rawOrdinals` → `context = out.nativeMessages` → next-turn retain) plus one post-loop retain so cut 16's checkpoint row enters `store` with durable ordinal 16. Verified ordinal `o` maps to cut `o`'s exact checkpoint body via content recall.
4. **Green (post-implementation, final tree re-verified after doc/style edits — see §5):**
   - `node selftest.mjs` → `selftest passed`, exit 0.
   - `node fidelity-selftest.mjs` → `fidelity selftest passed` (runs whole corpus twice), exit 0.
   - `npm test` (engine + adapter/snapshot + fidelity) → exit 0.
   - `npm run test:wiring` (real `Plugin.effect` wiring, stubbed host/storage, covers `/vcc-recall` and `vcc_recall` surfaces) → `wiring selftest passed`, exit 0.

## 4. Deterministic offline floor + chain-recovery proof

Command: `npm run prove:checkpoints` (`scripts/prove-prior-checkpoints.mjs`, added as package script adjacent to `prove:recall`). Mirrors `index.ts` production loop: `retainSnapshotMessages(prev, context, bounds, meta)` → `compileCompaction(context, cfg, { seqs: rawSeqs, ordinals: rawOrdinals })` → `native.messages` replaces context → next-turn `retainSnapshotMessages` retains the emitted checkpoint row.

Cut shape chosen to isolate carry-over ratchet from cap-pressure elision (with default `maxTokens: 8192` a preliminary probe saw verbatim checkpoint tags sawtooth `1,2,3,1...` around ~7.6k tokens because engine cap-elision already drops old checkpoint entries and emits `[checkpoint N]` drop lines): explicit `maxTokens: 64000` (uncapped across all 16 cuts), `keepTokens: 0`, `keepMessages: 2`, 8 tool-bearing steps/cut (user text + assistant tool-call + tool result), 16 chained native-replay cuts.

Observed run output (`exit=0`, full matrix + cross-arm checks run twice and byte-identical):

| Snapshot bounds | Carry-over arm | Blob tok cut 1 -> cut 16 | Resident window tok cut 1 -> cut 16 | Resident ratio at cut 16 | Nested tags cut 1..16 | Retained checkpoint ordinals | Retained recalls exact / 16k-truncated |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tight 24/12 | verbatim (default false) | 3453 -> 58561 | 3712 -> 58821 | — | 1..16 (strictly +1) | 13..16 (4) | 0 / 4 |
| tight 24/12 | reference (opt-in true) | 3453 -> 3745 | 3712 -> 4005 | 6.8% | all 1 | 4..16 (13) | 13 / 0 |
| default 500/60 | verbatim (default false) | 3453 -> 58561 | 3712 -> 58821 | — | 1..16 (strictly +1) | 1..16 (16) | 5 / 11 |
| default 500/60 | reference (opt-in true) | 3453 -> 3745 | 3712 -> 4005 | 6.8% | all 1 | 1..16 (16) | 16 / 0 |

`16k recall-budget audit: {"inputWords":20000,"estimatedBodyTokens":56667,"recallBudgetTokens":16000,"resolvedOrdinal1":true,"truncatedReported":true}`

Interpretation and extra proven observations:

- **Floor:** verbatim resident window tokens grow **3,712 → 58,821** (15.8×, nested tag count `1..16` strictly +1); reference grows `3,712 → 4,005` (**6.8%** of verbatim at cut 16, and flat after cut 1), tag count stays `1`. In real default `maxTokens: 8192` operation verbatim still bounces off cap elision (sawtooth around 7.6k), which repeatedly truncates/re-frames the old checkpoint rather than keeping clean predictable context.
- **Pin + char-ceiling interaction measured in simulation:** in tight regime reference retains exact ordinals `4..16` (13 rows = 12 newest outside-tail pinned rows + tail overlap; script asserts exact array equality) and all 13 recall byte-exact with `missing=0, truncated=false`, while tight past-pin ordinals `1..3` (also exact asserted) return `checkpoint N has expired (...)` with zero selections. In verbatim tight regime the 512,000-char outside-tail char budget holds only the newest outside-tail suffix plus tail rows (`13..16`, 4 rows — oversized nested bodies consume budget quickly), yet recall integrity audit found **0 wrong-body or silent-missing recalls anywhere**: every retained ordinal returned either its exact cut body or explicit `truncated: true` (`missing=0`, verbatim tight `0 / 4`, default verbatim `5 / 11` exact vs 16k-truncated above).
- **Default 500/60 reference:** all 16 ordinals retained (`1..16`) and **16/16** recall byte-exact (table column reports all retained rows; script additionally asserts `expectedRetained` exact array and direct `resolveRecallSelections` + `recallFromSnapshot` for every expected ordinal).
- **16k audit:** a 20,000-word (~56,667 estimated tokens) summary resolves `checkpoint 1` and returns `truncatedReported: true` — documented limitation confirmed empirically, not assumed.

## 5. Verification matrix (commands and observed results)

Final full run after all code and doc edits (see git commit for exact tree):

- `npm run typecheck` → exit 0 (`node --check index.ts` + both `tsc` projects).
- `npm run test` → exit 0 (`engine/selftest.mjs`, `selftest.mjs`, `fidelity-selftest.mjs`).
- `npm run test:wiring` → exit 0 (`wiring selftest passed`; ran on Node `v24.22.3`).
- `npm run prove:checkpoints` → exit 0 (table above; double-run identical).
- `npm run lint` → exit 0 (touched files also checked with zero Biome infos; `engine/` and `archive/` excluded by config; `git diff --stat -- engine archive examples` empty).
- `npm run lint:md` → exit 0 (`.markdownlint-cli2.jsonc`).

## 6. Review, parked findings, and rollout boundary

- Reviewed by manual read-only battery (`pattern-guardian`, `code-reviewer`, `style-enforcer`): **0 blocking findings from all three**. Should-fix items all resolved: (1) `compileCompaction` docblock detached by helper insertion — helper moved above docblock (caught independently by style + pattern reviewers); (2) ambiguous `max(12, tail count)` pin count comment — replaced with exact outside-tail wording; (3) code-review char-budget starvation on tail overlap + empty pin on oversized newest checkpoint — fixed via outside-tail pin loop with unconditional first-outside-tail pin and 3 red→green regression vectors; (4) untested `@ seq` fallback and cap-drop `[checkpoint N]` durable-ordinal integration — added passing unit vectors (plus real `recallFromSnapshot` proof for both). Minor non-blocking notes addressed: magic `bounds.maxMessages < 100` discriminator in proof script replaced by explicit `REGIMES[].expectedRetained` / `expiredOrdinals` arrays; verbatim giant-body 16k recall truncation documented and asserted as explicit `truncated` rather than assumed away. Remaining Notes accepted without code change: `buildConfig` hash shifts by new key (matches convention), `durable.ordinals` without `durable.seqs` yields empty Map (pre-existing adapter branch never hit by `index.ts`), `scanInheritedCheckpointReferences` looser `checkpoint N` scan only conservatively raises reserved cold-fork high-water (safe direction). Full battery ledger in gitignored `.dev-framework/review.md`. `AGENTS.md` followed: conventional commit subject for future `changelog.sh`, local commit only, never pushed.
- Parked side finding (`docs/NOTES.md`, 2026-12-28): `engine/compile.mjs:1241` comment claims a dropped checkpoint can be restored "in full" (and names DSH `recall(type:"checkpoint", ...)` syntax at line 1242); `engine/` is verbatim upstream port so left untouched — README's dropped-checkpoint bullet now states the accurate 16k behavior.
- Not done (deliberate): changing default `elidePriorCheckpoints` to `true`, bumping `package.json` version or editing `CHANGELOG.md` (release flow via `scripts/release.sh` + conventional commits), live host runs.
- Before considering default-on: run an approved live OpenCode session from `examples/` with explicit `--model` at moderate compaction trigger (not a window-filling fill without separate explicit approval), verify the model successfully recovers prior-epoch specifics via `vcc_recall` `type: "checkpoint"` and `vcc_search` with 0 fabrications, and confirm post-cut prefill savings on real host turns.

## Dated correction note — 2027-01-02 (`npm run prove:checkpoints` post-1.8.0 invariants)

Historical numbers and text above are left unchanged (pre-`1.8.0`, commit when verdict was written). Commit `6681af0` (`1.8.0`) made inner framing strip default-on for `elidePriorCheckpoints: false`, so chained verbatim cuts no longer nest `<compacted-checkpoint>` wrappers (`tagCounts` became `all 1`); that commit updated `adapter.mjs` and unit selftests but not `scripts/prove-prior-checkpoints.mjs`, leaving its tag-count `1..16` check failing on `main`. `scripts/prove-prior-checkpoints.mjs` now asserts the post-`1.8.0` verbatim contract: outer `<compacted-checkpoint>`/`</compacted-checkpoint>` tags, `RECALL_GUIDE`, and compiler header count all equal `1` on every cut in both arms, every earlier cut's `stripPriorCheckpointFraming` body is carried byte-exact inside cut 16 at uncapped `maxTokens`, resident window tokens still ratchet (observed `3,712 -> 55,401`), verbatim giant-body recalls still report explicit `truncated: true` (`0 / 4` tight and `5 / 11` default exact vs 16k-truncated), reference numbers above (`3,712 -> 4,005`, ratio `7.2%`, pins `4..16` tight / `1..16` default) are unchanged, and the double-run JSON-serialized results matrix is byte-identical.

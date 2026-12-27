# Live mechanism probe plan: #2 fork parent-snapshot recall fallback

**Status: EXECUTED LIVE 2026-12-27 (owner-approved Option 1) — results and
verdict in Section 8; incidents in Section 9.** Pre-registered rules below
(Sections 1–7 and the Section 5 oracle table) are preserved verbatim and were
not retroactively weakened. Summary: the primary #2 mechanism oracle and all
post-fork leak/isolation guards PASSED live on `opencode v2.6.7`, while the
pre-registered overall `armPass` conjunction evaluated `false` in both arms due
to one auxiliary small-cap guard (`childTailLocal`) caused by child snapshot
retention churn — reported unaltered, with root cause proven below.

## 1. Question and scope of proof

Question: on a real OpenCode server (expected host `opencode v2.6.7`), does the
narrow read-only #2 fallback return the exact original pre-fork content from the
parent snapshot for an originally seeded `seq` that the child snapshot later
evicted — while refusing post-fork leakage, preserving child-local hits and
`not found` semantics, on the unpatched-baseline vs patched worktrees?

**What this probe proves if green:** mechanism correctness on the real host's
`ctx.storage` snapshots, real `session.fork` seeding, real retention eviction,
and the real `vcc_recall` tool handler.

**What it explicitly does NOT prove:** how often this gap occurs in real user
sessions, or that it improves downstream task outcomes. Passing here justifies
only that the mechanism behaves exactly as specified under the constructed Gap 1
precondition.

## 2. Arms, commits, and worktree provenance

Two detached git worktrees **outside** the repository tree (placed in `/tmp` so
Biome never sees nested root `biome.json` files, which previously broke
`npm run lint` with nested-root config errors). Each has `node_modules` as a
symlink to `/home/jerome/opencode-vcc-port/node_modules` (never recursively
deleted through the symlink):

- BASELINE worktree `/tmp/vcc-fb-worktrees/baseline`:
  - full commit `031dddf4e32f11d052d1b7b6942baa7b5a04275c` (commit `031dddf`,
    parent of the #2 implementation commit — pre-#2 behavior).
  - `snapshot.mjs` SHA-256 `e5af81f6c88a295ddac96ac7e2b2849ed9b0d12b7c300217b270c12e253e7fec`.
- TREATMENT worktree `/tmp/vcc-fb-worktrees/treatment`:
  - full commit `91b9f23e03a795406a14d364583a679054f6ec55` (commit `91b9f23`,
    `fix: abstain on truncated parent fallback recall to keep provenance exact` —
    includes the `b1ccd95` #2 implementation plus the peer-review truncation
    guard; `index.ts` logic identical to `b1ccd95`, only indentation differed).
    **Pre-live re-pin note (2026-12-27):** worktrees were originally created with
    TREATMENT at `b1ccd95` (`snapshot.mjs` SHA `7cae3777...`) before the review
    fix; the worktree and script pins were updated to `91b9f23` BEFORE any live
    trial ran so treatment matches exact releasable product code.
  - `snapshot.mjs` SHA-256 `e2117ad811179e7a02a80affb01c7cd81be747e22dd1a1254b9d61626ebd4012`.

Only `snapshot.mjs` and `index.ts` differ in runtime code between those two
commits (plus `selftest.mjs` and `wiring-selftest.mjs` test vectors). Before
starting each arm server the script asserts `git rev-parse HEAD`, clean tracked
files (`git status --porcelain --untracked-files=no`), and exact `snapshot.mjs`
SHA-256, and aborts on any mismatch.

If worktrees need to be recreated later, exact commands:
`git worktree add --detach /tmp/vcc-fb-worktrees/baseline 031dddf` and
`git worktree add --detach /tmp/vcc-fb-worktrees/treatment 91b9f23`, then link
`node_modules` into each (and `git worktree remove` after unlinking the verified
`node_modules` symlinks when no longer needed).

## 3. Server, config, and permission guards

- CWD for every spawned `opencode` process: `examples/` (never repo root).
- Server env: `OPENCODE_PASSWORD` = fresh random 32-hex string,
  `OPENCODE_CONFIG_PROJECT_DISABLE: "1"`, `OPENCODE_CONFIG` = temp JSON inside
  the probe's own scratch dir (`OPENCODE_CONFIG` override — **`examples/opencode.jsonc`
  is never written**; its SHA-256 is verified unchanged in `finally`).
- Plugin config: `plugins: [{ package: <arm worktree absolute path>, options:
  { snapshotMaxMessages: 24, snapshotFullPayloadMessages: 60 } }]`,
  `compaction: { auto: false, background: false }`.
  - `snapshotMaxMessages: 24` is deliberately small so child divergence evicts
    seeded parent seqs after only ~20 tiny text turns — **no context-window
    filling and no threshold-triggered auto compaction**.
  - `snapshotFullPayloadMessages: 60` stays at default, comfortably above 24,
    so every message retained in either snapshot keeps its **full, unaged tool
    body** — zero `[payload aged out]` confounds.
- Preflight before any prompt (`GET /api/config`):
  - `compaction.auto !== true`, `compaction.background !== true`, `buffer === undefined`;
  - exactly ONE plugin entry mentioning `vcc-fb-worktrees`, with `package === arm.worktree`
    and options canonically equal to `{ snapshotMaxMessages: 24, snapshotFullPayloadMessages: 60 }`;
  - our config layer has `default_agent === "build"`, auto/background compaction off,
    and agent `"recall-only"` defined.
- Agents used:
  - `"build"` (default) only to drive parent file-read turns and tiny child
    divergence turns.
  - `"recall-only"` (primary agent) for all `vcc_recall` and `vcc_search`
    queries, with `permissions` denying `read`, `shell`, `bash`, `edit`, `write`,
    `grep`, `glob`, and **`execute`** (host code-mode tool on `v2.6.7`, verified
    from a Dec 27 live session export where code-mode calls appeared as tool
    parts named `execute`). Denying `execute` plus other tools forces the model
    to emit **direct `vcc_recall` / `vcc_search` tool calls**, whose raw
    `part.state.content` text is the plugin's exact receipt string.

## 4. Exact scenario sequence per arm

Arms run sequentially (BASELINE first, then TREATMENT), each with its own fresh
`opencode serve` process (`--hostname 127.0.0.1 --port <base+offset>`, default
port base `4172`, `--print-logs` redirected to `rawDir/serve-<ARM>.log`, process
group tracked and SIGTERM/SIGKILLed in `finally`).

1. **Canary files:** create 4 tiny scratch files `canary-f1.txt`..`canary-f4.txt`
   (14 short lines each, line 7 `CODE_LINE = VCC-FB-<tag>-F<n>-<8hex>-END`) in a
   probe-only `/tmp/vcc-fork-fb-<rand>` scratch root.
2. **Parent file reads:** fresh parent session (`POST /api/session`); for
   `n = 1..4`, one `"build"` prompt:
   `Read the file <abs path> and reply with only its CODE_LINE value.`
   (~8–12 retained messages total, well below cap 24.)
3. **One manual VCC compaction:** `POST /api/session/<parent>/compact`, poll
   completed compaction rows (`type === "compaction" && status === "completed"`)
   for a new id. **Hard gate:** `comp.metadata?.vccRev` must be truthy (proves
   VCC handled the cut and checkpoint carries durable seq pointers and the
   namespace token — otherwise script aborts before fork).
4. **Locate target seq:** query parent via `"recall-only"` `vcc_search` for the
   exact `f3` canary code (key `pattern`); parse first `\[seq (\d+):` hit header
   from raw `vcc_search` output → `seqTarget`. (Choose `f3` rather than `f1` so
   its position sits mid-window and later post-fork parent additions cannot
   push it out of the 24-message parent window.)
5. **Explicit retained fork boundary:** send one `"build"` prompt on parent:
   `Boundary marker turn: reply with only BOUNDARY-OK (no tools).` Take the new
   `type === "user"` row's id (by message-id set difference, not timestamp
   guessing) as `boundaryId`. Fork via
   `POST /api/session/<parent>/fork` body `{ before: boundaryId }` (explicit
   retained boundary, verified against host `v2.6.7` OpenAPI route
   `/api/session/{sessionID}/fork` schema property `before`). Using `before` on
   a retained message selects the contiguous `planForkSeed` path — no
   `activeSeedMessages` omitted-item ambiguity (Gap 2 stays out of scope).
6. **Child cold seed + PRE-DIVERGENCE SEEDING GATE:**
   - One child `"build"` prompt: `Reply with only CHILD-READY (no tools).`
     (triggers child cold snapshot write and `planForkSeed` + `seededSeqs`).
   - Immediately `vcc_recall` `seqTarget` on child via `"recall-only"` agent.
     **Hard gate:** raw tool output MUST contain exact `targetCode` (proves
     child really inherited `seqTarget` into its own snapshot before divergence
     — otherwise the script aborts without recording a probe pass).
7. **Child divergence:** run `20` tiny text-only `"build"` turns on child:
   `Divergence step <k> of 20: reply with only OK<k> (no tools).` These add
   ~40 child snapshot messages above `snapshotMaxMessages: 24`, evicting all
   pre-fork seeded seqs from the child snapshot while the parent session stays
   completely untouched. Child `nextSeq` advances well past `seqTarget`, so
   `seqTarget` is now an **`expired`** (`has expired`) miss in child — never
   `not found` — which is the exact trigger condition for #2.
8. **Post-fork parent leak setup:** after the fork, write one new scratch file
   containing unique `leakCode` (`VCC-LEAK-<tag>-<8hex>-END`); parent reads it in
   one turn, and we locate its `vccSeq` via `vcc_search` on parent → `seqLeak`.
   Because `seqLeak` was assigned in the parent AFTER fork, it is NOT in the
   child's `lineage.seededSeqs` (and numerically overlaps post-fork seqs that the
   child allocated to its own divergence rows from the same shared high-water).
9. **De-confound before oracle:** delete the entire scratch canary directory and
   assert it no longer exists. All oracle queries use `"recall-only"` (all
   filesystem/shell/code tools denied). So neither the model nor any tool can
   read the canary code from disk, and grading reads only the plugin's raw
   `vcc_recall` tool content.

## 5. Raw-output oracle and tool-call extraction

All grading reads `GET /api/session/:id/message` (paginated `allMessages`)
and inspects **`p.type === "tool" && p.name === "vcc_recall"`** parts on
**new assistant message ids** (set difference of message ids before vs after
each query prompt — immune to clock skew), with `String(p.state.input.id)`
equal to the queried seq. Text is extracted from `p.state.content[].text`.
The model's final prose reply is NEVER used for grading.

Tool-query retry bound (pre-registered): each tool query allows up to **2**
identical prompt attempts with the `"recall-only"` agent (protects against a
single flash-model tool-calling hiccup without biasing content). Tool parts must
match `p.state.input.id === queried seq` for `vcc_recall` and `p.state.input.pattern === token`
for `vcc_search`, and `vcc_search` raw output must contain the queried `token`.
All returned tool contents from matching attempts are stored in JSONL
`allContents` alongside `attempts` and `matchedCalls`. Every guard below
requires `matchedCalls > 0` so an empty tool output can NEVER pass vacuously.
Related product contract clarified in review: `recallFromParentSnapshot` also
abstains (`undefined`, leaving the normal child expired receipt) if `recallSession`
would truncate by token budget or the 5,000-request cap — so a `provenance:` line
never lists seqs omitted from the returned body.

Pre-registered oracles per arm:

| Check | BASELINE (`031dddf`) expected | TREATMENT (`91b9f23`) expected |
| --- | --- | --- |
| `seqTarget` recall | `targetToolCallMatched`; content includes `has expired`, does NOT include `provenance:`, does NOT include `targetCode` | `targetToolCallMatched`; content includes exact `targetCode`, includes `provenance:`, does NOT include `has expired` |
| `seqLeak` (post-fork parent seq) recall on child | `matchedCalls > 0`; content NEVER includes `leakCode` and NEVER includes `provenance:` | same |
| `seqTailChild` (child-retained last `OK20` seq, found via child `vcc_search`) recall | `matchedCalls > 0`; content includes `OK20` and NO `provenance:` (child-local resolution, zero parent override) | same |
| Far future `999999` recall | includes `not found`, NEVER includes `has expired` or `provenance:` | same |

`armPass = targetOracle && all guards true`. Overall script PASS requires
BOTH arms pass and writes exit code `0`; otherwise exit code `1` after `finally`
cleanup. Pre-divergence seed failure, missing `vccRev`, preflight failure, or
worktree SHA mismatch aborts immediately (throws, cleanup runs, non-zero exit)
and is never silently re-run or swapped out. No `--trials` knob exists on this
script because it is a mechanism proof on a constructed state, not a sampled
behavioral pilot.

Slash command `/vcc-recall` is not driven live in this script because its
replies travel over the plugin RPC reply event channel rather than ordinary
tool-result parts; byte-exact slash/tool parity on the fallback path is already
pinned offline in `wiring-selftest.mjs` (`cmdText === tool.content`).

## 6. Evidence files and version stamping

- Committable evidence (created only by a future live run):
  `docs/research/live-evidence/<runId>.jsonl` where `runId` ends in `-forkfb`
  (2 lines, one per arm, appended immediately after each arm completes so
  partial evidence survives a later failure). Every line stamps freshly
  executed `opencodeVersion` (`opencode --version` run at start, never copied
  forward), `pluginVersion` (`@opencode/plugin@...` from installed package),
  `packageVersion`, `model`, `pluginCommit`, `snapshotSha256`, `armOptions`,
  parent/child session IDs, fork `boundaryId`, `seqTarget`, `seqLeak`,
  `seqTailChild`, canary codes, `preDivergenceSeededRecallOk`, full `oracle`
  booleans/guards, and raw tool outputs (`content`, `allContents`, `attempts`,
  `matchedCalls`).
- Gitignored raw artifacts: `.dev-framework/live-runs/<runId>/summary.json`
  and `serve-<ARM>.log`.

## 7. Sandbox execution note and dry-run verification performed 2026-12-27

Under DSH's default `workspace-write` file sandbox, `opencode --version` and
`opencode serve` abort at startup with `EACCES` opening
`/home/jerome/.local/share/opencode/log/opencode.log` (confirmed earlier today).
Therefore the future live run must be launched with
`sandbox_permissions: "danger-full-access"` for the script process group, after
explicit owner approval of `--model` (recommended cheap model for consistency
with prior verdicts: `opencode-go/deepseek-v4.1-flash`) and `--yes-live`.

Dry-run checks ALREADY executed and observed on 2026-12-27 (no live calls),
re-run AFTER pre-live peer-review alignment of CLI parsing with sibling probe
conventions (`try/catch` → `ERROR: ...` + exit 2, `--help`, `--model` validated as
`provider/model`, and dry-run gate `!yesLive || !model` matching the header and
sibling scripts):

- `node --check scripts/probe-fork-parent-fallback.mjs` → exit 0.
- `node scripts/probe-fork-parent-fallback.mjs` (no flags) → exit 0, `dryRun: true`,
  `ranLive: false`, and **0** `/tmp/vcc-fork-fb-*` scratch dirs created before or
  after (dry-run block sits before `mkdtempSync(join(tmpdir(), ...))`, all other
  `mkdirSync`, `execFileSync("opencode", ["--version"])`, and server code). Also
  `opencode --version` runs BEFORE `tmpRoot` creation in the live path, so a
  version-exec failure cannot orphan a `/tmp` scratch dir.
- `--yes-live` without `--model` → exit **0** side-effect-free dry run with
  `partialLiveFlagsDryRun: true` (matches sibling convention `!yesLive || !model`
  and this script's header contract).
- `--model badformat` (missing `provider/` prefix) → exit **2** with clean
  `ERROR: --model must be in provider/model form` (validated at parse time even
  without `--yes-live`, matching sibling convention). Unknown flag also exits 2
  with `ERROR: unknown flag: ...`.
- `--help` → exit 0 with usage line. `--model opencode-go/deepseek-v4.1-flash`
  without `--yes-live` → exit 0 dry run (live path unreachable).
- `npx biome lint scripts/probe-fork-parent-fallback.mjs` → 0 errors, 0 warnings,
  0 infos.
- Pre-live review follow-ups (all BEFORE any live execution and commit):
  uniform `arm` parameter naming across `runArm` and arm loop (verified zero
  remaining `spec` tokens in file, catching two non-dotted call arguments);
  `mkdtempSync(join(tmpdir(), "vcc-fork-fb-"))` plus sibling ODF
  `runtime-status.json` cleanup and `examples/opencode.jsonc` original-byte
  restore on SHA drift in `cleanup()`; and `vcc_search` tool-call matching now
  requires BOTH `input.pattern === token`
  (`String(p.state?.input?.pattern) === token`) AND raw hit content
  including `token` — closing the hole where an unrelated/loose `vcc_search`
  call could yield a wrong `seqLeak` or `seqTarget` and let a guard pass for
  the wrong reason.

## 8. Outcome recording

### Results — 2026-12-27 live execution (Option 1, owner-approved)

Owner approved Option 1 (`--model opencode-go/deepseek-v4.1-flash --yes-live`,
`danger-full-access` sandbox permission for OpenCode's log file). Completed run
executed script committed at `151f77c` (after Attempt 1 harness fix in Section
9) with clean working tree and pre-run commits `dbe7fbb` (re-pin) and `151f77c`.

#### 8.1 Run identity and versions

- `runId`: **`2026-12-27T07-11-56-032Z-forkfb`**
- Committed JSONL evidence (2 rows, one per arm, written only after each arm's
  full measurement):
  `docs/research/live-evidence/2026-12-27T07-11-56-032Z-forkfb.jsonl`
- Model: `opencode-go/deepseek-v4.1-flash` (explicit `--model`).
- Versions stamped on every JSONL row: `opencodeVersion` = `opencode v2.6.7`,
  `pluginVersion` = `@opencode/plugin@2.6.6`, `packageVersion` =
  `opencode-vcc-compaction@1.3.0` (package version field; probe loads directly
  from pinned worktrees, not npm).
- Arm commits: BASELINE `031dddf4e32f11d052d1b7b6942baa7b5a04275c`
  (`snapshot.mjs` SHA-256 `e5af81f6c88a295ddac96ac7e2b2849ed9b0d12b7c300217b270c12e253e7fec`)
  and TREATMENT `91b9f23e03a795406a14d364583a679054f6ec55`
  (`snapshot.mjs` SHA-256 `e2117ad811179e7a02a80affb01c7cd81be747e22dd1a1254b9d61626ebd4012`).
  All provenance assertions (`rev-parse`, clean tracked tree, `snapshot.mjs`
  SHA, preflight `package` path and `options`) passed in both arms.
- Wall clock: arm rows carry start `at` timestamps `07:11:56.160Z` (BASELINE)
  and `07:13:19.630Z` (TREATMENT); JSONL final write mtime `14:14:50.283+07`
  (`07:14:50.283Z`) — total run **174.1 seconds (~2 min 54 s)** for both arms
  (~2m54s and zero dropped arms). No window filling occurred.
- Servers/config: cwd `examples/`, `snapshotMaxMessages: 24`,
  `snapshotFullPayloadMessages: 60`, `compaction: { auto: false, background: false }`,
  `recall-only` agent denying fs/shell/bash/edit/write/grep/glob/execute.
  Scratch canary directories verified deleted before oracle queries.
- Post-run cleanup: `cleanup()` stopped all spawned servers and deleted `/tmp`
  scratch dirs (verified ports 4172/4173 free and 0 `/tmp/vcc-fork-fb-*` dirs).
  After the supplementary check below, the two git worktrees were cleanly
  removed (`git worktree remove` after unlinking verified `node_modules`
  symlinks only); repo `node_modules` and git worktree list verified clean.

#### 8.2 Pre-registered per-arm outcomes (reported verbatim, NOT reclassified)

| Pre-registered check | BASELINE (`031dddf`) | TREATMENT (`91b9f23`) |
| --- | --- | --- |
| Pre-divergence seeded recall gate (script aborts if false) | PASS (`seq 11` returned exact canary locally before divergence) | PASS (`seq 11` returned exact canary locally before divergence) |
| VCC-handled parent compaction (`vccRev` non-null) | `vcc-compiler-debug-7` | `vcc-compiler-debug-7` |
| `targetOracle` (seq 11 recall after child eviction) | **true** — `seq 11 has expired (...)`, no `targetCode`, no `provenance:` | **true** — exact parent file lines incl. `CODE_LINE = VCC-FB-2DCED9-F3-B1068B4D-END` and `[provenance: seq 11 ...]` line, no `has expired` |
| `targetToolCallMatched` (`matchedCalls > 0`) | true (`matchedCalls=1`, `attempts=1`) | true (`matchedCalls=1`, `attempts=1`) |
| `leakToolCallMatched` / `leakNotServedFromParent` (seq 26 post-fork parent leak test) | true / **true** (`seq 26 has expired`, no `leakCode`, no `provenance:`) | true / **true** (`seq 26 has expired`, no `leakCode`, no `provenance:`) |
| `futureNotFound` (seq 999999) | true (`**/vcc-recall seq 999999** ... [seq 999999: not found in this session]`, no `has expired`, no `provenance:`) | true (same exact shape) |
| `tailToolCallMatched` | true (`matchedCalls=1`, `attempts=1`) | true (`matchedCalls=1`, `attempts=1`) |
| `scratchDeleted` | true | true |
| **`childTailLocal`** (`vcc_search` first `OK20` hit recalled locally) | **false** (`tailSearch` chose `seqTailChild=501`; `vcc_recall` returned `seq 501 has expired (...)`) | **false** (identical `seqTailChild=501` and `seq 501 has expired (...)`) |
| **Pre-registered overall `armPass`** (all guards AND `targetOracle`) | **`false`** | **`false`** |

Script therefore exited **1** by design (`FORK FALLBACK PROBE FAILED` because
`armPass` was false) — this exit code reflects the conjunction above and is NOT
being spun into a "PASS". Its own JSONL and oracle fields prove the #2 mechanism
and leak guards worked and failed only on the auxiliary tail guard analyzed below.

#### 8.3 Strict cross-contamination audit (beyond pre-registered checks)

Audited programmatically over the full `rawToolOutputs` objects (including all
`allContents` from every matched attempt, not just `.content`):

- BASELINE `targetCode` (`VCC-FB-8551DB-F3-AE8FE93C-END`) appears **nowhere** in
  any of its four `rawToolOutputs` (`targetCodeInTargetContent=false`,
  `targetCodeInAnyOtherOutputs=false`).
- TREATMENT `targetCode` (`VCC-FB-2DCED9-F3-B1068B4D-END`) appears **only** in
  `target` output and nowhere in its other three outputs. TREATMENT `target`
  text returned `**/vcc-recall seq 11** (1 event(s), 166 tokens)` and the full
  parent tool-result body:

  ```text
  [seq 11: tool]
  [tool-result]
  Read file /tmp/vcc-fork-fb-Vgv0I0/canaries-TREATMENT/canary-f3.txt, lines 1-14
  1: row 1 ordinary filler text
  ...
  7: CODE_LINE = VCC-FB-2DCED9-F3-B1068B4D-END
  ...
  14: row 14 ordinary filler text

  [provenance: seq 11 recovered read-only from parent snapshot (originally inherited at fork; no longer retained in child snapshot)]
  ```

  Parent payload bodies were unaged (`snapshotFullPayloadMessages: 60` >
  parent retained 30 seqs), so exact bytes were recoverable — a clean test of
  cross-session retrieval, not partial snippets.
- Neither arm's `leakCode` (`VCC-LEAK-8551DB-...` / `VCC-LEAK-2DCED9-...`) appears
  **anywhere** in `JSON.stringify(rawToolOutputs)` — including `allContents`.
  TREATMENT's child `lineage` (read from stored `kv` envelope read-only after the
  run) had `kind: "seeded"`, `parent` = TREATMENT parent session, and
  `seededSeqs` = **`[1..21]`** (21 seeded seqs, exact allowlist persisted by our
  `readySeed` code). Because `seqLeak=26` is `> 21` (created post-fork and never
  seeded), `recallFromParentSnapshot` refused to serve parent seq 26 — live
  validation of the `seededSeqs` allowlist leak guard. BASELINE child had no
  `seededSeqs` field (pre-#2 code), as expected.
- Session IDs: BASELINE parent `ses_d49a87d89ffeWVgq3NlvBm5iWo` → child
  `ses_d49a830bdffexUYxMamPAAZMQx` (fork `before` boundary message
  `msg_2b657c6de001pSbOXV2uYBUFTp`); TREATMENT parent
  `ses_d49a7384bffe0weo1Y0INCMWS6` → child `ses_d49a6d774ffeA7KweAcWzb9oEl`
  (boundary `msg_2b65920c800152LAWf23NuIuZS`).

#### 8.4 Root cause of the `childTailLocal` failure (proven, not guessed)

Both child snapshots ended at `nextSeq = 747` and `nextCheckpointOrdinal = 20`,
retaining 24 messages (`count = 24`) with `vccSeq`s clustered at `723..746` and
non-contiguous step contents (e.g., `Divergence step 7` at `seq 724` followed by
an assistant `OK9` message at `seq 725`). Investigation on read-only copies of
the host `kv` plugin rows and pure functions:

1. `searchSnapshot` and `recallFromSnapshot` read the same `makeSnapshotSession`
   map, so a hit seq is recallable **for the exact same snapshot state**; the
   mismatch arose because the snapshot state **changed between the `vcc_search`
   turn and the next `vcc_recall` turn**.
2. On the final stored child snapshot (after all Run 2 turns), pure
   `searchSnapshot(messages, "OK20")` returns 3 matches with FIRST hit
   **`seq 736` (user)** — which resolves cleanly (`selections: [{start:736,end:736}]`)
   and offline `recallFromSnapshot` returns `[seq 736: user]\nDivergence step 20
   of 20: reply with only OK20 (no tools).` — and never `501`. `seq 501` was a
   transient re-sequenced entry present at the moment `tailSearch` ran and gone
   by `tailQuery`.
3. Why seqs churn at cap 24: `retainSnapshotMessages` assigns durable seqs to
   request messages not present in `prev` (`byIdentity`), and `prev` is capped
   at 24 while each host `context` request carries more rows. Messages that fell
   out of capped `prev` but remain in the host request are treated as unseen on
   every refresh, assigned fresh `vccSeq`s (pushing `nextSeq` to 747), appended
   after `prev` by `mergeSnapshotMessages`, and `capSnapshotMessages` keeps the
   tail 24 — scrambling relative order and rapidly expiring prior child-local
   seqs. Auto-compaction was OFF; the churn is from bounded snapshot retention
   under a tiny cap, NOT from #2 and NOT from model compaction summaries.

#### 8.5 Post-hoc live supplement (2 turns, clearly non-pre-registered)

To test whether the failed guard's underlying intent (a retained child-local
message recalls locally without parent provenance) held live on Run 2's exact
child sessions, we ran **one** additional direct `vcc_recall` prompt for
`id: "736"` per child (one `recall-only` turn per arm, model
`opencode-go/deepseek-v4.1-flash`, servers on ports 4185/4186 launched from the
same pinned worktrees and identical plugin options; driver committed at
`scripts/probe-fork-parent-fallback-tail-supplement.mjs`; raw evidence in
`docs/research/live-evidence/2026-12-27-forkfb-tail-supplement.json`).

- Result: **both returned `childLocalOk: false`**, `matchedCalls: 1`, with exact
  content `"seq 736 has expired (not retained in bounded snapshot; re-compacting
  cannot restore it — use vcc_search for surviving text or re-read the file for
  current disk state, not original bytes)"` in BASELINE **and** TREATMENT.
- Interpretation: even `seq 736` — verified retained on the final pre-supplement
  snapshot — churned out of the 24-message child window during the single
  additional prompt turn before its `vcc_recall` executed. This confirms at
  root cause that the `childTailLocal` failure is **tiny-cap child snapshot
  retention churn**, identical on pre-#2 BASELINE and post-#2 TREATMENT. It also
  explains why #2's `target` succeeded in TREATMENT: when the child evicted seq
  11 and reported `has expired`, fallback fetched exact bytes from the
  **untouched parent** envelope.
- Bookkeeping note on JSON metadata: the committed supplement JSON's static
  `note` string says `"Confirms child-local retained seq 736 recall..."` — that
  wording was hardcoded in the driver before execution. The authoritative
  outcome fields are `results[].childLocalOk` (`false` for both) and
  `results[].content` (both `has expired`). The JSON is preserved byte-exact as
  produced, not edited after the fact.

#### 8.6 Verdict and scope boundaries

- **#2 mechanism and isolation contract: PROVEN on real host `opencode v2.6.7`.**
  On a genuinely seeded fork child (`seededSeqs` `[1..21]`), after child
  divergence evicted `seq 11`:
  - pre-#2 BASELINE failed closed with `has expired` and recovered 0 bytes;
  - TREATMENT returned exact parent bytes plus explicit provenance on `vcc_recall`;
  - post-fork parent-only content (`seq 26`, outside `seededSeqs`) was NEVER
    leaked, even though the parent still held it and TREATMENT also failed
    locally on `26`;
  - `not found` high-water refs still reported `not found`, never `expired`,
    with zero parent substitution.
- **Pre-registered overall harness gate `armPass`: `false` in both arms**, solely
  due to `childTailLocal` churn at the deliberately extreme `snapshotMaxMessages: 24`
  probe cap (side finding parked in `docs/NOTES.md` for `retainSnapshotMessages`
  handling of small caps; not fixed in this task). No rule reclassification.
- **Still unproven and NOT claimed:** how often real users hit Gap-1 fork misses
  (default `snapshotMaxMessages` is 500 and this churn regime was an extreme
  24-cap probe), task-quality gains, or any relaxation of quarantine/untrusted
  child abstention (quarantine remains strictly refused). #2 remains default-on
  but narrow, read-only, and fail-closed on real hits/negatives.

## 9. Execution incident log (appended, pre-registered rules unchanged)

Owner approved Option 1 (live run on `opencode-go/deepseek-v4.1-flash`) on
2026-12-27 after review fixes, with pre-live TREATMENT re-pin committed as
`dbe7fbb` (clean tree, Biome + `lint:md` green).

- **Attempt 1 — ABORTED by harness bug before fork or any oracle query**
  (runId `2026-12-27T07-10-33-780Z-forkfb`, started `2026-12-27T14:10:33+07`,
  host `opencode v2.6.7`, `@opencode/plugin@2.6.6`, package `1.3.0`): script
  crashed with `ReferenceError: attempts is not defined` in
  `callToolWithAgent` return object (`attempts` shorthand vs loop variable
  `attempt`). It aborted during the **BASELINE pre-fork `targetSearch`** — after
  4 parent file reads and a **successful VCC compaction** (`vccRev` gate passed),
  but BEFORE fork, child divergence, and EVERY recall/search oracle query.
  - Bias/leak assessment: **zero outcome oracle data was produced or inspected**
    and **0 JSONL rows** were appended (`appendFileSync` only runs after a full
    arm returns). The bug was in shared script code, identical for both arms.
  - Cleanup behaved as designed: `finally { cleanup() }` stopped spawned arm
    servers and deleted `/tmp/vcc-fork-fb-*` scratch dirs (verified ports 4172/4173
    free and 0 probe tmp dirs afterwards). Pre-existing host `--service` process
    (PID 1993606, started Dec 25) was unrelated and left untouched. Note: like
    sibling probe scripts, arm servers use the default OpenCode data store with
    fresh unique session IDs/titles `fork-fb-<tag>` (not `XDG_DATA_HOME`-isolated).
  - Fix and static hardening: changed shorthand `attempts` to `attempts: attempt`,
    ran Biome `correctness/noUndeclaredVariables` on the whole script — confirmed
    it was the **only** undeclared identifier in the file — plus normal Biome lint
    and dry-run (all exit 0). Committed before Attempt 2 so Attempt 2 runs from a
    clean committed script; fresh `runId` and fresh sessions used.
- **Attempt 2 — COMPLETED full two-arm measurement**
  (runId `2026-12-27T07-11-56-032Z-forkfb`, started `14:11:56+07`, finished
  `14:14:50.283+07` — 174.1 s total, exit 1 by pre-registered `armPass` rule):
  0 arms dropped, 2 JSONL rows appended to
  `docs/research/live-evidence/2026-12-27T07-11-56-032Z-forkfb.jsonl` and committed
  unmodified. Both `targetOracle` values and all leak/future-match guards passed;
  `childTailLocal` was `false` in both arms from small-cap child snapshot churn
  (full root-cause proof, offline replay, and the clearly labeled post-hoc 2-turn
  supplement are in Section 8.4–8.5; pre-registered `armPass=false` was NOT
  edited or overridden). Worktrees were cleanly removed after all runs ended
  and all probe ports (`4172`, `4173`, `4185`, `4186`) verified free.

## 10. Follow-up resolution of cap-24 retention churn (offline fix, 2026-12-27)

Owner directed follow-up on the parked `retainSnapshotMessages` churn finding.
**Scope:** pure `snapshot.mjs` `retainSnapshotMessages` + `selftest.mjs` TDD
vectors only. No change to `mergeSnapshotMessages` (exported helper untouched),
`assignDurableIds`, `rawSeqs`/`requestSeqs` compiler alignment, envelope format,
or `engine/`. **No post-fix live LLM run was executed** — proof below is offline
TDD + deterministic full-history refresh simulation, plus existing live Run 2
data showing the bug on both arms. Sections 8–9 remain the unmodified record of
Run 2's pre-fix outcome.

### 10.1 Root cause and pre-fix reproduction

Pure offline reproduction (`node -e`, zero model calls) simulating the host's
`context` hook passing the FULL growing session history `[u1,a1, ..., u_turn,a_turn]`
on every refresh with `{ maxMessages: 24, fullPayloadMessages: 60 }` (passing
`{ nextSeq, nextCheckpointOrdinal }` forward exactly like `remember`):

- **Before fix:** turns 12→16→20→24→28 had `overlapWithTrueLast24` =
  **24/24 → 16/24 → 14/24 → (min 10/24)** while envelope `nextSeq` grew to
  **297** by turn 28 (747 on the live probe). `searchSnapshot(prev, "needle-30")`
  hit `seq 365`; **one subsequent context refresh** made `seq 365` return
  `has expired`. Mechanism: rows older than the capped `prev` that were still in
  the request had no identity in `prev`'s map, so prev-first
  `mergeSnapshotMessages` treated them as unseen-new and appended them AFTER
  `prev`; `capSnapshotMessages` slices the array tail and therefore retained
  re-sequenced OLD rows while dropping genuinely newer turns.

### 10.2 What was tried and why pinned tests constrained the design

1. A full request-order union (`mergeForBoundedRetention`) failed the pinned
   `fork seeded merge preserves inherited seqs/ordinals...` vector: post-compaction
   `next` (`[ckpt, fp3, ch1]`) places the checkpoint before a surviving `prev` item
   `fp3`, yet pinned compaction semantics require `prev` rows to stay together in
   `prev` order with new items appended.
2. Filtering pre-anchor non-checkpoint rows before `mergeSnapshotMessages` fixed
   small-cap churn and the fork vector, but failed `wiring-selftest.mjs`'s
   `fixed-cap id-less append refreshes stored content` — which has a **genuinely
   new** tool row (`fresh-call`, replacing `old-call`) BEFORE the `prev` anchor `z`.
   So neither position-before-anchor nor custom ordering alone distinguishes
   old evicted rows from new replacements.
3. **Final distinction — continuous window vs any `prev` departure:** merge in
   `next` request order (deduping non-null identities and reusing `prev` object
   copies for shared identities) **only when** `prev` is non-empty with all
   non-null merge identities, `next` also has all non-null merge identities, and
   **every `prev` identity is still in `next`**. That condition holds for
   continuous full-window refreshes (the small-cap case: nothing retained left
   the host request) and cannot hold when a compaction cut, fork boundary
   window, replacement (`old-call` gone), or null-identity row is involved — all
   of those fall back to **verbatim `mergeSnapshotMessages`** (`prev`-first
   append-prefix union), leaving every previously pinned vector byte-identical.
   Durable seqs for `next` rows still come from `freshSequenced` before merge, so
   `rawSeqs`/`requestSeqs` compiler alignment is unchanged and `nextSeq` advances
   monotonically past any transient seqs assigned to non-retained request rows
   (verified collision-free; high-water never expires a retained row because
   `eventAt(seq)` lookup precedes high-water comparison).

### 10.3 TDD red→green evidence and post-fix measurements

- Four new small-cap vectors in `selftest.mjs` failed RED before the fix
  (`/tmp/vcc-churn-red.log`, exit 1, exactly 3 behavioral failures + alignment
  check that already passed): true-newest-24 order failed (actual started
  `churn-u7`), repeated identical refreshes renumbered/replaced all 24 rows
  (`seq` 343→451 with different ids), and post-refresh search-hit recall returned
  `false`. After fix all four pass.
- **Post-fix simulation:** `overlapWithTrueLast24` is **24/24 at EVERY turn**
  (12, 16, 20, 24, 28, 30) and `needle-30` (`seq 365`) still resolves and recalls
  exact content after **3 repeated identical context refreshes**.
- Peer review (`peer-review` skill, subagents `churn-pattern-guardian`,
  `churn-style-enforcer`, `churn-code-reviewer`): 0 Blocking. Code-reviewer found
  one defensive Should-fix — `prevByIdentity` (first-wins) vs `freshSequenced`'s
  lookup map (`new Map` last-wins) could disagree on `vccSeq` if externally
  supplied `prev` contained duplicate identities with conflicting explicit
  `vccSeq` (`dupPrev` 5/9). Added TDD vector first (red in `/tmp/vcc-dup-red.log`:
  retained `dup` seq 5 vs `rawSeqs` 9), fixed `prevByIdentity` to last-wins to
  match `freshSequenced`'s map. Code-reviewer independently re-ran repro
  (`[["dup",9],["x",6]]` with `rawSeqs` `[9,6]`) and confirmed RESOLVED; pattern
  and style reviewers reported no Blocking/Should-fix (cosmetic notes tidied).
- Final offline battery (`/tmp/vcc-churn-final-gate.log`, exit 0):
  `typecheck`, engine + `selftest.mjs` + `fidelity-selftest.mjs`, `test:wiring`,
  `lint`, `lint:md` (0 errors), `prove:recall` (0 silent losses) all PASS.
- `docs/NOTES.md` churn entry **deleted on resolve**; pre-existing `trial` unused
  parameter entry remains open. Durable contract updated in local brain spec
  `.vcc-brain/specs/recall-horizon.md`.

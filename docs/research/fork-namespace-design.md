# Session forks, transfers and the VCC snapshot seq namespace (proposed design)

**Status: implemented** (2026-12-20, package 0.9.3 tree), including the
follow-up latest-boundary proof: default latest-row forks seed when the
parent's final idle row is absent from the parent snapshot but host active
context proves it is newest and postdates the snapshot write; the seed is
then restricted to entries proven on the active branch (direct active
message/tool-result ids plus active-checkpoint pointer targets), with the
full parent high-water preserved. Otherwise (or when no active entries are
proven) the seed falls closed to quarantine. Investigation of the
`docs/NOTES.md` parked finding "session fork/revert renumbering vs stored
`(seq N)` pointers and the per-session snapshot key", now resolved by the
seed-plus-quarantine implementation below; `/vcc-compaction off`
inheritance now follows fork edges (`info.fork.sessionID`) too.

Bases: OpenCode host **2.6.5** (local clone `~/opencode`, commit
`aa5711e89bdb`); `opencode-vcc-compaction` **0.9.3** (commit `65383b5`).
Host line refs are to that clone; product line refs are to this repo.

## Verdict

1. **Confirmed, narrow hazard.** A fork taken after at least one VCC
   compaction inherits checkpoint text whose `(seq N)` / `result N` /
   `checkpoint N` pointers live in the parent's durable-seq namespace,
   but the child starts with an empty plugin snapshot key and numbers
   from 1. Pointers then resolve to *different* messages (silent wrong
   recall), or to nothing depending on counts. `checkpoint N` collides
   the same way once the child compacts again.
2. **Same class of problem for session transfer/import**: a destination
   instance starts with no snapshot for the imported session ID while
   the imported compaction rows still carry the source's pointer text.
3. **Revert is not an aliasing problem.** Host revert commit deletes
   rows at/after the boundary; our snapshot is append-only by message
   identity and never renumbers. Reverted messages stay searchable and
   recallable until retention evicts them (existing behavior; listed as
   a separate observation, not changed here).
4. **Proposed fix: namespace seeding.** On the child's first snapshot
   write, read `info.fork`, read the parent's snapshot, trim it to the
   fork boundary, and seed the child's `retainSnapshotMessages` call
   with the trimmed entries plus the parent's high-water counters.
   Inherited pointers keep resolving to the same content; the child's
   new entries start above the parent's high-water mark. No engine,
   checkpoint-marker, host-API, or stored-seq change.
5. **Latest-row fork follow-up.** Default `Session.fork` without `before`
   picks the parent's final idle row, which a request-time snapshot
   has not observed. When the exact boundary id is absent, read the
   parent's active context (`ctx.session.context`) and accept a seed only
   if that boundary id is the newest active row and the parent snapshot
   `writtenAt` is strictly older than the boundary row's created time.
   Collect active-context message ids and content-part ids, then keep only
   parent snapshot entries proven active (direct ids/tool-result ids, plus
   exact compiler-emitted pointer targets of active checkpoint entries;
   numeric-range gaps are never expanded) while keeping the full parent
   high-water; otherwise quarantine.
6. **Fallback: quarantine reservation.** If seeding cannot be proven
   (missing/invalid parent data, boundary not locatable, import,
   storage loss, future host change), scan the first observed request
   for a recognized VCC checkpoint carrying numbered pointers. Reserve
   the child's counters above the largest inherited reference so old
   pointers fail closed as expired while the child's own new numbering
   works. If the marker is recognizable but references cannot be
   bounded safely, persist a numbered-recall refusal flag; search works.
7. **Future-safe verdict: yes in the safety sense, best-effort in the
   fidelity sense.** Seed accuracy depends on the documented public
   `Session.Info.fork` shape; corruption prevention does not. Any host
   change that breaks seeding drops old references to explicit
   expired/refused errors via the marker fallback. The invariant is
   "an inherited pointer never aliases new content", not "host behavior
   never changes".
8. **Effort**: about half a day including pure tests and wiring vectors
   (~150–250 lines across `index.ts`, `snapshot.mjs`, tests, docs). No
   new dependency.

## 1. Our current contract (what must stay true)

- Snapshot key is **per session ID**: `SNAPSHOT_KEY_PREFIX` =
  `"vcc-snapshot/"` (`snapshot.mjs:69`), written from `remember`
  (`index.ts:448`). Cold path reads only that session's key for ordinary
  sessions; fork lineage adds a parent-key read below.
- Durable seqs (`vccSeq`) are assigned once per stored message identity
  by `retainSnapshotMessages` (`snapshot.mjs:671`), merged by identity
  (`mergeSnapshotMessages`; `snapshotMergeIdentity`
  `snapshot.mjs:230-247`: host `message.id` → tool-result part ids →
  checkpoint content), capped newest-wins, never renumbered. Each
  snapshot envelope carries `nextSeq` and `nextCheckpointOrdinal`
  high-water marks.
- Pointer shapes frozen into checkpoint text:
  - `seq N` (`engine/compile.mjs:540-541`), including cut/excerpt
    markers like `[seq N: TAIL CUT — recall]` and
    `...(elided from seq N)`.
  - `(seq N -> result M)` for a tool result not occupying an entry
    (`engine/compile.mjs:793`; adapter keeps the result seq in
    `native.messages`/snapshot).
  - `[checkpoint N]` when a prior checkpoint entry is dropped under cap
    (`engine/compile.mjs:1240-1250`), resolved by durable checkpoint
    ordinal in `resolveRecallSelections` (`snapshot.mjs:787`).
- Checkpoint text is persisted by the host inside the compaction row's
  summary/metadata and inside `native.messages`. The adapter's native
  window is `[synthetic checkpoint message, ...keep-tail request
  messages]` (`adapter.mjs:693-704`); the synthetic message id is
  `vcc-checkpoint-<sha256(checkpoint)>` (`adapter.mjs:700`). Request
  messages carry host row ids where the host projects them
  (`packages/core/src/session/runner/to-llm-message.ts:384,394,426`),
  and the snapshot keeps them (`cleanMessage` `snapshot.mjs:122-160`).
- `/vcc-recall`/tool resolves references against the stored snapshot
  and `meta.nextSeq`/`nextCheckpointOrdinal` (`resolveRecallSelections`
  `snapshot.mjs:787`; `makeSnapshotSession` `snapshot.mjs:1419`).
  A seq below `nextSeq` that has no event is reported **expired**; an
  ordinal at/below the observed high-water but absent is **expired**.
- `/vcc-search` and `/vcc-status` operate on the same snapshot.

## 2. What the host actually does (verified in 2.6.5)

### 2.1 Fork (`Session.fork`, `projectFork`)

- `Session.fork` (`packages/core/src/session.ts:380-430`) picks the
  boundary: with `before`, that exact row or `MessageNotFoundError`;
  without `before`, the latest row (`through`), or `ForkEmptyError`.
  It creates a new `sessionID`, publishes `SessionEvent.Forked`, waits
  for projection, fetches the child, then triggers the plugin's
  `session`/`fork` hook with **only `{ sessionID }` (the child)** after
  projection (`session.ts:415-426`; payload type
  `packages/plugin/src/effect/session.ts:224`). Host hook failures are
  caught and logged; fork still succeeds.
- `projectFork` (`packages/core/src/session/projector.ts:142-356`)
  inserts the child row with `parent_id: null`,
  `fork_session_id: parent`, `fork_boundary: boundary`
  (`:186-190`). Therefore `info.parentID` is unset on forks and the
  parent link is only `info.fork = { sessionID: parentID, boundary }`
  (`packages/core/src/session/info.ts:18-24`; schema
  `packages/schema/src/session.ts:35-38`; boundary schema
  `packages/schema/src/session-fork.ts`). `ctx.session.get` is the
  plugin accessor (already used at `index.ts:201-210` for switch
  inheritance).
- Parent rows at/before the boundary are copied in batches
  (`<` for `before`, `<=` for `through`), each copy:
  - gets **retained host `seq`** (`seq: row.seq`, `:251`),
  - gets a **new message `id`** `forkedID(seq) =
    <ForkedEventID>_<seq>` (`:220`, `:248`),
  - keeps `data`; compaction rows have `metadata.keepID` remapped to
    the forked id and subagents/background lists stripped (`:262-279`),
  - copies assistant part rows under the mapped ids.
  Host sequence reservation covers the copied max seq (`:340`).
- Crucially for us: `native.messages` JSON inside the copied compaction
  row is **copied verbatim**; embedded message ids are not rewritten.
  In the child's first replayed request, the synthetic checkpoint
  message keeps `vcc-checkpoint-<sha>`, keep-tail messages keep the
  parent request ids, while ordinary copied rows appear under
  `forkedID(...)`. Row-level host seqs are not used by our snapshot
  (our `vccSeq` is our own numbering).
- Forking a fork rewrites all copied rows again under the new child's
  Forked event id. The immediate parent link is the only lineage
  recorded.

### 2.2 Session transfer / import

- `SessionTransfer.export` returns `{ info, messages }`.
  `SessionTransfer.import` (`packages/core/src/session/transfer.ts:74`)
  creates the destination session with the exported `info.id`, rewrites
  row host seq `index + 1` (`transfer.ts:110`), preserves message ids,
  and carries `fork_session_id`/`fork_boundary` from exported
  `info.fork` (`:173-174`). It does not copy plugin storage, so in the
  destination `vcc-snapshot/<id>` is empty while compaction rows still
  carry pointer text. The inherited `info.fork` may point to a parent
  that does not exist in the destination.

### 2.3 Revert

- Revert commit deletes host rows with `seq >= boundary.seq`
  (`projector.ts:1196-1215`). Nothing renumbers our snapshot (separate
  kv key), so no pointer aliasing occurs. Our append-only snapshot
  keeps reverted messages until retention drops them; that is existing
  behavior and outside this proposal.

### 2.4 Consequence

| Item | On fork child | Effect on our snapshot |
|---|---|---|
| Session key | new `sessionID` | `vcc-snapshot/<child>` empty |
| Host row seq | retained from parent | not used by us |
| Ordinary message id | `forkedID(seq)` | new snapshot identity if observed |
| Compaction row data | copied; `keepID` remapped | `native.messages` and summary text preserved |
| Native-window embedded ids | unchanged | stable checkpoint id / keep-tail ids can match parent snapshot during seed |
| `info.fork` | parent id + boundary | only lineage fact exposed to plugin; boundary message id refers to the **immediate parent's** ids |
| Fork hook payload | `{ sessionID: child }` | hook has no parent/boundary; `session.get` supplies it |

## 3. Failure walkthrough (before the fix)

Suppose parent `P` compacted: its snapshot retained prefix seqs 1..N and
checkpoint text references, say, `(seq 12)`, `(seq 12 -> result 13)`,
and `[checkpoint 2]`. The parent snapshot key holds those entries; the
host persisted the checkpoint text in `P`'s compaction row.

Now fork `P` at latest into `C`:

1. `C` has no snapshot key. First context request replays the copied
   native window: synthetic checkpoint message, keep-tail messages, then
   copied post-compaction rows (new `forkedID`s), then new child turn.
2. `remember` sees no previous snapshot and calls
   `retainSnapshotMessages(undefined, messages, ...)`; `nextSeq` starts
   at 1. The checkpoint message and window messages receive fresh seqs
   1..k; copied rows continue k+1...
3. Inherited checkpoint text still says `(seq 12)` / `result 13` /
   `[checkpoint 2]`. `seq 12` now hits whichever child message happens
   to be 12th (wrong content) or expires if fewer than 12 events exist.
   `result 13` resolves against a wrong seq/event kind. `checkpoint 2`
   is not present yet; after `C` compacts twice, child checkpoint 2 has
   different content and the inherited reference resolves to it.
4. A fork before `P`'s first VCC compaction is unaffected: no VCC
   pointer text exists in the inherited history. Only forks whose
   copied history contains compiled pointer text are exposed.

The namespace is keyed to `sessionID`, so the fix must move/seed the
namespace, not renumber stored entries (renumbering would strand all
existing checkpoint text in the same session and break the append-only
never-renumber invariant).

## 4. Proposed design

### 4.1 Invariants

- **No alias:** an inherited pointer must resolve to the same content
  it meant in the parent, or fail closed (expired/refused). Never to a
  different child message.
- **Append-only namespace preserved:** never rewrite existing snapshot
  `vccSeq`/ordinal values; no renumbering in-session.
- **No format/engine edits:** checkpoint marker/text unchanged;
  `engine/` untouched; snapshot envelope keeps its v1 fields and gains
  additive internal lineage metadata: `{ kind: "root", namespace }` for
  fresh roots, `{ kind: "seeded", namespace, parent, boundary }` for
  seeded forks, and opaque state for quarantine/refusal/untrusted cold
  starts. The namespace token rides in the synthetic checkpoint message's
  AI `native` metadata under `opencode-vcc-compaction.namespace` (host
  replay preserves native fields and projects them to hook-shape
  `providerMetadata`), so fork/transfer carries the child's origin proof
  without changing checkpoint text. A diagnostic copy may appear in
  compaction row metadata (`vccNamespace`) but is not relied on because
  the host does not project row metadata onto the synthetic window id;
  unknown fields are ignored by existing readers.
- **Degrade, don't guess:** any failed precondition goes to the
  quarantine fallback; snapshot operations keep their existing
  warn-and-continue posture.

### 4.2 Primary: seed child from trimmed parent snapshot

Runs only inside `remember`'s cold path (`cached === undefined`, no
stored snapshot). Read-failure and malformed-store skip semantics stay
exactly as today (`index.ts:466-517`): never overwrite an unreadable
store.

1. **Detect lineage.** Call `ctx.session.get({ sessionID })` once.
   Validate `info.fork` strictly: object with non-empty string
   `sessionID` and `boundary` `{ type: "before"|"through", messageID:
   non-empty string }`. Any error, missing, or unexpected shape →
   quarantine (§4.3). This lookup runs once on any genuinely absent
   cold snapshot (the same cold path for a new session or a fork
   child); there is no warm-path cost and a ready stored snapshot uses
   no lookup at all.
2. **Read and validate parent.** `readStored` reads
   `SNAPSHOT_KEY_PREFIX + fork.sessionID`. Missing, read-failed, malformed,
   legacy (no durable numeric seqs), or empty → quarantine. The parent
   snapshot's `lineage` must also be trustworthy: `{ kind: "root" }` or
   `{ kind: "seeded" }` with a non-empty `namespace` token; any absent
   lineage (pre-provenance), quarantined/untrusted kind, or malformed
   token is not seeded → quarantine. If the child's inherited request
   messages carry `providerMetadata["opencode-vcc-compaction"].namespace`
   from a replayed native checkpoint, that token must equal the parent
   snapshot's `namespace`; mismatch, conflict, or a checkpoint present
   without any token (legacy timestamp/pre-provenance) → no seed.
   Compaction-row `metadata` is not projected onto the synthetic window
   id in the host, so only the native-message channel counts. A parent
   already marked `numberedRecall: false` propagates seeded refusal. A
   same-session parent can have been updated after the fork: that is
   fine, trimming handles it.
3. **Locate boundary in parent snapshot.** Find the entry whose
   `message.id === boundary.messageID`. It must exist uniquely. Parent
   snapshot contains request messages with host row ids (kept by
   `cleanMessage`). If the boundary row never appeared in a parent
   context hook (e.g. the default latest-row fork's final `idle` row, a
   compaction row itself, a system row we drop, or an older message
   already evicted by the parent's 50-message cap), attempt the
   latest-boundary proof before quarantining:
   - Read the parent's active context via `ctx.session.context`
     (lazy, cold fork path only; lookup failures or missing API fall
     closed).
   - Require the active context's last row to have `id ===
     boundary.messageID`.
   - Require the parent snapshot `writtenAt` to be strictly older than
     that row's `time.created` (accepting Effect's decoded DateTime
     `epochMilliseconds` or numeric millis). Strict ordering keeps a
     snapshot that observed or retained post-boundary/reverted-future
     writes out of the seed.
   - Collect the active context's message ids (top-level rows and
     compaction native-window messages) and content-part ids (tool
     results/calls). Restrict the parent snapshot to entries proven on
     the active branch: direct message-id matches, id-less tool-result
     entries whose part ids are all active, and exact compiler-emitted
     pointer targets (`(seq N)`, `(seq N -> result M)`, explicit truncation/
     elision markers, `[checkpoint N]`/`[checkpoint @ seq N]`, single-entry
     elision markers) of included active checkpoint entries
     (`activeSeedMessages`). Bare prose words and numeric-range gaps
     (`seqs A-B`) never pull entries, so unreferenced reverted entries
     retained by the append-only snapshot are not seeded.
   - Re-run `planForkSeed` with `boundaryBeyondSnapshot: true` on an
     envelope carrying that proven subset and the full-parent high-water
     computed from the unfiltered envelope (`nextSeq`/`nextCheckpointOrdinal`
     stored or falling back to the full retained maxima). The retry keeps
     the subset unchanged (no re-trim) and cannot derive counters from the
     filtered subset, even when stored parent counters were missing or too
     low; no proven active entries means quarantine.
   - Otherwise quarantine. Other exceptions also quarantine: host stops
     projecting row ids into request messages, or duplicate ids.
4. **Trim by durable seq.** Let `cut = boundaryEntry.vccSeq` and take
   parent entries with `vccSeq < cut` for `before`, `<= cut` for
   `through`, preserving snapshot order. Using `vccSeq` (first-observed
   order) rather than trusting array layout makes trimming insensitive
   to union edge cases. Post-boundary parent entries (including any
   messages observed after the fork point, and any reverted-away
   remnants after the boundary) are excluded. For a
   `boundaryBeyondSnapshot` seed the supplied active-proven subset is kept
   unchanged.
5. **Parent high-water.** Read `nextSeq`/`nextCheckpointOrdinal` from
   the **full** parent envelope, not the trimmed subset; if missing
   (legacy) derive from the full parent entries and require > max seq /
   max ordinal. The child's new messages/checkpoints then start strictly
   above every parent-assigned number, so a parent high number can never
   be reused by the child even if the corresponding entry was trimmed.
6. **Seed merge.** Call
   `retainSnapshotMessages(trimmedParentMessages, requestMessages,
   bounds, { nextSeq: parentNextSeq, nextCheckpointOrdinal:
   parentNextOrdinal })`. Identity merge produces:
   - inherited entries keep their parent `vccSeq` / ordinal (all
     inherited `(seq N)`, `result N`, `[checkpoint N]` resolve to the
     same content, or fail closed expired if the parent had already
     evicted them);
   - entries observed identically in the child's first request
     (stable synthetic checkpoint id, keep-tail messages with unchanged
     embedded ids, tool results with matching call-part ids) dedupe
     into those parent entries;
   - copied post-compaction rows whose ids were rewritten to
     `forkedID(...)` are new identities and append with fresh seqs
     above parent high-water;
   - new child turns append above them.
   Write the child envelope normally under the lock.
7. **Known, accepted duplication.** Parent snapshot entries retained
   from before the boundary whose content also reappears in the child
   request under a `forkedID` become duplicate entries (one original
   with the parent seq, one child copy with a new seq). Search may
   return both; recall via inherited pointers hits the parent copy;
   new checkpoints point at whichever assigned seq the request copy
   got. Do not attempt content-order identity matching: it risks
   merging genuinely repeated operator prose.
8. **No ancestor walk in v1.** Fork-of-fork works when the immediate
   parent wrote a snapshot (its envelope already contains seeded parent
   entries). If the immediate parent never wrote one, stop and
   quarantine: each fork projection rewrites ids, so a grandparent
   snapshot's `message.id` values cannot be matched against the
   immediate parent's boundary id. Walking would need host rewrite maps
   and is not worth the complexity.
9. **Propagate a parent's numbered-recall refusal.** If the parent
   envelope's lineage carries `numberedRecall: false` (an unbounded
   quarantine), a seeded child keeps that flag (`kind: "seeded"`,
   `numberedRecall: false`). Its old unbounded references must stay
   refused rather than resolve against parent content just because the
   immediate parent now has a snapshot. A bounded quarantine lineage
   does not need propagation: its parent seqs are consistent, old
   below-base references stay expired, and child numbering starts above
   the parent high-water.

Optional envelope lineage metadata (additive, internal): e.g.
`lineage: { kind: "seeded", parent: fork.sessionID, boundary,
nextSeqAtSeed }` so `/vcc-status` can explain where numbering came from
and tests can assert the path. Readers that ignore it remain compatible;
no stored checkpoint/summary format changes.

### 4.3 Fallback: quarantine reservation / refusal

Applies whenever the primary cannot seed **and** the cold child request
contains inherited VCC checkpoint text (covers import, missing parent
key, boundary not found, storage loss, host API drift, future copy
operations). Also applies to seed-eligible forks whose preconditions
fail.

1. **Detect inherited marker in the first request.** Reuse existing
   recognition (`toNode`'s `compact-checkpoint` source / the frozen
   `[opencode-vcc-compaction ...]` header and checkpoint preamble).
   Scan only recognized checkpoint message text, not ordinary prose.
2. **No numbered references → fresh numbering from 1.** Fresh sessions
   and pre-compaction forks receive a new `{ kind: "root", namespace }`
   token and today's fresh numbering. Pointer-less checkpoints come from
   an external/recreated history with no trusted numbering provenance, so
   they receive `{ kind: "untrusted" }` (fresh numbering, still never
   seeded into a child) rather than a root token.
3. **Marker with bounded references → reserve counters.**
   - Scan compiled checkpoint text for the frozen pointer forms:
     `seq N` (including cut/elision markers and the tool-pointer `seq N
     -> result M`, where M is a seq), `seqs A-B` ranges, `result N`,
     and `checkpoint N` ordinal markers. Take the maximum referenced
     seq `S` and max ordinal `O`.
   - Bounds: every number must be <= 1,000,000,000 (practical
     reservation ceiling; far above any real session), the checkpoint
     text must be <= 1,024,000 characters, and every recognized
     checkpoint message must carry a header whose revision is in the
     explicit frozen allowlist (`vcc-compiler-debug-2` … `debug-7`,
     including literal `debug-7` even after `COMPILER_REV` advances).
     Out-of-bounds numbers make the child high-water unsafe to extend;
     a missing/unmatched header, an unlisted revision (including any
     non-`vcc-compiler-*` token), or header payloads are parsed
     linearly with `[` excluded so repeated prefixes cannot force
     quadratic rescans. Any of those goes to step 4 instead of guessing.
   - Call `retainSnapshotMessages([], requestMessages, bounds, {
     nextSeq: S + 1, nextCheckpointOrdinal: O + 1 })`. All fresh
     entries, including the inherited checkpoint message now residing
     in the child's history, start at or above those bases. Store
     additive lineage metadata (`kind: "quarantined", baseSeq,
     baseOrdinal`) in the envelope.
   - Every inherited reference (`N <= S` or ordinal `<= O`) is now
     below child high-water and absent → existing resolver reports
     **expired** (`snapshot.mjs:835`,
     `snapshot.mjs:860,881`); it can never resolve to new child content.
     The child's own later messages/compiled checkpoints reference
     numbers from the base upward and resolve normally. Old inherited
     checkpoint prose remains in history/snapshot but its old pointers
     stay dead (honest loss; content remains searchable if retained).
4. **Marker present but bounds unproven → numbered recall refused.**
   Persist additive lineage (`kind: "quarantined", numberedRecall:
   false`). Both slash and tool recall paths check it in
   `resolveRecallSelections` and refuse numbered reference types with
   an explicit message ("inherited history without a resolvable
   numbering lineage: numbered recall disabled — use `/vcc-search`").
   Search/status keep working, and `/vcc-status` prints the lineage
   disposition. This is the fail-closed backstop for unknown compiler
   revisions or unsafe reference numbers.
5. Note the fallback does not require knowing *how* the history was
   copied (fork/import/duplicate/storage wipe). That is what makes it
   future-safe against new host copy operations.

### 4.4 Interaction with `/vcc-compaction off` / fork hooks

- Not required for the fix. The optional eager path is a
  `ctx.session.hook("fork", ...)` that performs the same seed as soon
  as the host has projected the child (host triggers it post-projection
  at `session.ts:426`). It removes first-turn lookup latency and
  preserves parent storage immediately, but adds a hook registration
  and may write snapshots for forks that are never used. Lazy first-write
  detection (§4.2) is the default; the fork hook can be added later as
  an optimization without changing correctness. Both need the fallback.
- `/vcc-compaction off` inherits across fork edges: switch resolution
  walks `info.parentID` and falls back to `info.fork.sessionID` when
  `parentID` is absent, so forks (`parent_id: null`) and nested
  fork/subagent chains inherit the nearest explicit ancestor state.
  Own-key display in status/bare `/vcc-compaction` is unchanged.

## 5. Tests and verification (implemented)

Pure vectors in `selftest.mjs` (fail before / pass after):

- boundary trim: `before` vs `through`; boundary entry at first/last;
  parent entries beyond boundary excluded; missing/duplicate/legacy
  boundary falls to quarantine unless the caller proves
  `boundaryBeyondSnapshot` (then the supplied retained parent set is kept
  unchanged and missing `writtenAt` is rejected).
- active-branch seeding: direct active ids, id-less active tool-result
  ids, explicit compiler-emitted pointer closure (`(seq N)`,
  `(seq N -> result M)`, `[checkpoint N]`), and exclusion of reverted
  entries even when named by checkpoint prose or spanned by a
  `seqs A-B` gap; no active entries rejects the seed.
- seed merge: inherited seq lookup returns the same content; parent
  `(seq N)` and `result N` resolve; `[checkpoint N]` resolves;
  post-boundary parent entries are absent; child new messages start
  strictly above parent `nextSeq`; checkpoint ordinals continue above
  parent high-water; identical stable-id checkpoint/keep-tail entries
  dedupe; forked-id duplicates append (documented behavior).
- quarantine reservation: inherited `seq S` resolves expired (not
  wrong content), inherited `result`/`checkpoint` expired, child new
  messages resolve from `S+1`/`O+1`, new compile numbers from base.
- quarantine refusal: unknown compiler revision and oversized
  references set the flag; known revisions and reference ceilings pass;
  numbered resolution returns the refusal, search still works; status
  renders lineage disposition.
- high-water clamps reject counters below observed max and counters that
  overflow unsafe integers.
- no-marker fresh session and fork-metadata/absent-parent/no-marker paths
  omit `lineage` and keep fresh numbering.

Wiring vectors in `wiring-selftest.mjs`:

- fake `ctx.session.get` returning `{ fork: { sessionID, boundary } }`
  and a parent key under `vcc-snapshot/<parent>` seeds child on first
  remember.
- `session.get` error / absent fork / parent key read failure →
  quarantine path, write is not skipped as "unreadable previous store"
  (seed absence is defined, not a store corruption).
- import-like case: no fork info, child request starts with our
  checkpoint text containing pointers → quarantine.
- warm child writes never call `session.get` again.
- partial-boundary fork trims the parent tail but child numbering stays
  above the full parent high-water.
- latest-row fork with a boundary absent from the parent snapshot seeds
  the active-proven subset when fake active context returns that boundary
  as newest and the parent snapshot write predates its `time.created`;
  inherited parent pointers still resolve. A data-wrapper/numeric-time
  variant excludes a retained reverted-branch entry and keeps full parent
  nextSeq/checkpoint-ordinal high-water even when stored parent counters
  are too low. Parent-advanced, not-older timestamp, context-error, and
  missing-context-method cases quarantine rather than skip the write.
- no-marker fresh session and fork metadata/absent parent/no-marker keep
  no `lineage` key and fresh numbering.
- existing suite plus `npm run typecheck`, `npm run lint`,
  `npm run test`, `npm run test:wiring`, `npm run lint:md`.

- Live check (2026-12-20, explicit approval + explicit `--model`): real
  fork from a compacted session, inherited seq/result recall, and a new
  child turn; see §8 and `fork-namespace-live-verdict.md`.

## 6. Robustness and future safety

### 6.1 Dependency split

| Dependency | Public/stable? | If it breaks | Safety outcome |
|---|---|---|---|
| `Session.Info.fork = { sessionID, boundary }` via `ctx.session.get` | Public schema (`packages/schema/src/session.ts:35-38`) | Seed skipped → fallback marker scan | Old refs expire/refuse, never alias |
| Parent request message ids match fork boundary `messageID` | Host projection detail (`to-llm-message.ts`) | Boundary missing → latest-context proof or quarantine | Old refs expire; no alias |
| Parent active context (`ctx.session.context`) + snapshot `writtenAt < boundary.time.created` | Public session schedule + Effect DateTime encoding (numeric or `epochMilliseconds`) | Proof unavailable/false → quarantine | Old refs expire; no alias/future-branch seed |
| Active-branch membership from parent active context ids/parts + active checkpoint pointer closure | Host public context/native-window shape + frozen pointer forms | No proven entries/unknown shape → quarantine | Reverted/stale branch entries are not seeded; old refs expire |
| Plugin storage keyed by parent session id survives | Our own storage contract | Parent unreadable → quarantine | Old refs expire |
| Stable checkpoint text/id survives copy | Host copies compaction row data | If text survives, fallback scans it; if absent, no pointer text to misresolve | Safe |
| Our pointer syntax parser in fallback | Ours, frozen in engine text; known `vcc-compiler-*` revision list + 1e9 numeric ceiling | Unknown future syntax → refusal flag | Numbered recall disabled; search works |
| VCC `vccSeq` never renumbered invariant | Ours | Must be kept; tests pin | Required for seed correctness |

The primary seed uses host data only to improve fidelity (resolve old
pointers to exact original content). The invariant against wrong
content does not depend on `info.fork` at all: if the host produces a
new copy mechanism that leaves checkpoint pointer text in a session
with no snapshot, §4.3's marker scan quarantines it.

### 6.2 Residual risks / limits

- **Seeded recall depends on retention.** Inherited pointers to entries
  the parent had already evicted stay expired in the child (same as in
  the parent; bounded log). That is correct fail-closed behavior, not
  fixed by seeding.
- **Fork chains without intermediate snapshots** degrade to quarantine
  (old refs expire; child works). Acceptable; parent is usually active
  enough to have a snapshot.
- **Duplicate content** from forked ids can appear twice in search and
  consume retention slots; historical parent copy is what inherited
  pointers target. Can be revisited only with a content-order identity
  scheme, which risks merging intentional repeats.
- **Snapshot order assumptions.** Trim uses durable seq cutoff, not
  raw array position, so reordering of union entries does not change
  semantics; boundary discovery still requires the boundary row to be
  present in parent snapshot with its to-be-matched id.
- **Parent snapshot updated concurrently with fork's first write.**
  Parent writes are append-only and ids/seqs stable; a read of either
  the pre- or post-write envelope yields a valid trim (new entries
  beyond boundary or absent inherited pointers still expire). High-water
  uses the read envelope's meta; if parent writes later increase
  high-water, child's already-assigned numbers are still above every
  entry copied at fork time, which is what inherited text references
  (text is frozen in the copied row). No race can make a frozen
  pointer alias child content because child base equals parent
  high-water at seed read ≥ all parent-assigned numbers at/before
  boundary. If the parent snapshot wasn't yet written when child reads
  (empty), quarantine.
- **Import into an environment that later also imports the parent**:
  no effect; import fallback already reserved child counters; parent
  snapshot would only be used if `info.fork` + matching parent key
  existed at first write.
- **Storage-loss on a live session** (kv wiped while host history
  remains): first request contains checkpoint text → quarantine
  reservation/refusal; search works, old pointers expire, new
  numbering safe.

### 6.3 Why not relying on host "renumbering"?

The host does not renumber our seqs; it rewrites its own message ids
and retains host row seqs. Our namespace lives in plugin storage keyed
by session id, so the only way to preserve pointer meaning across a
session-id change is to carry/seed the parent's namespace, or to make
old pointers unresolvable. Host-side changes cannot fix our storage
key without plugin cooperation. Asking upstream for a fork hook payload
with parent/boundary is unnecessary (`Session.Info.fork` already
exposes it); an optional upstream convenience would only remove one
`session.get` lookup.

## 7. Alternatives considered

- **Pure quarantine (no seed).** Cheapest: on inherited marker, reserve
  counters (old pointers expire; child numbers new). Safe and
  future-proof, but loses recall for all pre-fork history that was
  compacted out of the request window, even though our own parent
  snapshot still has it. Good as fallback; inferior to seed when parent
  snapshot is available. Could ship alone as a minimal patch.
- **Block all numbered recall in inherit-like sessions (pi-tuck-style
  refusal).** Simple fail-closed, but we have no alternate stable
  pointer type and would break recall for the child's own future
  checkpoints. The offset-quarantine fallback is strictly better for us
  because it keeps new numbering usable while old refs fail closed.
- **Eager fork hook only.** Works when plugin loaded before fork, adds
  scheduling/activation concerns; lazy cold-path detection needs no new
  hook and covers imports/restarts too. Keep as optional optimization.
- **Global monotonic seq allocator across sessions.** A shared counter
  would make fresh sessions start above historical refs, avoiding
  aliases, but adds cross-session contention/storage semantics, doesn't
  preserve old recall, and doesn't identify inherited text. The
  per-session quarantine base is simpler and scoped.
- **Content-addressed pointers / entry ids in checkpoint text.**
  Requires changing the persisted checkpoint format/compiler revision
  (currently forbidden without asking; old summaries must keep working)
  and still cannot recall content absent from the child snapshot.
  Bigger schema/migration surface for no gain over seeding; revisit
  only if a future format revision is planned for other reasons.
- **Shared lineage snapshot / read-through parent chain.** Storing a
  root snapshot shared by branches or reading parent snapshots on every
  recall/search would risk sibling-branch leakage, complicate search
  scope, retention/caps, and write ordering. Copying a trimmed seed on
  first write keeps each session self-contained.
- **Embed full archive in native window/summary.** Defeats compaction
  token savings and persists bulky provider payloads; rejected.
- **Ancestor-walk seeding across multiple forks.** Blocked by host id
  rewriting per fork; would require per-fork id maps not exposed. Skip
  with quarantine for the rare deep chain whose immediate parent never
  wrote.

## 8. Implementation (2026-12-20)

| File | Change |
|---|---|
| `adapter.mjs` | single linear-safe checkpoint header pattern + `checkpointHeaderRevisions` helper (excludes `[` to prevent quadratic rescans); replay detection uses the helper |
| `snapshot.mjs` | `planForkSeed` (boundary trim by durable seq + full-parent high-water; optional `boundaryBeyondSnapshot` proof keeps the supplied retained set unchanged and requires parent `writtenAt`; requires trusted root/seeded namespace token, optional inherited namespace token (`expectedNamespace`, sourced from native replay metadata) match, rejects untrusted/quarantined parent lineage and carries refusal propagation); `activeSeedMessages` (active message/part ids + exact compiler-emitted checkpoint pointer closure, excludes stale/reverted entries and never expands numeric-range gaps); `forkParentHighWater` (full-parent high-water for filtered retries); `scanInheritedCheckpointReferences` (recognized-checkpoint scan, explicit frozen revision allowlist including `debug-7`, missing/unmatched header refusal, `checkpointPresent` for pointerless checkpoints, frozen pointer forms, 1e9/1MB bounds); `resolveRecallSelections` refusal; `/vcc-status` lineage/root/untrusted lines |
| `index.ts` | cold-absent fork detection via `session.get`, parent snapshot read via `readStored`, namespace-token extraction from inherited replay `providerMetadata`, root/untrusted/seeded/quarantine plan; latest-row boundary proof via `ctx.session.context` (newest row id + `writtenAt < boundary.time.created`, Effect DateTime/numeric time, fail-closed on missing API/error/moved parent/reverted future), active context id/part evidence → `activeSeedMessages` → `forkParentHighWater` → filtered-envelope `planForkSeed` retry preserving full counters; root namespace generation + namespace token on synthetic checkpoint `native` metadata (diagnostic `vccNamespace` row metadata); parent refusal propagation via seeded lineage; lineage carried through cache/envelope writes |
| `selftest.mjs` | pure vectors: trim before/through/seq-cutoff, `boundaryBeyondSnapshot` supplied-set keep + missing `writtenAt` rejection, active-seed direct/part/checkpoint pointer closure + no-active rejection, missing/duplicate/legacy/read-failure/untrusted parent, missing/mismatched namespace, high-water/ordinal clamps/overflow, seeded merge dedupe, linear header parsing/nested-prefix rejection, scan bounded/none/checkpointPresent/unbounded/known-vs-unknown/missing header/ceiling/oversize, quarantine offsets/expiry, refusal, status lines |
| `wiring-selftest.mjs` | real compiled-checkpoint fixture with host `native`→`providerMetadata` projection: root/native namespace token, seeded fork recall/namespace inheritance (seq/result/child/high-water/dedupe), partial-boundary trim + full parent high-water, latest-row boundary proof seeding if active-proven + inherited recall, data-wrapper/numeric-time + reverted-entry exclusion with full high-water, proof rejection (parent advanced, snapshot not older, context error, missing context method), warm write no repeated `session.get` + lineage survival, no-marker fresh/fork root namespaces, parent read failure, pointerless untrusted parent not seeded, missing/mismatched/malformed/conflicting namespace token rejection, quarantined parent not seeded, missing-parent quarantine expiry + search, unbounded refusal + persistence, parent refusal propagation |
| `README.md` | seq-pointers section notes fork/import seeding, active-proven latest-boundary proof, and quarantine |

Live validation (2026-12-20, `opencode v2.6.4`, plugin 0.9.3): explicit
`before` fork at a retained assistant seeded with the parent namespace and
resolved inherited pointers. Initial default latest-row CLI fork hit the
unretained idle boundary and quarantined; after the latest-boundary proof
follow-up, default latest-row `opencode run --standalone --session ...
--fork` seeded the active-proven subset (parent inherited seqs 2,3,5,6,7;
child copied/fork/notice/prompt rows 8–11; parent nextSeq 12 preserved) with
inherited seq/result recall. Evidence:
`docs/research/fork-namespace-live-verdict.md`.

Verification run on the final tree: `npm run typecheck`, `npm run lint`,
`npm run test`, `npm run test:wiring`, `npm run lint:md` (results in the
session's review artifact). No edits to `engine/`, adapter compile,
checkpoint marker/text format, or stored marker identity. All failure
paths warn-and-continue and fail closed for pointers.

## 9. Follow-ups

- Follow-ups closed: `/vcc-compaction off/on` now inherits across fork
  edges by falling back from `info.parentID` to
  `info.fork.sessionID`; nested fork/subagent chains inherit the nearest
  explicit ancestor state. Commands still report the session's own key.
- Optional optimization: eager `ctx.session.hook("fork", ...)` seeding
  at fork projection time (avoids the first-turn lookup/parent read);
  lazy cold detection remains required as fallback for imports and
  missed hooks.
- Future compiler revisions that change pointer syntax/format must
  either stay parseable by the frozen-pattern scanner or be added to
  `KNOWN_CHECKPOINT_REVS` in `snapshot.mjs`; any unlisted revision,
  missing/unmatched header, or non-`vcc-compiler-*` token fails closed
  to numbered-recall refusal in the fallback path. `debug-7` is pinned
  as a literal so a future `COMPILER_REV` bump does not drop it.

## 10. Compatibility correction (2026-12-22)

- Host `3bf3459ead` (2026-12-05) renamed AI provider metadata
  `providerMetadata` to `native`; current hosts migrate stored
  `providerMetadata` to `native` on decode (`packages/core/src/session/history.ts`)
  and project `native` back to `providerMetadata` for hooks
  (`packages/core/src/session/hook-message.ts`). The synthetic checkpoint
  now writes the namespace token in `providerMetadata` (old hosts read it
  directly; current hosts migrate it), and the reader accepts either
  `providerMetadata` or `native`.
- The `vcc_recall` input schema uses `Schema.Literals(["seq", "result",
  "checkpoint"])`; Effect's `Schema.Literal` takes one value, so the
  earlier variadic call validated only `"seq"`.
- `index.ts` now typechecks against host types via `tsconfig.json`
  (`npm run typecheck`); previously `node --check` validated syntax only.

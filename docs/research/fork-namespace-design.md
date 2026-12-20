# Session forks, transfers and the VCC snapshot seq namespace (proposed design)

**Status: proposed, no code changes yet** (2026-12-20). Investigation
of `docs/NOTES.md` parked finding "session fork/revert renumbering vs
stored `(seq N)` pointers + per-session snapshot key".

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
5. **Fallback: quarantine reservation.** If seeding cannot be proven
   (missing/invalid parent data, boundary not locatable, import,
   storage loss, future host change), scan the first observed request
   for a recognized VCC checkpoint carrying numbered pointers. Reserve
   the child's counters above the largest inherited reference so old
   pointers fail closed as expired while the child's own new numbering
   works. If the marker is recognizable but references cannot be
   bounded safely, persist a numbered-recall refusal flag; search works.
6. **Future-safe verdict: yes in the safety sense, best-effort in the
   fidelity sense.** Seed accuracy depends on the documented public
   `Session.Info.fork` shape; corruption prevention does not. Any host
   change that breaks seeding drops old references to explicit
   expired/refused errors via the marker fallback. The invariant is
   "an inherited pointer never aliases new content", not "host behavior
   never changes".
7. **Effort**: about half a day including pure tests and wiring vectors
   (~150–250 lines across `index.ts`, `snapshot.mjs`, tests, docs). No
   new dependency.

## 1. Our current contract (what must stay true)

- Snapshot key is **per session ID**: `SNAPSHOT_KEY_PREFIX` =
  `"vcc-snapshot/"` (`snapshot.mjs:68`), written from `remember`
  (`index.ts:299-404`). Cold path reads only that session's key; no
  parent lookup exists today.
- Durable seqs (`vccSeq`) are assigned once per stored message identity
  by `retainSnapshotMessages` (`snapshot.mjs:452`), merged by identity
  (`mergeSnapshotMessages`; `snapshotMergeIdentity`
  `snapshot.mjs:229-247`: host `message.id` → tool-result part ids →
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
    ordinal in `resolveRecallSelections` (`snapshot.mjs:586-618`).
- Checkpoint text is persisted by the host inside the compaction row's
  summary/metadata and inside `native.messages`. The adapter's native
  window is `[synthetic checkpoint message, ...keep-tail request
  messages]` (`adapter.mjs:678-691`); the synthetic message id is
  `vcc-checkpoint-<sha256(checkpoint)>` (`adapter.mjs:684`). Request
  messages carry host row ids where the host projects them
  (`packages/core/src/session/runner/to-llm-message.ts:384,394,426`),
  and the snapshot keeps them (`cleanMessage` `snapshot.mjs:121-160`).
- `/vcc-recall`/tool resolves references against the stored snapshot
  and `meta.nextSeq`/`nextCheckpointOrdinal` (`resolveRecallSelections`
  `snapshot.mjs:565`; `makeSnapshotSession` `snapshot.mjs:1172-1208`).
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
  plugin accessor (already used at `index.ts:199-216` for switch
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
  only additive internal lineage metadata if needed (unknown fields are
  already ignored by readers; classifier checks `messages`).
- **Degrade, don't guess:** any failed precondition goes to the
  quarantine fallback; snapshot operations keep their existing
  warn-and-continue posture.

### 4.2 Primary: seed child from trimmed parent snapshot

Runs only inside `remember`'s cold path (`cached === undefined`, no
stored snapshot). Read-failure and malformed-store skip semantics stay
exactly as today (`index.ts:317-349`): never overwrite an unreadable
store.

1. **Detect lineage.** Call `ctx.session.get({ sessionID })` once.
   Validate `info.fork` strictly: object with non-empty string
   `sessionID` and `boundary` `{ type: "before"|"through", messageID:
   non-empty string }`. Any error, missing, or unexpected shape →
   quarantine (§4.3). This adds one host lookup per fork child's first
   write only; no warm-path cost.
2. **Read and validate parent.** `ctx.storage.get(SNAPSHOT_KEY_PREFIX +
   fork.sessionID)`. Use
   `classifySnapshotMergeSource`/`classifySnapshotStore`. Missing,
   read-failed, malformed, legacy (no durable numeric seqs), or empty →
   quarantine. A same-session parent can have been updated after the
   fork: that is fine, trimming handles it.
3. **Locate boundary in parent snapshot.** Find the entry whose
   `message.id === boundary.messageID`. It must exist uniquely. Parent
   snapshot contains request messages with host row ids (kept by
   `cleanMessage`). Exceptions turn into quarantine:
   - boundary row never appeared in a parent context hook (e.g. a
     compaction row itself, a system row we drop, or a fork made from an
     older message already evicted by the parent's 50-message cap),
   - host stops projecting row ids into request messages,
   - duplicate ids.
4. **Trim by durable seq.** Let `cut = boundaryEntry.vccSeq` and take
   parent entries with `vccSeq < cut` for `before`, `<= cut` for
   `through`, preserving snapshot order. Using `vccSeq` (first-observed
   order) rather than trusting array layout makes trimming insensitive
   to union edge cases. Post-boundary parent entries (including any
   messages observed after the fork point, and any reverted-away
   remnants after the boundary) are excluded.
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
2. **No marker → normal fresh numbering from 1.** Pre-compaction forks
   and ordinary new sessions take today's exact path (important for
   byte-identical tests/defaults).
3. **Marker with bounded references → reserve counters.**
   - Scan compiled checkpoint text for the frozen pointer forms:
     `seq N` (including cut/elision markers and the tool-pointer `seq N
     -> result M`, where M is a seq), and `checkpoint N` ordinal
     markers. Take the maximum referenced seq `S` and max ordinal `O`
     (parse conservatively; `resolve` already bounds input length).
   - Call `retainSnapshotMessages([], requestMessages, bounds, {
     nextSeq: S + 1, nextCheckpointOrdinal: O + 1 })`. All fresh
     entries, including the inherited checkpoint message now residing
     in the child's history, start at or above those bases. Store
     additive lineage metadata (e.g. `kind: "quarantined", baseSeq,
     baseOrdinal`).
   - Every inherited reference (`N <= S` or ordinal `<= O`) is now
     below child high-water and absent → existing resolver reports
     **expired** (`snapshot.mjs:625-629`,
     `snapshot.mjs:600-604`); it can never resolve to new child content.
     The child's own later messages/compiled checkpoints reference
     numbers from the base upward and resolve normally. Old inherited
     checkpoint prose remains in history/snapshot but its old pointers
     stay dead (honest loss; content remains searchable if retained).
   - Guard: if `S` is missing, malformed, or too large to reserve
     safely as a JS safe integer, go to step 4.
4. **Marker present but bounds unproven → numbered recall refused.**
   Persist an additive lineage flag (e.g.
   `kind: "quarantined-unbounded", numberedRecall: false`). Both slash
   and tool recall paths check it and refuse numbered reference types
   with an explicit message ("inherited history without a resolvable
   numbering lineage; numbered recall disabled — use `/vcc-search`").
   Search/status keep working. This is the fail-closed backstop if a
   future compiler adds a pointer syntax this version cannot bound.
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
- Related, out of scope: `/vcc-compaction off` currently walks
  `info.parentID` (`index.ts:186-219`); forks have `parent_id: null`
  and only `info.fork.sessionID`, so a parent's off state does not
  inherit into fork children. Parked separately in `docs/NOTES.md`.

## 5. Tests and verification plan (when implemented)

Pure vectors in `selftest.mjs` (fail before / pass after):

- boundary trim: `before` vs `through`; boundary entry at first/last;
  parent entries beyond boundary excluded; missing/duplicate/legacy
  boundary falls to quarantine.
- seed merge: inherited seq lookup returns the same content; parent
  `(seq N)` and `result N` resolve; `[checkpoint N]` resolves;
  post-boundary parent entries are absent; child new messages start
  strictly above parent `nextSeq`; checkpoint ordinals continue above
  parent high-water; identical stable-id checkpoint/keep-tail entries
  dedupe; forked-id duplicates append (documented behavior).
- quarantine reservation: inherited `seq S` resolves expired (not
  wrong content), inherited `result`/`checkpoint` expired, child new
  messages resolve from `S+1`/`O+1`, new compile numbers from base.
- quarantine refusal: unknown/oversized references set the flag;
  numbered resolution returns the refusal, search still works.
- no-marker fresh fork/session byte-identical to current behavior.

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
- existing suite plus `npm run typecheck`, `npm run lint`,
  `npm run test`, `npm run test:wiring`, `npm run lint:md`.

Optional live check only with explicit approval: real fork from a
compacted session, then `/vcc-recall seq N` and a new compaction. Not
needed to prove the pure/wiring behavior.

## 6. Robustness and future safety

### 6.1 Dependency split

| Dependency | Public/stable? | If it breaks | Safety outcome |
|---|---|---|---|
| `Session.Info.fork = { sessionID, boundary }` via `ctx.session.get` | Public schema (`packages/schema/src/session.ts:35-38`) | Seed skipped → fallback marker scan | Old refs expire/refuse, never alias |
| Parent request message ids match fork boundary `messageID` | Host projection detail (`to-llm-message.ts`) | Boundary missing → quarantine | Old refs expire; no alias |
| Plugin storage keyed by parent session id survives | Our own storage contract | Parent unreadable → quarantine | Old refs expire |
| Stable checkpoint text/id survives copy | Host copies compaction row data | If text survives, fallback scans it; if absent, no pointer text to misresolve | Safe |
| Our pointer syntax parser in fallback | Ours, frozen in engine text | Unknown future syntax → refusal flag | Numbered recall disabled; search works |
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

## 8. Implementation sketch (when approved)

| File | Change | Approx. |
|---|---|---|
| `snapshot.mjs` | pure helpers: trim parent snapshot to boundary, compute full-parent high-water, scan checkpoint text for max seq/result/checkpoint refs, build fallback bases; lineage metadata in envelope classification; `resolveRecallSelections`/recall wiring refusal check for unbounded flag | 60–90 lines |
| `index.ts` | cold-path fork detection via `session.get`, parent storage read (caught), seed call or fallback base selection; pass meta into retain; surface status/refusal | 50–80 lines |
| `selftest.mjs` / `wiring-selftest.mjs` | vectors and fake fork storage cases | 80–140 lines |
| docs | this design + README/docs index touch; resolve notes entry | small |

No edits to `engine/` (verbatim port), adapter compile/checkpoint
format, or stored marker identity. Keep all failures warn-and-continue
and fail closed for pointers.

## 9. Decision requested

Approve the seed-plus-quarantine design for implementation. If a
smaller first step is preferred, ship the quarantine reservation/refusal
fallback alone (prevents silent wrong recall) and seed in a second
change.

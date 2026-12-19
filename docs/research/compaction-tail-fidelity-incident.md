# Incident: tail-commitment loss across a VCC compaction

**Status:** diagnostic complete 2026-12-06, solution reasoning recorded.
No code changed in this record; implementation is a separate task.

**Questions answered here:** the incident diagnostic, the sibling
comparison (`dsh-compaction-vcc` vs Live Compact), the existing-options
review (no knob fixes the class), and the stood-by solution with
reasoning after all findings.

**Update 2026-12-19:** last-resort excerpt adapted from upstream
`dsh-compaction-vcc` PR #3: it now draws from the newest entry's
unbounded filtered projection (so `includeReasoning`, `hideTools`,
`stripNoiseXml`, `elideSourceKinds`, and `elideCheckpointInjectedBodies`
still apply) and sizes via `estimateEntryTokens` against the remaining
cap, behind the compact `[seq N: TAIL CUT — recall]` marker;
`COMPILER_REV` `vcc-compiler-debug-6`. The 2026-12-06 "over source text"
note is superseded.

**Update 2026-12-19 (tail-priority follow-up):** closing-question
clipping fixed: the tail now claims the remaining budget before any head
preview (so the complete closing sentence survives whenever it fits,
e.g. at 21/22-token caps where a reserved head word used to clip
"Should"), and head words only fill leftover slack. `COMPILER_REV`
`vcc-compiler-debug-7`; emoji/surrogate safety stays via `tokenizeWords`.

**Update 2026-12-06:** implemented (engine tail shield + `TAIL CUT`
last resort over source text, turn-aware keep-cut, prefix-only
checkpoint, `protectedTailEntries` knob default 2; `COMPILER_REV`
`vcc-compiler-debug-3`). Follow-up batch, same date: replay detector
narrowed to tags+header, cross-boundary result pointers via full-node
map, `/vcc-status` reports `tailProtect`. This record's diagnostic and
reasoning stand unchanged.

**Correction 2026-12-08:** the statements below that native replay receives
both the checkpoint and a keepID-derived verbatim tail were wrong. The host
builds `metadata.recent` from `keepID`, but its native-window branch returns
`native.messages` before reading that field; only summary compaction renders
`<recent-context>`. Prefix-only emission therefore dropped the entire tail in
`ses_dac92b2efffet7s99CbVmUuyfm`. The native window must be self-contained:
prefix checkpoint followed by the exact original keep-tail request messages.
The earlier duplicate-shadowing interpretation is not proven for native rows
and must not be used as a live-context assumption.

## Base

- Session `ses_dc5252e9fffe3N3bTK2Zrll2OE` (project dir
  `/home/jerome/opencode-dev-framework`), model
  `opencode-go/muse-spark-1.3-contributor` throughout the quoted span.
- Checkpoint seq `3957`: `status completed, reason manual`,
  `keepID msg_249bfc571001evAsT1S4xvEsQK`, `vccRev vcc-compiler-debug-2`,
  `vccConfigHash 744d5750`.
- Host binary version unknown (not recorded in the row); the `v2.4.4` /
  `v2.4.5` numbers in the quoted turns refer to the `~/opencode` checkout
  under review, not the running host. Do not cite them as the host version.
- Evidence: `~/.local/share/opencode/opencode.db`, `session_message` /
  `session_part` rows quoted below; compiler under test is
  `engine/compile.mjs` (`compileNodes` / `compileRegion`) plus
  `adapter.mjs` (`compileCompaction`, `pickKeepID`).

## Timeline

| seq | kind | what |
|-----|------|------|
| `3945` | assistant `msg_249bfe130001ugQpvW8r5Fjqt0` | Recon report, ends with the open commitment: `Want me to record the session-forms opportunity in docs/plans/08-notes.md so it survives as tracked future work?` |
| `3957` | `compaction msg_249c0011c001EoCN4fSrHtGjJW` | Manual checkpoint, `564 messages -> 115 entries`, footer `[cap enforced at 8192 entry tokens]`. The recon tail renders as `**In v2...(truncated from seq 564)` — the question is cut. |
| `3963` | user | `sure` — means "yes, record it". |
| `3964-4042` | assistant | Re-runs the recon instead (`read /home/jerome/opencode`, `git log`, `git show 3dad49dbca / e04f8f0e6e / 158101efeb / 0d0dd1997b`, plugin-surface diff). |
| `4051` / `4064` | user | `WTF are doing ???`, then pastes back the original `3945` report to show what `sure` pointed at. |
| `4095` | tool | `edit docs/plans/08-notes.md` — the note finally lands. |
| `4141` | assistant | `Done — the note is in docs/plans/08-notes.md ... Sorry for the detour; your "sure" meant record it, and I re-ran recon instead.` |
| `4153-4154` | user / assistant | `is this a compaction VCC bug or a VCC brain issue (losing context?)?` → `Compaction, not the brain`, citing the cap cut. That attribution is correct as far as it goes; see the nuance below. |

## Root cause (checkpoint fidelity, not memory)

1. `compileRegion()` (`engine/compile.mjs`) enforces the cap
   scale-first, elide-second: `scaleBudgets()` shrinks `textTokens` /
   `userTextTokens` and `compileNodes()` re-truncates **every** entry via
   `truncateTokens()`, including the newest one, before Phase A/B drop
   oldest rows. Recency protects the newest entry's *existence*
   (`position < entries.length - 1` guard) but not its *tail*.
2. The open question lived at the end of the newest entry, so the scale
   pass cut exactly the commitment `sure` referred to. The provenance
   note `...(truncated from seq 564)` marks the spot.
3. Nuance for the fix design: `keepID` is seq `3929`, so the full `3945`
   text (with the question) *was* in the verbatim tail the host rebuilds
   from `keepID`. Post-compaction context therefore held two copies with
   conflicting fidelity: the checkpoint's truncated duplicate first, the
   verbatim original later. The model followed the checkpoint's
   in-progress narrative (`Checking what's new upstream...`, `Four
   candidates...`) and read `sure` as "continue the recon", ignoring the
   tail's already-finished conclusion. The failure is still a compaction
   bug — a lossy duplicate shadowed the lossless tail — not a brain
   failure: the commitment was in-flight prose, never written to any
   durable snapshot, so there was nothing for recall/search to retain.

## Secondary: do the siblings avoid it?

- **`dsh-compaction-vcc` (upstream, `0.7.4`): no immunity, different
  boundary.** Its `src/compiler.js` has the same scale-then-elide,
  newest-preserved-but-truncated behavior (verified against the packed
  tarball: same `truncateTokens` / `scaleBudgets` / `compileRegion`
  shape this port tracks). What differs is range selection:
  `src/region.js:selectCompactableRange()` retains complete recent
  *turns* verbatim (`retainTurns` / `retainTokens`) and refuses to split
  tool-call/result pairs (`toolPairingBalancedBefore/After`). The `3945`
  report would have fallen in the retained latest turn and never entered
  the checkpoint — this *instance* is avoided by boundary placement, not
  by compiler immunity. Any open offer that falls inside the compacted
  prefix remains exposed to the same tail cut.
- **Live Compact (`opencode-live-compact`): no evidence of avoidance.**
  Per `docs/research/vcc-livecompact-pilot.md` it never engaged in the
  headless regime (zero `lc1_` refs, zero markers, all six compactions
  fell through to host-native rows), so the observed comparison was VCC
  checkpoints vs host-summarizer rows. When its shaver does engage it
  protects recent rounds (analogous to retained turns), but its
  replacement path is a model summarizer with its own silent-omission
  risk — a different failure mode, and unproven on this exact
  question-tail case.

## Tertiary: would any existing option have saved us?

No. Reviewed every knob in `adapter.mjs:DEFAULT_PLUGIN_CONFIG` — none
changes *who* gets cut, only *when* the cap hits:

- **`maxTokens: 8192` / `textTokens: 8192` / `userTextTokens: 16384`** —
  raising the cap or the per-entry budgets could have fit this one
  564→115 checkpoint under budget and dodged the truncation. The next
  long session hits it again. Threshold shift, not a fix.
- **`keepMessages: 6`** — irrelevant to the cut. `compileCompaction()`
  compiles **all** nodes into the checkpoint; `keepMessages` only sizes
  the verbatim tail the host rebuilds from `keepID`. The question was
  already in that tail and still lost to the checkpoint's truncated
  duplicate up front.
- **`toolResultPointerTokens: Infinity` / `toolResultExcerptTokens: 256` /
  `toolErrorExcerptTokens: 256` / `hideTools` / `noisePatterns` /
  `elideSourceKinds` / `elideCheckpointInjectedBodies`** — all shrink the
  *prefix bulk* (tool/result/injected bodies), which ducks under the cap
  on any given session. None exempts the newest `text` entry from
  `scaleBudgets()` + `truncateTokens()`, and none moves the keep-cut to
  a turn boundary. If the overflowing content is the offer itself, it is
  still truncated first.
- **`includeReasoning: false`** — already eliding; nothing left to gain.
- **Snapshot knobs (`snapshotMaxMessages: 50`,
  `snapshotFullPayloadMessages: 20`)** — recall/search retention only;
  the loss happened before anything was written.

Conclusion: not a defaults mistake. The missing piece is a mechanism,
not a value — there is no tail-reservation knob today. That is what the
solution below adds.

## Solution reasoning (stood by after all findings)

The full findings strengthen the proposal by one layer. The proximate
confusion mechanism is now precise: post-compaction context held the
question **twice with conflicting fidelity** — truncated in the
checkpoint first, full in the verbatim tail later — and the model
trusted the first copy. Protecting the tail entry inside the checkpoint
is therefore necessary but not sufficient for durability; the
duplication itself must go.

### Rejected alternatives

- **Bigger `maxTokens` / smaller tool budgets / pointer collapse** — moves
  the cliff per session; the class (newest entry truncated under cap
  pressure) survives every threshold.
- **`?`-regex / offer-phrase detection as the guard** — language-dependent
  and narrow. Real commitments include `Say the word and I'll...`,
  `Reply Sure to...`, `I'll do X on your go-ahead`, tool-call offers,
  multi-sentence reports ending in an offer. A structural guarantee
  (position-based, content-agnostic) covers all of them; a phrase list
  covers the ones we thought of.
- **Brain/snapshot retention of in-flight offers** — wrong layer. The
  commitment was never written anywhere; snapshotting every unfinished
  sentence into durable memory to insure the compiler would invert the
  architecture (durable log as backstop for a lossy summary, instead of
  a lossless summary plus verbatim tail).
- **"Exempt the last entry from the cap, unconditionally"** — unbounded.
  One huge last entry alone can exceed `maxTokens`; the exemption needs
  a defined last resort or it is a promise the cap cannot keep.

### Chosen design (three layers)

0. **Compile the prefix only.** The checkpoint covers messages *before*
   the keep-cut and never the tail the host rebuilds from `keepID` —
   matching upstream `region.js:selectCompactableRange()` (head-anchored
   range, retained turns excluded). Today's `compileCompaction()`
   compiles all nodes, manufacturing the shadow copy; prefix-only removes
   the conflicting-duplicate class entirely. The `3945` question would
   have appeared exactly once, verbatim in the tail.
1. **Tail-anchored compile within the prefix.** Still required, for
   offers that fall *inside* the compacted span where no verbatim tail
   saves them. Exempt the newest 1–2 `text` entries from
   `scaleBudgets()` and both cap passes; fit the prefix into the
   remaining budget (front-elides first, older entries scaled down
   front-to-back, newest at full budget). Last resort for a single
   over-cap entry: head + explicit `TAIL CUT` marker + tail preserved via
   `tailTokens()` (`engine/tokenize.mjs`), never a silent mid-text
   `...(truncated)`.
2. **Turn-aware keep-cut.** In `pickKeepID()`, snap the cut backward
   (bounded: 1–2 extra messages) so an assistant offer and its reply
   stay on the same side of the boundary, instead of the current purely
   positional `list.length - keep` cut landing mid-recon.

### Why this holds after all findings

- Layer 0 fixes the observed instance structurally (one copy, in the
  lossless place) rather than by threshold luck.
- Layer 1 fixes the remaining class (offer inside the prefix) without
  content sniffing — position-based, deterministic, offline, same
  nodes+config → byte-identical.
- Layer 2 removes the boundary-placement trap that made this incident
  possible even though the question was technically retained.
- Failure becomes explicit: if the tail ever must be cut, the marker
  says so and names the recall path, instead of a buried provenance
  note the model reads past.

### Implementation notes

- Pin `keepID` inclusive-vs-exclusive semantics against the running host
  before cutting the compiled range — overlap wastes tokens, a gap loses
  content. Verify with the probe harness, not by reading code alone.
- Checkpoint header/stats change shape (fewer compiled nodes, no tail
  duplication); recall/search ride the snapshot (`snapshot.mjs`) and are
  unaffected.
- Proposed knob for the new mechanism only:
  `protectedTailEntries: 1–2`, default on. Existing options keep their
  meaning; no retuning required.

### Verification

- New goldens: (a) over-cap region ending in a question/commitment keeps
  the tail sentence byte-identical with `capped=true`; (b) prefix-only
  range excludes keep-tail messages with zero gap/overlap;
  (c) single-huge-entry case emits the explicit marker.
- Gates on the implementing change: `npm run test`
  (`node engine/selftest.mjs` + `node selftest.mjs`) and
  `npm run typecheck` (`node --check index.ts` +
  `tsc -p tsconfig.tui.json`).

Related code: `engine/compile.mjs:653-654, 900-930`,
`engine/tokenize.mjs:truncateTokens/tailTokens`,
`adapter.mjs:pickKeepID/compileCompaction`.

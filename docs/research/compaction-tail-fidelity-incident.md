# Incident: tail-commitment loss across a VCC compaction

**Status:** recorded 2026-12-06, no code changed in this record.
Fix direction is proposed only; implementation is a separate task.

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

## Ideal fix (proposal, not implemented)

1. **Tail-anchored compile:** exempt the newest `text` entry (or two)
   from `scaleBudgets()` and both cap passes; fit the *prefix* into the
   remaining budget (front-elides first, older entries scaled down
   front-to-back, newest at full budget). Last resort for a single
   over-cap entry: head + explicit `TAIL CUT` marker + tail preserved via
   `tailTokens()`, never a silent mid-text `...(truncated)`.
2. **Turn-aware keep-cut:** in `pickKeepID()`, snap the cut backward so an
   assistant offer and its reply stay together in the verbatim tail
   (bounded: 1–2 extra messages), instead of the current purely
   positional `list.length - keep` cut landing mid-recon.
3. **Regression golden:** over-cap region ending in a question/commitment
   must keep the tail sentence byte-identical with `capped=true`
   asserted; single-huge-entry case must emit the explicit marker. Run
   `npm run test` and `npm run typecheck` on the implementing change.

Related code: `engine/compile.mjs:653-654, 900-930`,
`engine/tokenize.mjs:truncateTokens/tailTokens`,
`adapter.mjs:pickKeepID/compileCompaction`.

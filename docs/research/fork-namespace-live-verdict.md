# Verdict: fork namespace provenance live validation

**Question** (`docs/research/fork-namespace-design.md`): on the real host,
does the namespace token survive native-window replay into the context
hook, and does a fork child seed from the parent snapshot with matching
provenance instead of aliasing or quarantining?

**Answer: PASS for seeded provenance with a retained boundary; safe
quarantine for an unretained default CLI boundary.**

- Host `opencode v2.6.4`; plugin `opencode-vcc-compaction@0.9.3` (working
  tree); model `opencode-go/deepseek-v4.1-flash`.
- Working directory `examples/`; fresh standalone servers per run; scratch
  sessions in the host DB (no product files changed by the run).
- Parent session `ses_d6d8f7f93ffeUIQlGzep7sLF6I`: parent snapshot is
  `lineage: { kind: "root", namespace:
  "4c6efdd2-6892-4d24-a60e-1b7aa5ae15b7" }`, `count: 7`, `nextSeq: 8`.
  Compaction row `msg_29270a4250013a4bpNEFDS51S6` stores
  `native.messages[0].native["opencode-vcc-compaction"].namespace =
  "4c6efdd2-6892-4d24-a60e-1b7aa5ae15b7"`, and its checkpoint carries
  `(seq 2 -> result 3)` / `(seq 5 -> result 6)`.
- **Explicit boundary before retained assistant
  `msg_2927098be001i904J8YRhKlcux`** via `session.fork` (`before`):
  child `ses_d6d8df23affe2VXckwoYmcEqi4` ran, replied
  `API_FORK_READY`, and wrote snapshot `lineage: { kind: "seeded",
  namespace: "4c6efdd2-6892-4d24-a60e-1b7aa5ae15b7", parent:
  ses_d6d8f7f93ffeUIQlGzep7sLF6I, boundary: { type: "before", ... } }`.
  Inherited entries kept seqs 1–4 (user, assistant, tool result,
  checkpoint); new entries got seqs 8–9 above the parent high-water
  (`nextSeq: 10`). Resolving the inherited snapshots' pointers against the
  child snapshot returns the parent file-read content for both `seq 2` and
  `result 3`.
- **Default CLI `opencode run --fork`** (no `before`) forked at the latest
  row, idle `msg_29270b584001Ed9GqfDVLUhe6f`, which is not retained in the
  parent snapshot. Child `ses_d6d8eff3effed3WKO5TceiN3FV` stored
  `lineage: { kind: "quarantined", baseSeq: 7, baseOrdinal: 1 }`. This is
  the documented safe fallback for an unretained boundary (§4.2 step 3),
  not a provenance failure: no inherited pointer can alias new content.
  It does mean the default latest-row CLI fork does not seed unless the
  boundary is a retained message.

**Not live-exercised:** transfer/import (unit and mutation vectors cover
the mismatch/quarantine path) and every malformed-token edge.

## Follow-up (2026-12-20): default latest-row fork seeded

The earlier default-row quarantine was the request-time snapshot lagging the
parent's final `idle` row. The implemented latest-boundary proof reads the
parent's active context (`ctx.session.context`) when the fork boundary is
absent from the parent snapshot; it accepts a seed only when the boundary is
still the newest active row and the parent snapshot `writtenAt` is strictly
older than that row's `time.created`. It then restricts the seed to entries
proven on the active branch (direct active message/tool-result ids plus
exact compiler-emitted pointer targets of active checkpoints, never
numeric-range gaps) while preserving the full parent high-water even when
stored counters were too low, so reverted-branch entries retained in the
append-only parent snapshot are not copied.

- Same host/plugin working tree (`opencode v2.6.4`,
  `opencode-vcc-compaction@0.9.3`), model
  `opencode-go/deepseek-v4.1-flash`, cwd `examples/`.
- Command: `opencode run --standalone --session
  ses_d6d8f7f93ffeUIQlGzep7sLF6I --fork --model ...` (no explicit
  `before`). Parent snapshot `writtenAt = 1797753185360`; newest parent row
  is idle `msg_29270b584001Ed9GqfDVLUhe6f` (`time.created =
  1797753189764`), so `writtenAt < created` holds.
- Child `ses_d6d761cfbffeBGuEBebM2J1CGK` replied
  `ACTIVE_FORK_SEED_READY` and wrote snapshot `lineage: { kind:
  "seeded", namespace: "4c6efdd2-6892-4d24-a60e-1b7aa5ae15b7", parent:
  ses_d6d8f7f93ffeUIQlGzep7sLF6I, boundary: { type: "through", messageID:
  "msg_29270b584001Ed9GqfDVLUhe6f" } }`, `count: 9`, `nextSeq: 12`,
  `nextCheckpointOrdinal: 4`.
- Active-proven inherited entries keep parent seqs 2, 3, 5, 6, 7
  (checkpoint text pointers + active checkpoint); unreferenced historical
  seqs 1 and 4 are omitted and fail closed as expired. The child's copied
  assistant/fork-notice/user/checkpoint entries number 8–11. Resolving the
  stored child snapshot locally: `seq 2` recalls the parent read tool call,
  `result 3` recalls the parent `opencode.jsonc` output, `seq 5` recalls the
  parent reasoning/tool turn, `result 6` recalls its tool output, and
  `seq 7` recalls the parent checkpoint.

**Not live-exercised (follow-up):** concurrent parent advance or a revert
around the fork; pure vectors cover active-branch filtering and reverted
entries, and wiring covers proof rejection paths (advanced parent, non-older
timestamp, context error, missing method).

## Compatibility re-validation (2026-12-22, host v2.6.6)

- Host `opencode v2.6.6`; plugin 0.10.0 working tree (synthetic checkpoint
  token written as `providerMetadata`); model
  `opencode-go/deepseek-v4.1-flash`; cwd `examples/`; manual compaction
  through the standalone server API.
- Parent `ses_d640aa938ffeU3A0NKVeWUa6Ix`: manual compaction row
  `msg_29bf9146c001BjqrIxRVTgK8WU` persisted summary
  `compaction checkpoint: 2 messages -> 2 entries`, snapshot lineage
  `{ kind: "root", namespace: "87790ce9-a2cd-4887-84ee-59afaeafc782" }`,
  and `native.messages[0].providerMetadata["opencode-vcc-compaction"].namespace
  = "87790ce9-a2cd-4887-84ee-59afaeafc782"` (no `native` key on that
  message), proving the old-readable preserved field persists on v2.6.6.
- A second parent turn added retained boundary user
  `msg_29bfecb24001PHft07veioKXcV`; an explicit `before` fork produced
  child `ses_d6400bacdffezAHKAtEEIXVA98`. Its first turn replayed the
  parent checkpoint with the token and wrote snapshot
  `lineage: { kind: "seeded", namespace: "87790ce9-a2cd-4887-84ee-59afaeafc782",
  parent: "ses_d640aa938ffeU3A0NKVeWUa6Ix", boundary: { type: "before",
  messageID: "msg_29bfecb24001PHft07veioKXcV" } }` with inherited seqs
  1–3 (incl. checkpoint seq 3) and fresh child rows 5–6 (`nextSeq: 7`).
  This proves v2.6.6's `providerMetadata`→`native` decode migration and
  hook projection preserve the namespace token through native replay.
- Default latest-row fork of the same parent before that second turn wrote
  `lineage: { kind: "untrusted" }`: the pointerless 2-message checkpoint
  gave `activeSeedMessages` no active-proven parent entries, so the
  latest-boundary proof failed closed; the retained-boundary fork above
  seeded normally.

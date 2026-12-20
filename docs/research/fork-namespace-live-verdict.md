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

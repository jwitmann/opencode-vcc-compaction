# Offline recall-recovery proof (deterministic, 2026-12-26)

Run: `npm run prove:recall` (`scripts/prove-recall.mjs`). Pure Node, no model,
no network. Proves **mechanism** losslessness and quantifies **retention
horizon** using production `retainSnapshotMessages` + durable `vccSeq`
alignment (`rawSeqs` passed to `compileCompaction` exactly as `index.ts:944`)
and snapshot session recall (`recallSession` on `makeSnapshotSession`, the exact
engine `recallFromSnapshot` wraps, with production `resolveRecallSelections` +
`recallFromSnapshot` + `searchSnapshot` wrappers also exercised directly on
samples). This does NOT prove a live model chooses to call recall tools —
that remains live Tier A only.

## Verbatim output table

| Snapshot bounds | Profile | Arm | Cuts | Cited seq checks | Canaries verbatim or exact-recalled | Explicitly expired (fail-closed) | Silent losses |
| --- | --- | --- | --- | --- | --- | --- | --- |
| former-default snapshot 50/20 | tool-dense | B0 keepMessages=6 | 16 | 126 | 13/300 | 287/300 | 0 |
| former-default snapshot 50/20 | tool-dense | P2.5k keepTokens=2500 | 16 | 126 | 13/300 | 287/300 | 0 |
| former-default snapshot 50/20 | tool-dense | P10k keepTokens=10000 (former default) | 18 | 122 | 12/300 | 288/300 | 0 |
| former-default snapshot 50/20 | prose-heavy | B0 keepMessages=6 | 10 | 6 | 9/300 | 291/300 | 0 |
| former-default snapshot 50/20 | prose-heavy | P2.5k keepTokens=2500 | 10 | 6 | 8/300 | 292/300 | 0 |
| former-default snapshot 50/20 | prose-heavy | P10k keepTokens=10000 (former default) | 11 | 6 | 3/300 | 297/300 | 0 |
| former-default snapshot 50/20 | bursty-fanout | B0 keepMessages=6 | 24 | 247 | 10/300 | 290/300 | 0 |
| former-default snapshot 50/20 | bursty-fanout | P2.5k keepTokens=2500 | 23 | 249 | 10/300 | 290/300 | 0 |
| former-default snapshot 50/20 | bursty-fanout | P10k keepTokens=10000 (former default) | 29 | 199 | 9/300 | 291/300 | 0 |
| wide snapshot 2000/2000 | tool-dense | B0 keepMessages=6 | 16 | 129 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | tool-dense | P2.5k keepTokens=2500 | 16 | 129 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | tool-dense | P10k keepTokens=10000 (former default) | 18 | 124 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | prose-heavy | B0 keepMessages=6 | 10 | 0 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | prose-heavy | P2.5k keepTokens=2500 | 10 | 0 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | prose-heavy | P10k keepTokens=10000 (former default) | 11 | 0 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | bursty-fanout | B0 keepMessages=6 | 24 | 249 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | bursty-fanout | P2.5k keepTokens=2500 | 23 | 250 | 300/300 | 0/300 | 0 |
| wide snapshot 2000/2000 | bursty-fanout | P10k keepTokens=10000 (former default) | 29 | 200 | 300/300 | 0/300 | 0 |

Script verdict: `PASS: 0 silent losses; every non-evicted canary recalled
byte-exact; every evicted one failed closed with explicit 'has expired'; rerun
byte-identical.` (Script runtime ~26 s; exit code 0.)

## What this proves — and the horizon finding

1. **Mechanism is 100% lossless within snapshot retention.** With wide bounds
   every arm/profile pair recovers **300/300 (100%)** user-text canaries
   verbatim in the live window or byte-exact via durable-`vccSeq` recall across
   10–29 chained compactions — with 0 silent losses. `keepTokens` (whether 0,
   2,500, or 10,000) does not change recall exactness for retained entries.
2. **Default `snapshotMaxMessages: 50` is the recall-horizon bottleneck.**
   Under default bounds **287–297 of 300 (95.7%–99%) canaries expire** by
   end-of-run and only 3–13 remain verbatim-in-window or recallable. They fail
   *closed* (`resolveRecallSelections` returns `seq N has expired` and zero
   selections, never wrong text or silent fabrication — verified 0 silent
   losses). One tool-dense step adds 3–10 messages, so 50 messages is only
   ~10–20 turns of recall horizon on tool-heavy sessions; `/vcc-search` reads
   the same bounded snapshot so expired originals are not searchable there
   either once elided out of the checkpoint's capped 8,192-token text.
   (User-text payloads never age; `snapshotFullPayloadMessages: 20` only ages
   `tool-result` payloads to explicit aged-out markers — older tool results
   have an additional horizon beyond message count.)
3. **`MAX_SNAPSHOT_WRITE_BYTES` (1 MB) is warn-only** (`index.ts:828-840` logs
   and still calls `ctx.storage.set`), so raising `snapshotMaxMessages`
   genuinely extends horizon rather than tripping a hard write refusal.

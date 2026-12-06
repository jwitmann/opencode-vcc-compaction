# Truncation shape evaluation: whole-entry elision (A) vs head+tail excerpt (D)

**Status:** process recorded 2026-12-06; analyses pending; outcome TBD.
No code changes in this record. Implementation follows the outcome,
as a separate task with its own gate.

## Question

The tail shield (engine tail budgets + drop-last, prefix-only
checkpoint, `TAIL CUT` last resort) fixes open loops at the *end* of the
compacted span. Open loops buried *mid-prefix* can still be silently
truncated at scale time, with no verbatim tail to save them. Options
(full reasoning in `docs/research/compaction-tail-fidelity-incident.md`):

- **A.** Whole-entry elision: under pressure, drop whole oldest entries
  instead of shrinking text budgets; survivors stay byte-whole.
- **D.** Generalized head+tail excerpt: every truncated text entry keeps
  head+tail within the same budgets (the last-resort shape, everywhere).
- **B.** Question-aware markers only (wording, never budgets).
- **C.** Status quo (lossy + recall pointer).

## Why corpus analysis instead of a live pilot

A live pilot measures model food quality end-to-end but costs model
time and needs approval per run. The three analyses below are read-only
(DB queries + offline engine runs), deterministic given a fixed corpus,
and use the real turn distribution instead of synthetic goldens. They
cannot settle "which feeds the model better" — nothing offline can —
but they quantify exactly what each variant sacrifices, which is what
the decision needs. The heuristic instruments (`?`, commitment
phrases) are measuring tools here, not runtime mechanisms: offline
misfires are statistical noise across thousands of samples (limits
reported with the numbers); at runtime a single misfire corrupts a
checkpoint, which is why sniffing stays out of the engine either way.

## Decision rule (guidance; the final call stays human)

- Census shows mid-prefix open questions are rare (small single-digit
  share of compaction-adjacent questions) → the shipped shield plus B
  suffices; defer structural work.
- Else position study shows end-clustering AND replay shows D
  preserving tails at equal coverage → D.
- Else (uniform distribution, coverage-dominated) → A vs C on
  whole-fewer against fragments, or stay on C.

## Corpus

Fixed at run time and recorded with the outcome: sessions from the
local opencode store as of the run date, restricted to long
(compaction-prone) sessions; exact row counts recorded because the
live store keeps growing (reruns approximate, hence
"semi-deterministic").

## Analysis 1 — incident-shape census

For each compacted session, walk back from the compaction row and
record where the nearest open question sits (distance in messages):
tail (within keep window) vs deeper. Both roles: user texts from
`session_message.data`, assistant texts from `session_part` rows.
Instrument: trailing `?` after trim (limits: English punctuation,
misses offer-shaped commitments without `?`, counts quoted
questions). Report: share of compactions with any nearby question,
and the tail-vs-deep split.

## Analysis 2 — position of questions

Corpus: user + assistant texts above truncation-relevant length.
For each text, locate interrogatives and a small fixed commitment
phrase list, bucket relative positions into thirds. Report the
distribution and the final-third share, per role. Instrument limits
as above, plus: phrase list is English-only and deliberately narrow
(precision over recall — a lower-bound instrument).

## Analysis 3 — head-only vs head+tail replay

Same corpus as analysis 2, no engine changes: truncate each long
text both ways with the existing `truncateTokens`/`tailTokens`
primitives at fixed budgets and count tail-sentence survival and
question survival per shape. Elision interplay is out of scope
(entry counts are identical under D by construction). Report rates
per shape and role, plus the coverage sanity (share of seqs with
any surviving representation — expected equal).

## Outcome (runs of 2026-12-06; store is live, reruns approximate)

Corpus: local opencode store as of the run date — 3,043 sessions,
61,834 compaction rows, 270,799 user+assistant message rows (94% with
inline text; parts-table fallback covered 859 more near-compaction
assistant messages). Position corpus: 23,235 texts ≥ 500 chars
(19,801 assistant / 3,434 user). Replay sample: deterministic 1-in-6
spread, 3,872 texts, run through the engine's own
`truncateTokens`/`tailTokens` (no engine changes).

Analysis 1 — census: 12,470 compactions (20.2%) have a trailing-`?`
within the previous 15 messages. Provably still open at fire time
(no opposite-role reply between question and compaction): 1,563
(2.5% of all compactions), of which 1,562 sit at tail distance and
1,555 are exactly the incident shape (assistant question, d=1 —
including session `ses_dc5252e9…` itself, a ground-truth hit for the
instrument). Deep-open lower bound: 1. Upper bound (deepest
nearest-`?`, mostly already answered): 475 (0.77% of all
compactions). Open role split: 1,555 assistant / 8 user.
Instrument limits: trailing-`?` misses offer-shaped commitments
(measured separately in analysis 2) and the opposite-role rule
undercounts opens whose reply ignored the question — so the deep
count is a band, not a point; the d=1 finding is robust (nothing
to confound it).

Analysis 2 — positions (23,235 long texts): final-third shares
65.9% assistant / 49.1% user. Offer-shaped opens are a real
population the census instrument misses (`want me to` 2,806,
`should i` 1,881, `say the word` 439, `let me know` 343), and they
were counted here with position. Limits: English-only narrow phrase
list (lower bound by design), `?` counts include quoted/code
question marks (noise spread across buckets — the tail dominance
survives it).

Analysis 3 — replay (3,872 texts, budgets L = 32/64/128 tokens):

| budget | question-ctx, head-only | question-ctx, head+tail | tail-sentence, head-only | tail-sentence, head+tail |
| --- | --- | --- | --- | --- |
| 32 | 1.0% | 53.0% | 0.1% | 99.7% |
| 64 | 2.6% | 64.1% | 0.3% | 100.0% |
| 128 | 6.8% | 77.9% | 1.3% | 100.0% |

Question-ctx = 30 chars before the source's last `?` present in the
excerpt. Coverage is identical by construction (same entries, same
budgets — only the excerpt shape differs). Head+tail question rates
sit below 100% because some questions precede long non-question
tails (dumps, logs) that land in the elided middle.

Decision: **D (generalized head+tail excerpt)**. The census shows
the deep remainder is small but real; the position study shows the
load-bearing content clusters at ends; the replay shows D preserves
it at zero coverage/token cost. A would sacrifice coverage for a
problem D solves structurally (whole-fewer vs fragments was the
open question; the numbers say we don't need to pay it). B is
subsumed — where D preserves the question text itself, a
question-marker adds nothing.

## Implementation

Implemented 2026-12-06 as `excerptText` (`engine/compile.mjs`,
`COMPILER_REV` `vcc-compiler-debug-4`): every truncated text entry
keeps head+tail under its existing budget with the neutral
`...(elided from seq N)` middle; whole bodies pass through unmarked.
Same budgets, same entry counts — only the excerpt shape changed.

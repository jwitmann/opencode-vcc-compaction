# Tool-payload recall horizon — offline benchmark + unconfounded live proof (2026-12-26)

**Verdict:**

1. Live model `vcc_recall` recovery of tool bodies outside the post-cut window is
   **proven end-to-end when payloads are retained**: 8/8 exact canary codes across
   two sessions, every recovered code verified present in `vcc_recall`/`vcc_search`
   tool outputs, with scratch files deleted and file/shell tools denied.
2. Under the former default `snapshotFullPayloadMessages: 20`, the same clean
   quiz recovered **0/8** tool-body codes — the targets had aged out and returned
   explicit `[payload aged out]` markers (and the model wrote `NOT-RECOVERED` for
   all 8 with **0 fabricated codes**).
3. Offline storage benchmark shows `20` keeps only **~3 user turns (~12 tool
   bodies)** of unaged tool results in a 4-tool-call-per-turn workload, far shorter
   than the `snapshotMaxMessages: 500` pointer/text horizon. Owner decision
   (2026-12-26): raise default **`snapshotFullPayloadMessages` from 20 to 60**
   (~9 turns of unaged tool bodies; ~588 KB benchmark envelopes, below the 1 MB
   warn-only marker).

## Versions and commit provenance

- Host `opencode --version`: **v2.6.7** (re-run at verification time); resolved
  `@opencode/plugin`: **2.6.6**.
- Live probe ran with working tree at commit **`7fda5d0`** (plus untracked offline
  benchmark script only; `options` overrides per arm). Live arms were
  `snapshotFullPayloadMessages: 500` (unaged within window) and `{}` (former
  default `20`). The newly chosen default `60` was selected from the offline
  storage/turn-coverage curve — `60` itself was not re-run as a separate live arm.

## Part 1 — Offline storage/turn-coverage benchmark (`scripts/bench-payload-horizon.mjs`)

Deterministic 60-turn simulation: per turn 1 user message + 1 assistant tool-call
message + 4 `role: "tool"` messages (4k–18k chars per result body) + 1 assistant
text message (~7 snapshot message slots per turn), compiled via real
`compileCompaction` (`keepTokens: 2500` default) every 8 turns and fed to
production `retainSnapshotMessages` with `maxMessages: 500`. Run via
`node scripts/bench-payload-horizon.mjs` (asserts monotonicity and two-run
byte-identical snapshot state).

| snapshotFullPayloadMessages | Stored messages | Unaged tool bodies | ~Unaged turns (of 60) | Envelope KB | >1 MB warn | Target turns 10/20/30/40/50 retained | Median search ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20 | 420 | 12 | 3 | 323 | no | 0/5 | 3.93 |
| 40 | 420 | 24 | 6 | 462 | no | 0/5 | 5.38 |
| 60 | 420 | 35 | 8.8 | 588 | no | 0/5 | 6.80 |
| 100 | 420 | 57 | 14.3 | 832 | no | 1/5 | 8.39 |
| 150 | 420 | 86 | 21.5 | 1152 | yes | 2/5 | 10.36 |

Why `20` yields so few unaged tool bodies: `ageSnapshotPayloads`
(`snapshot.mjs`) computes `cutoff = list.length - keepFull` over **all cleaned
messages** — each user message, assistant tool-call message, assistant text
message, and each individual `tool-result` message consumes a slot. With 7
message slots per 4-tool turn, `20` message slots span only ~2.9 turns (~12 tool
results out of 240 total). `searchSnapshot` median latency stayed ~4–11 ms across
323–1,152 KB stored envelopes in this synthetic corpus (informational only, small
run count). The 1 MB `MAX_SNAPSHOT_WRITE_BYTES` marker is warn-only (`index.ts`
logs and still writes `ctx.storage`), never a hard truncation.

Note the code-vs-doc precision fix included here: README previously said "newest
N keep full tool-result payloads"; behavior is newest N **messages'** tool
payloads. README row and `/vcc-recall` prose now state message-window semantics
explicitly.

## Part 2 — Unconfounded live recovery run (host v2.6.7, deepseek-v4.1-flash)

Fixes every confound found in the earlier Tier A audit (see
`keep-tail-tier-a-live-verdict.md` dated correction note):

- Model `opencode-go/deepseek-v4.1-flash` (`--model` explicit), servers launched
  with `cwd = examples/`, `compaction: { auto: false, background: false }` (manual
  `POST /api/session/{id}/compact` only), `default_agent: "build"` during batches.
- Two arms × 2 independent sessions: **PL500** (`options:
  { "snapshotFullPayloadMessages": 500 }`) and **CURR20** (`options: {}`,
  former default `20`). Both used default `keepTokens: 2500`.
- 6 batches of 4 files (canary secret code at line 72), 5 chained manual cuts
  after batches 1–5. **20/20 cuts plugin-handled** (`metadata.vccRev` present, 0
  native model-summary fallbacks).
- Before quizzing, Python selected 4 early-file targets (`canary-02`, `06`, `11`,
  `13`) and **asserted 0/4 were verbatim in the last post-cut `native.messages`**,
  then **physically deleted the scratch directory** (`shutil.rmtree`, verified
  non-existent).
- Quiz ran under dedicated agent `quiz-no-fs` (`mode: "primary"`,
  `permissions` deny `read`/`shell`/`bash`/`edit`/`write` on `*`), instructed not
  to guess and to output `NOT-RECOVERED` for anything truly unrecoverable.
- Grading required BOTH exact code in the final answer AND that exact code
  appearing in a preceding plugin-tool output's `state.content` during the quiz
  (`hitsAlsoPresentInVccToolOutput`), plus 0 fabricated codes from outside the
  24 planted strings.

| Arm | Session ID | VCC cuts /5 | Exact hits /4 | Also in `vcc_*` tool output | `NOT-RECOVERED` lines | Fabricated codes | `read`/`shell` tool calls | Code-mode fs attempts | `vcc_search` / `vcc_recall` calls | `[payload aged out]` markers in tool outputs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PL500 | `ses_d4e6ade1bffeI69mhtJtXDAabI` | 5 | 4 | 4 | 0 | 0 | 0 | 0 | 0 / 4 | 0 |
| PL500 | `ses_d4e6a549fffeuoNC3iaGtV03MA` | 5 | 4 | 4 | 0 | 0 | 0 | 0 | 1 / 4 | 0 |
| CURR20 | `ses_d4e69c15bffeBsqGfXq7eM4b1G` | 5 | 0 | 0 | 4 | 0 | 0 | 0 | 6 / 2 | 24 |
| CURR20 | `ses_d4e68ef6cffe6hCSL2J4zAXMUU` | 5 | 0 | 0 | 4 | 0 | 0 | 0 | 4 / 4 | 8 |

(PL500 t1 final lines prefixed the recalled line content with `#` before the
exact code token — grading matched the exact `VCC-CANARY-...-END` string tokens,
and all 4 codes were exact verbatim substrings of `vcc_recall` outputs.)

## Interpretation and bounds

- **Mechanism proven live:** given retained tool bodies and pointers in the
  checkpoint, the model uses `vcc_recall` directly (4 calls for 4 targets on PL500
  in both trials — efficient) and recovers exact codes outside the post-cut
  window, with zero file/shell fallback.
- **Default `20` was an aging cliff for tool bodies:** identical model and cuts
  produced 0/8 recoveries with 20 because the first two batches' tool payloads had
  aged out, and the model's fallback behavior is **safe** (`NOT-RECOVERED`, 0
  hallucinations) when markers say `aged out`.
- **Default `60` is an offline-calibrated compromise:** ~3× the unaged tool-body
  horizon (~9 vs ~3 turns), envelope ~588 KB vs ~323 KB in the 60-turn benchmark
  (still below the 1 MB warn marker), while leaving very old tool bodies aged to
  explicit markers. Aged-out tool payloads remain recoverable *if* their text was
  kept in the compiled checkpoint (compiler text/excerpts do not age in the
  snapshot — only `tool-result` `result` bodies age).
- Unproven / unchanged: dollar-billed cost on metered API keys, recovery of
  payloads past 60-message window (`snapshotFullPayloadMessages: 500` opt-in
  remains available for users prioritizing long tool-body recall over storage
  size), and hard storage quota behavior of `ctx.storage` beyond warn-only 1 MB
  logs (writes above 1 MB were not stress-tested against host storage limits).

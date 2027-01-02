# opencode-vcc-compaction — deterministic LLM-free compaction for OpenCode V2

[![OpenCode V2](https://img.shields.io/badge/OpenCode-V2-111827)](https://opencode.ai/docs/plugins/) [![npm version](https://img.shields.io/npm/v/opencode-vcc-compaction?color=8cdb9f)](https://www.npmjs.com/package/opencode-vcc-compaction) [![Node.js 18+](https://img.shields.io/badge/Node.js-%3E%3D18-417e3f?logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![MIT license](https://img.shields.io/badge/License-MIT-22C55E)](./LICENSE) [![CI](https://github.com/jwitmann/opencode-vcc-compaction/actions/workflows/ci.yml/badge.svg)](https://github.com/jwitmann/opencode-vcc-compaction/actions)

**Your long session gets summarized by a model. The summary is invented
text — and the model then reasons from it as if it were fact.**

This plugin removes the model from that step. Port of [`dsh-compaction-vcc`](https://github.com/tingfeng-droid/dsh-compaction-vcc)
(MIT, itself a fork of `TsFreddie/dsh-compaction-instant`), written
directly against `@opencode/plugin/effect` (canonical runtime), so no
convert-to-Effect task ever arises. The underlying concept is
[`lllyasviel/VCC`](https://github.com/lllyasviel/VCC) (View-oriented
Conversation Compiler).

On each `compaction` hook the plugin compiles history with a deterministic region compiler and, when a keepID can be picked, sets `event.result = { summary, native: { messages }, metadata: { keepID, vccRev, vccConfigHash, vccNamespace? } }` (full-context cuts; host background-precompute prefix slices use the non-native bridge described under [Background precompute and recommended host config](#background-precompute-compactionbackground-and-recommended-host-config)). The namespace token also rides in the synthetic checkpoint message's `providerMetadata` (`opencode-vcc-compaction.namespace`) so native replay preserves the snapshots' fork/import provenance proof across host versions (old hosts read `providerMetadata` directly; hosts renamed to AI `native` metadata migrate it on decode and project it back for hooks). The host takes its `fromHook` short-circuit: the one-line summary persists as the row label, and a self-contained native window replays the prefix checkpoint followed by the exact keep-tail request messages. Native replay does not append keepID-derived recent text, so that tail must travel inside `native.messages`. The `fromHook` short-circuit makes **no model call** on the compaction path — that mechanism was proven live on host v2.3.2 (see [`docs/research/vcc-plugin-live-verdict.md`](https://github.com/jwitmann/opencode-vcc-compaction/blob/main/docs/research/vcc-plugin-live-verdict.md)) and re-verified on host v2.6.6 (see [`docs/research/fork-namespace-live-verdict.md`](https://github.com/jwitmann/opencode-vcc-compaction/blob/main/docs/research/fork-namespace-live-verdict.md)).

Why verbatim: a model asked to summarize fills what it cannot quite recall with plausible wording — invented, fluent, and then treated as factual premise. This engine only moves original text, never rewriting a character: every elision carries a `(seq N)` pointer back to its source event. The model sees original tokens or explicitly marked pointers. Nothing else.

> [!IMPORTANT]
> **OpenCode has background compaction precompute enabled by default (`compaction.background: true`, verified in v2.5.x–v2.7.0). Recommended config for VCC: set top-level `"compaction": { "background": false }`.**
> Background precompute compiles a prefix slice ahead of time and caches the result. VCC detects those slices and prevents context amputation with a deterministic non-native bridge, **but** bridge cuts render the post-slice tail through host `<recent-context>`, which truncates tool results to their first **1,250 chars** and omits reasoning. Disabling background precompute costs only ~0.25 s of local CPU per cut (VCC makes no model calls anyway) and gives you VCC's full verbatim `native.messages` window on **every** cut. See [Background precompute and recommended host config](#background-precompute-compactionbackground-and-recommended-host-config).

- **LLM-free** — no summarizer prompt, no inference latency, no model token spend.
- **Verbatim** — prior checkpoint body entries carried over verbatim, never re-summarized (redundant inner wrappers/guides stripped; opt-in `elidePriorCheckpoints` swaps whole bodies for recall pointers).
- **Deterministic** — same messages + config → byte-identical checkpoint.
- **Measured** — full sweep in [Performance](#performance).
- **Fail-safe** — when no keepID or provider-replayable tool-pair boundary can be picked, or the compiled outcome fails validation (blank summary, blank checkpoint, missing keepID, or an invalid native window — nothing a retry could fix, the compiler is deterministic), the hook abstains and the host falls back to model compaction. Never a broken summary.

## How it works

The adapter (`adapter.mjs`, pure offline) maps the request messages to
compile nodes, runs the deterministic reference compiler (`engine/`),
and sets:

```js
event.result = {
  summary, // one-line label — the TUI renders only this, so the row stays collapsed
  native: {
    messages: [
      { id: checkpointID, role: "user", content: [{ type: "text", text: checkpoint }] },
      ...keepTail, // exact original request messages from keepID onward
    ],
  },
  metadata: { keepID, vccRev, vccConfigHash },
}
```

`keepID` is the id of the first kept request message: the trailing
`keepTokens` window stays verbatim after the checkpoint in the native
window, while everything older compiles into that checkpoint. Default
`keepTokens` is 2,500 estimated tokens; `keepMessages` (default 6) is used
when `keepTokens` is 0 or `keepMessages` is set explicitly. The
synthetic checkpoint's content-derived SHA-256 `checkpointID` lets snapshot
replay deduplicate it without 32-bit hash-collision identity loss; original
tail messages retain their own ids and structure.
`vccRev` (engine revision) and `vccConfigHash` (stable hash of the resolved
config) stamp which compiler and knobs produced the checkpoint. When no
message id exists at/after the keep cut, the adapter abstains — `result`
stays unset and the host falls back to model compaction. Never a broken
summary.

## Example

Seven messages (user request, assistant text + two tool calls, results,
follow-ups) compile to a one-line summary plus the full checkpoint — the
summary is what the TUI renders (one collapsed row), the checkpoint is what
replays as context via `native.messages`. Verbatim, the real output
(with `keepMessages` covering the span, so the keep tail is the whole
conversation and the checkpoint compiles it all — in a real compaction
with a longer history it covers only the prefix older than the keep
tail):

Summary:

```text
compaction checkpoint: 7 messages -> 8 entries
```

Checkpoint (the synthetic `native.messages` user message; a normal prefix cut appends the original keep-tail messages after it):

```text
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.

<compacted-checkpoint>

RECALL: bounded durable log — seqs never change, but old entries expire. `vcc_recall` restores retained content: type "seq", id "3-7"; "result", id "3"; "checkpoint", id "1" (expired seqs fail closed, never guessed). `vcc_search` finds by keyword; ask the operator to run /vcc-recall or /vcc-search when model tools are unavailable.

[opencode-vcc-compaction vcc-compiler-debug-7: 7 messages -> 8 entries]

[user]
please fix the login bug — sessions expire after 60 seconds

[assistant]
on it, checking the session middleware first

* read "src/auth/session.js" (seq 2 -> result 3)

[tool]
const TTL = 60; // seconds ...

[assistant]
* edit "src/auth/session.js" (seq 4 -> result 5)

[tool]
edited 1 file

[assistant]
fixed — TTL is now one hour. Want me to check the logout path too?

[user]
yes, and also verify refresh tokens still work

</compacted-checkpoint>
```

Every tool call is one line — `* name "key argument" (seq N -> result M)`.
The `-> result M` pointer keeps each result one lookup away. Long text is
truncated to its budget with a `...(truncated from seq N)` marker naming
the event that still holds the full content.

## Why keeping original tokens prevents hallucination

Ask a model to summarize history and it fills the details it cannot quite
recall with plausible-sounding wording — **and that filled-in material is
invented, not factual**. Worse, it reads fluently, and the model then treats
**its own summary as a factual premise**. A paraphrased number, a reworded
caveat, or a dropped precondition is enough to put a whole downstream chain
on a false footing.

This engine **only moves original text, never rewriting a single
character**: every elision carries a `(seq N)` pointer back to the original
event. So the model ever sees two things: **original tokens**, or **an
explicitly marked pointer saying content was elided here**. There is no
third kind. Pointer-based archiving costs a few bytes per elision,
essentially independent of history length — while a summary has to cover
more the longer the session gets, with more chances to rewrite and lose
information.

## Key features

- **LLM-free** — compaction never invokes a model. No summarizer prompt, no
  inference latency, no model token spend; the compile is deterministic
  text processing.
- **Verbatim** — output contains only original tokens. Prior checkpoints
  are copied word for word by default instead of being re-summarized; opt-in
  `elidePriorCheckpoints: true` replaces prior summaries with recall pointers
  (see Prior checkpoint carry-over).
- **Deterministic** — the same messages + config always compile to the
  byte-identical checkpoint (proven by double-run selftests).
- **Measured** — 4,998 mixed messages compile to a ~28k-character checkpoint
  in ~0.4 s on the dev machine, byte-identical across runs (see
  Performance).
- **Fail-safe** — no keepID (or a failed outcome validation), no result:
  the host falls back to model compaction rather than persisting a broken summary.

## Performance

Single-threaded `node`, no model, no network. Measured on the dev machine
(Xeon W-2195, node v24.22.3) with synthetic mixed histories (user text +
assistant text + tool-call + tool-result, default config), best of 3 runs.
Input sizes are request-payload characters with ÷4 token estimates
(reproduce: `node scripts/bench.mjs`):

| History | Input | Checkpoint | Time |
| --- | --- | --- | --- |
| 999 messages | ~585k chars (~146k tokens) | 27,901 chars | 71 ms |
| 4,998 messages | ~2.9M chars (~0.7M tokens) | 28,105 chars | 395 ms |
| 9,999 messages | ~5.9M chars (~1.5M tokens) | 28,151 chars | 856 ms |
| 24,999 messages | ~14.6M chars (~3.7M tokens) | 27,983 chars | 3.1 s |

Two things to read off this table:

- Compile time scales roughly linearly with history size — the pass is a
  single deterministic walk, and every run above was byte-identical.
- Checkpoint size stays flat because the default `maxTokens` cap (8192 entry
  tokens) binds on every model window: bigger histories elide more rows,
  they don't emit more text. Opt-in `maxTokensRatio` (for example `0.04`,
  floor-guarded at `maxTokens`) raises the cap only on context windows above
  204,800 tokens if you want fuller checkpoints.

Cost shape (profiled 2026-11-22, 10k-message compaction): ~96% of the
time is the region compile (~70% of that is tokenization — counting is
the work, not waste), and the elision passes keep a running token total
rather than recounting per eviction. Mapping, framing, config hashing,
outcome validation, and snapshot retain together round to ~0%. The
hook additions cost one storage read plus microseconds per compaction
event and nothing per turn. Over-budget checks test the O(1)
length-density guard before tokenizing (semantics-preserving; see the
engine header), so small tool results skip counting entirely.

Caveats: synthetic repetitive text, one machine, one node version —
indicative, not a benchmark. Real sessions vary with text shape
(long tool outputs and base64 blobs cost more per message), but the
scaling shape (linear time, cap-flat output) follows from the algorithm,
not the input.

## Install

Requires OpenCode `v2.x` (live-verified on `v2.3.2`; compatibility
re-validated on `v2.6.6`).

```bash
opencode plugin add opencode-vcc-compaction
```

Or declare it in `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vcc-compaction"]
}
```

String and object forms can mix in one `plugins` array.

With options (all optional; defaults in Configuration below):

```jsonc
// opencode.jsonc
{
  "plugins": [
    {
      "package": "opencode-vcc-compaction",
      "options": { "maxTokens": 8192, "keepMessages": 6 },
    },
  ],
}
```

The package is self-contained: the adapter imports the engine from
`./engine/` inside the package, so it installs from npm alone.

From source instead: clone
`https://github.com/jwitmann/opencode-vcc-compaction` and register the
local path (`"package": "/abs/path/to/opencode-vcc-compaction"`)
in the same object form.

Optional `opencode.jsonc` addition — auto-compaction threshold:

```jsonc
{
  // Fire auto-compaction once history passes (window − buffer).
  // "99%" (fire at ~1% of window) is the demo-harness trigger for cheap
  // live runs (see examples/opencode.jsonc); the override mechanism
  // is threshold-independent, so leave the default in production.
  "compaction": { "buffer": "99%" },
}
```

### Background precompute (`compaction.background`) and recommended host config

**Recommended setting for VCC users:**

```jsonc
// Global ~/.config/opencode/opencode.json or project opencode.jsonc (TOP LEVEL,
// not nested under "agent")
{
  "compaction": { "background": false },
}
```

Restart OpenCode (server and running sessions) after changing this — host
compaction config and plugins load at startup. Host takes top-level `compaction`
settings from the last config file that defines a `compaction` block, so if a
project `opencode.jsonc` defines its own top-level `compaction` object, set
`"background": false` there too. Do **not** confuse this with
`"agent": { "compaction": { ... } }` — that configures the compaction *agent*
prompt/mode, not background precompute.

Why we recommend disabling it for an LLM-free compiler:

- Host background precompute exists to hide **LLM summarizer** latency and token
  cost. VCC compiles deterministically on local CPU with **zero model calls**
  (~0.25 s measured on 500 messages) — so precompute saves almost nothing.
- Host decides whether a cached precomputed slice is still "fresh enough" by
  measuring the tail with its capped text preview (tool results counted at up to
  1,250 chars each, reasoning ignored). Tool-heavy tails are therefore
  **massively underestimated**, letting a slice compiled many minutes and many
  turns ago pass the freshness check at cut time.

**What VCC does when `compaction.background` is left `true` (the bridge safety net):**

1. Host precompute calls the `compaction` hook on a prefix slice
   `messages.slice(0, l$)` and caches the result for a later cut. A static
   `native.messages` tail from a slice would freeze at precompute time, and on
   cache hit host native replay skips `<recent-context>` — silently dropping
   every row between the slice tail and the compaction row (the failure mode
   diagnosed in the [precompute tail-gap incident](https://github.com/jwitmann/opencode-vcc-compaction/blob/main/docs/research/background-precompute-tail-gap-incident.md)).
2. When VCC detects its input is a prefix slice of the session's live context,
   it compiles **100% of the slice** into the checkpoint (`keepIndex = 0`,
   `tailTokens = 0`) and returns a **non-native** result: `summary` is the full
   checkpoint, `native` is omitted, and `metadata` has **no** `keepID` key.
3. Host keeps its own slice-end anchor `keepID` and renders `<summary>` (our
   full VCC checkpoint) plus `<recent-context>`, which host rebuilds dynamically
   from session storage on every load for all rows from that anchor to the
   actual compaction row. **No rows between slice and cut vanish from context.**
   Still LLM-free and deterministic (unlike abstaining, which falls back to a
   model-written slice summary with the exact same `<recent-context>` bridge).

**Tradeoffs on those bridged cache-hit cuts (why `background: false` is preferred):**

- **Tool results in `<recent-context>` are truncated to their first 1,250 chars**
  (head-only, marked `[truncated]`; error results keep their full error message
  and tool-call input JSON is full). Reasoning is omitted, and `<recent-context>`
  lines do **not** carry VCC `(seq N)` pointers. Retrieve full tool bodies with
  `vcc_search` by content (and `vcc_recall`) while within the snapshot retention
  horizon (default 500 messages, last 60 with full tool payloads).
- **Compaction row `summary` holds the full checkpoint (~28 KB possible)**
  rather than the one-line label — non-native mode uses `summary` for both
  `<summary>` model content and the TUI compaction summary field, so TUI labels
  on bridged cuts are larger/multi-line.
- **`/vcc-status` `% saved` slightly overstates savings on bridge cuts** because
  the host-generated `<recent-context>` tokens are not counted in VCC's cut tally.
- Non-slice (full-context) cuts — including cuts where host discarded the cached
  slice — keep the normal verbatim `native.messages` window and one-line label.

### Native pressure knobs and VCC Brain coexistence

Pressure *triggering* belongs to OpenCode native config (`compaction.auto`,
`compaction.buffer`) — this plugin compiles any cut the host runs, and does
not install its own pressure scheduler or `context`-hook tool pruner. Note
the two distinct keep-tail knobs:

- Host `compaction.keep.tokens` is OpenCode's own retention knob around
  native summary compaction.
- Plugin `keepTokens` (below) sets the `keepID` cut of our self-contained
  `native.messages` window; host `keep.tokens` does not override `keepID`.

Background precompute and `compaction.background` behavior is documented in
[Background precompute and recommended host config](#background-precompute-compactionbackground-and-recommended-host-config)
above.

If VCC Brain (`opencode-v2`) is enabled alongside this plugin, Brain's
coexistence holster stands down its own compaction-hook prompt shaping and
ratio/hard-cap pressure requests while keeping its outputs-only `context`
TRIM (opt-in: `contextManagement.enabled`) and `compactOnComplete`
(`task-complete` idle cuts, which reach this plugin's `compaction` hook as
host manual cuts). This plugin leaves `context` messages untouched so
Brain's omission notices and `vcc-brain-read_omitted` handles stay intact
(details:
[`docs/research/pressure-policy-design.md`](docs/research/pressure-policy-design.md)).

## Configuration

Options are the engine budgets plus behavior (all optional, upstream
defaults shown). Unknown keys are ignored; non-positive or non-finite
numbers fall back to defaults.

| Key | Default | Meaning |
| --- | ------- | ------- |
| `maxTokens` | 8192 | total cap on compiled entry tokens |
| `maxTokensRatio` | 0 (off) | optional window-scaled checkpoint cap fraction in `[0, 1)`: effective `maxTokens` is `max(maxTokens, floor(limit.context × ratio))` — floor-guarded to scale up on large windows without shrinking below `maxTokens`; default `0` keeps static `maxTokens` with zero model lookups; positive `limit.context` cached 60s (32-entry LRU); missing/invalid limit or lookup failure falls back to static `maxTokens` (failures uncached) |
| `textTokens` | 8192 | per-block assistant text budget |
| `userTextTokens` | 16384 | per-block user text budget |
| `toolCallTokens` | 128 | tool one-liner budget |
| `toolResultExcerptTokens` | 256 | tool-result excerpt budget |
| `toolErrorExcerptTokens` | 256 | failure-result excerpt budget (larger: failures are not one recall away) |
| `toolResultPointerTokens` | off | success results over this token count collapse to a recall pointer; errors never collapse (remove the key to disable after setting it — JSON has no Infinity) |
| `includeReasoning` | false | keep reasoning blocks (else elided) |
| `hideTools` | [] | tool names dropped entirely |
| `noisePatterns` | [] | extra strip regex sources (strings) |
| `elideSourceKinds` | [] | message source kinds collapsed to recall pointers (applies to nodes carrying `source.kind`; latent until a producer sets one) |
| `toolKeyFields` | {} | per-tool key-arg overrides merged over engine defaults (e.g. `{ "mytool": "key" }`) |
| `toolArgTools` | [] | tools whose key arg stays in the one-liner; empty = engine default list |
| `elideCheckpointInjectedBodies` | true | collapse re-injected memory/rules spans inside prior checkpoint bodies to recall pointers (saves what the harness re-injects anyway; `false` keeps prior prose verbatim) |
| `elidePriorCheckpoints` | false | replace prior checkpoint bodies in the compiled prefix with one-line `checkpoint N` recall pointers (flattens multi-cut floor growth; prior summaries stay recoverable from snapshot checkpoint pinning, see Prior checkpoint carry-over); `false` copies their body entries verbatim (redundant inner framing stripped since 1.8.0) |
| `stripNoiseXml` | true | strip configured noise spans; `false` keeps them verbatim |
| `keepMessages` | 6 | trailing messages kept verbatim when positional cutting is active (setting a valid `keepMessages` without `keepTokens` disables the default `keepTokens` so explicit message-count requests win); turn-aware snap within `protectedTailEntries` applies to both modes |
| `keepTokens` | 2500 | token budget for the trailing verbatim window: selects `keepID` by backward token sum (minimum newest message, then the same turn-boundary snap and tool-pair closure as `keepMessages`); explicit `0` opts out to `keepMessages` |
| `protectedTailEntries` | 2 | newest N entries keep configured text budgets under cap pressure and drop last (soft: unprotected rows first); `0` restores legacy uniform behavior |
| `snapshotMaxMessages` | 500 | snapshot store keeps newest N messages across compactions, plus the newest 12 checkpoint rows outside that positional tail (subject to a 512,000-char pinned-body ceiling) |
| `snapshotFullPayloadMessages` | 60 | newest N snapshot messages keep full tool-result bodies (N counts message slots, not tool calls — ~9 tool-heavy turns at 60); older tool bodies age out to markers |
| `snapshotMaxSessions` | 20 | hot snapshot cache keeps newest N sessions in memory (older re-read from storage); sized from single-user history (≤19 distinct sessions/hour in 99.6% of hours) |

`noisePatterns` entries must be valid regex sources — an invalid one
throws loudly at setup, never a silent no-strip.

How the budgets behave:

- Every budget is enforced twice — by token count **and** by a
  `budget × 4` character ceiling (floor 32) — so pathological unbroken
  runs (base64 blobs, minified files) cannot bypass them.
- Tool calls are **always one line**: they are never rescaled. Truncation
  marks the cut with `...(truncated from seq N)`.
- Over-long tool results keep head and tail with an
  `...(elided from seq N)` middle (one marker whose tokens are reserved inside
  the shared budget, never stacked notices; tiny budgets below marker + 2
  tokens omit the marker rather than exceed budget; budgets `< 1` or non-finite
  pass text through unchanged), since the end (listings,
  logs) usually matters more than the middle. Truncated prose works the same way:
  assistant/user text keeps head and tail under the shared budget (the
  end is where questions, decisions, and commitments live), so nothing
  is ever silently head-cut; a body that already fits is kept whole
  with no marker.
- Under cap pressure the oldest **tool/result rows go first**
  (`[N tool/result entries elided: seqs a-b]`), then the oldest remaining
  entries (`[N earlier entries elided: ...]`) — tool calls can never squeeze
  the dialogue out. The newest `protectedTailEntries` text entries keep their
  configured text budgets while the prefix rescales, and drop last (soft
  preference: unprotected rows first, protected rows and the elision
  markers themselves only when nothing else can go, error rows never).
  The newest content always survives, and
  a `[cap enforced at N entry tokens]` footer says the cap bit.
- **`maxTokens` vs `toolResultExcerptTokens` for older tool bodies:** tool
  excerpt budgets are never rescaled under the cap — raising
  `toolResultExcerptTokens` alone under a fixed `maxTokens` mostly crowds more
  tool rows into whole-row cap elision (24 real-session offline replays at
  `maxTokens: 8192`: excerpt 256→1024 moved 1-cut-later full-body unreachable
  share from 59.83% to 61.52% and mean capped cuts from 63.6% to 80.3%). The
  lever that actually trades resident prompt tokens for full-body survival is
  a larger `maxTokens` (or opt-in `maxTokensRatio`): at 16384, 1-cut-later
  unreachable fell to 45.82–49.18% while mean checkpoint tokens/cut roughly
  doubled (~4.8k→~9.0–9.4k), and 2-cut-later unreachable still stayed ~70%
  (standalone snapshot bodies age out at `snapshotFullPayloadMessages`
  regardless). Data and limits: `docs/research/checkpoint-budget-body-survival-investigation.md`.
  `/vcc-status` per-cut `result-excerpted` and `tool-elided` counters show when
  this squeeze is biting.
- A single entry that still overflows the cap is never silently
  head-truncated: it keeps head+tail behind an explicit
  `[seq N: TAIL CUT — recall]` marker sized to the remaining cap (drawn
  from the filtered projection, so reasoning/tool/noise/source/checkpoint
  elision still applies), so the closing commitment survives and the gap
  reads as load-bearing (`recall` restores the rest). The tail claims the
  budget first — a complete closing sentence is never clipped by a head
  preview — and leftover slack expands the head. Only a cap below the
  floor of surviving markers + fail-open error rows + header + marker
  exceeds `maxTokens`.
- Dropped prior checkpoints never vanish silently: each leaves a
  `[checkpoint N]` line (N = 1-based ordinal among prior checkpoints),
  restorable via `checkpoint N` recall (summaries above `maxRecallTokens`,
  16,000 tokens by default, return their head plus an explicit budget-truncation
  notice — never a silent partial). The `@ seq N` form appears only when no
  ordinal is available.
- `keepMessages` counts request messages, not entries: the exact tail from
  `keepID` onward is appended to the native replacement window, and the
  checkpoint covers everything older (the summary is only the one-line row
  label). This is required because native replay does not read keepID-derived
  recent text. The cut snaps back to a turn boundary when a user message sits
  within `protectedTailEntries` behind it, then moves farther back if needed
  to keep every retained tool result paired with its structured assistant
  call. If that pairing has no valid identified boundary, the hook abstains
  rather than emitting a provider-invalid orphan result.
- `keepTokens` budgets that verbatim tail by estimated tokens
  (`estimateEntryTokens` on projected text) rather than message count, so
  six tiny turns and six fat tool turns are not given the same verbatim
  space. It retains at least the newest message and can exceed the budget
  by the bounded turn-boundary snap or tool-pair closure. When a budget
  walk reaches index 0 (whole list fits inside the budget), it defers to
  the positional `keepMessages` cut (non-empty tail whenever the list has
  more than `keepMessages` messages) rather than budget-forcing cut 0. Its
  default is `2500` while `maxTokensRatio` defaults to `0` (off), so the
  checkpoint cap stays at static `maxTokens: 8192` with zero model
  lookups. Opt-in `maxTokensRatio` can scale that cap with the model's
  context window; setting `keepTokens: 0` (or an explicit `keepMessages`)
  restores the pre-default `keepMessages: 6` cut on checkpoint text,
  `keepID`, and native window (`vccConfigHash` reflects the options hash).
  The `2500` default was chosen over the original `10,000` after offline G3
  replay and measured post-cut prefill reductions; see
  `docs/research/keep-tail-tier-a-live-verdict.md` (including its dated
  correction note).

### Prior checkpoint carry-over

Enable by setting `"elidePriorCheckpoints": true` inside your plugin's `"options"`
object in `opencode.json(c)` (`{"plugins": [{"package": "...", "options": {"elidePriorCheckpoints": true}}]}`)
and restarting OpenCode (for unreleased builds use an absolute local path as
`"package"`). Default `false` (`elidePriorCheckpoints` omitted or `false`) copies every prior
checkpoint body entries verbatim into the next checkpoint (matching upstream
`dsh-compaction-vcc` 2.1.0). Since 1.8.0, redundant inner framing of those prior
copies — inner `<compacted-checkpoint>` tags/preamble, repeated `RECALL:` guide,
inner compiler header line, and trailing inner cap-footer notices — is stripped
by default (no switch) while **every prior body entry stays byte-for-byte intact**.
That prevents nested wrapper/guide clutter and stale inner "cap enforced"
loss notices inside newer checkpoints without dropping summary content; non-standard
or quoted framing inside body entries is never touched and passes through verbatim.
Setting `elidePriorCheckpoints: true` still takes precedence and replaces the
whole prior body with one recall pointer. When budget cap pressure (`maxTokens`)
drops a checkpoint entry, the engine already emits its own `[checkpoint N]` drop line instead.

With `elidePriorCheckpoints: true`, before compiling the prefix the adapter
replaces each prior checkpoint body's text with one pointer line (keeping the
checkpoint source kind and durable seq/ordinal, so `engine/` is unchanged):

```text
[prior checkpoint N: summary elided from resident context — restore via vcc_recall type="checkpoint" id="N" or /vcc-recall checkpoint N; (seq N) details resolve only while retained in the snapshot horizon]
```

What this means in practice:

- **Flat resident floor** — each new checkpoint contains the current epoch's
  compiled entries plus pointer line(s) to prior checkpoint ordinal(s); old
  summary bodies leave resident context on the next cut. The marker uses
  `[prior checkpoint N: ...]` (never bare `[checkpoint N]`) so snapshot
  active-branch pointer closure does not pull old checkpoint bodies into fork
  seeds.
- **Stock-cap trade-off (why default stays `false`)** — in a pre-registered
  n=3/arm live pilot at stock `maxTokens: 8192` + `keepTokens: 2500`
  (`docs/research/stock-cap-cache-pilot.md`), `true` cut session uncached input
  by 23.1% and reduced first-step uncached input after cuts 2–5 by 60.6% on
  average while keeping 12/12 exact answers — but prior summaries left inline
  context, so the model needed ~1.3 extra quiz steps per trial
  (`vcc_search`/`vcc_recall`) to recover reference codes instead of reading
  them inline. Keep default `false` when inline carry-over matters more than
  cache prefill savings.
- **Recovery via snapshot checkpoint pinning** — `capSnapshotMessages` pins up
  to 12 checkpoint rows (by durable `vccCheckpointOrdinal`, never renumbered)
  outside the newest `snapshotMaxMessages` positional window, on top of whatever
  checkpoint rows already survive inside that window. Pinned outside-tail body
  text is bounded by a 512,000-char aggregate ceiling; when char budget binds,
  only the newest contiguous suffix of outside-tail checkpoints that fits is
  added — EXCEPT the single newest checkpoint outside the window is always
  pinned even if its body alone exceeds 512,000 chars, so an existing outside-tail
  checkpoint never yields an empty pin. Tail checkpoints never consume that
  budget. Pinning applies to snapshots in BOTH modes, improving plain
  `/vcc-recall checkpoint N` durability even with default verbatim compile.
- **Chain shape and navigation trade-off** — because each new checkpoint
  replaces its immediate predecessor's whole body (which itself held a pointer
  plus that epoch's delta), resident context carries only the latest summary
  delta and a link to `checkpoint N-1`. Older epochs are not inline: recall
  `checkpoint N-1` to read it (that recalled body in turn names `N-2`, so walking
  far back by recall alone takes multiple steps within the 12-checkpoint pin
  window), or use `vcc_search` to find keywords/summaries directly. You can also
  recall any retained ordinal directly (`vcc_recall` `type: "checkpoint",
  id: "<N>"`) without walking the chain.
- **Bounds and limits** — summary bodies are stored verbatim in the snapshot;
  plain recall of a summary over `maxRecallTokens` (16,000 tokens by default)
  returns its head with `recallSession`'s explicit budget-truncation marker and
  `truncated` indicator; long checkpoint bodies can also be paged or searched
  in windows via `vcc_recall` `query`/`offset` (see Commands). Once a checkpoint
  ordinal falls outside BOTH the outside-tail pin (12 rows / 512,000-char budget) and the
  `snapshotMaxMessages` tail, `checkpoint N` fails closed with
  `checkpoint N has expired (...)` and never substitutes another summary.
  Raw `(seq N)` and tool-payload horizons are unchanged. With default `false`
  (`elidePriorCheckpoints` omitted or `false`), prior checkpoint body entries
  stay byte-for-byte intact with redundant inner framing stripped since 1.8.0
  (so default output is not byte-identical to unstripped pre-1.8.0 frames). The
  flag is included in `vccConfigHash`; the always-on 1.8.0 framing strip adds no
  config key and does not change `vccConfigHash`.
  Full mechanism and offline measurements:
  `docs/research/prior-checkpoint-elision-verdict.md`. Live A/B pilot
  (`docs/research/elide-prior-checkpoints-live-pilot.md`, host v2.6.7,
  `deepseek-v4.1-flash`, n=3 per arm, isolated `maxTokens: 32768` carry-over
  regime, 5 cuts): reference checkpoint averaged 20.7% of verbatim chars
  (`tags = 1` vs `5`), first post-cut model-step context was 47.2% lower, and
  quiz exact answers tied 12/12 vs 12/12 with 0 fabrications (reference facts
  recovered via `vcc_search` / result recall within the 500-message snapshot;
  stock-8192 cap savings smaller). Default stays `false`.

## Seq pointers, recall, and search

`(seq N)` values are durable session-wide numbers assigned when each message
is first observed (never renumbered, never reused — `snapshot v2`); checkpoint
ordinals are durable the same way. Retention drops old messages but keeps
their numbers reserved, so recall of an evicted seq fails closed with an
explicit expired marker instead of returning a different event's content.
Snapshots that predate durable ids (v1/hand-written) stay searchable, but
positional recall against them is rejected as legacy-ambiguous. Every
checkpoint heads with a short RECALL guide naming the model tools below and
their bounded-retention wording.

Session forks and imports start under a new `vcc-snapshot/<sessionID>` key.
On a fork child's first cold write the parent snapshot is seeded up to the
fork boundary with the parent's full high-water counters, so inherited
`seq`/`result`/`checkpoint` pointers keep resolving to the same content
while child entries number above the parent. Host forks rename copied rows
(`<event>_<seq>`), so the seeded entries are re-keyed onto the child's fresh
IDs by order-preserving content match (aged tool results match by call
id/name), preserving inherited `vccSeq`/`vccCheckpointOrdinal` and preventing
duplicate copies on the first merge; new child turns still number above the
parent high-water. A default latest-row fork whose
boundary is the parent's final idle row can still seed when the host's active
context proves that row is newest and postdates the parent snapshot write.
That path seeds only the subset proven on the active branch (active-context
message/tool-result ids plus exact compiler-emitted pointer targets of
active checkpoints, never numeric-range gaps) while preserving the full
parent high-water counters, so stale reverted-branch entries retained in the
append-only parent snapshot are not copied. Otherwise the boundary must
itself be retained. A parent snapshot
that was itself quarantined (or carries untrusted/absent lineage, or a
namespace token that disagrees with inherited compaction metadata) is not
seeded. Fresh roots and seeded children carry an internal namespace token in
the synthetic checkpoint's `providerMetadata` so fork/import can prove matching
numbering origin.
If no usable parent snapshot exists (import, storage loss, unprovable or
unretained boundary, unknown/missing revision), inherited checkpoint
references are
quarantined: counters are
reserved above the largest referenced number so old pointers expire, or —
when bounds cannot be proven — numbered recall is disabled while
`/vcc-search` keeps working. `/vcc-status` reports the lineage state.

On a `seeded` fork child, an expired `type: "seq"` recall miss whose seq is in
the child's persisted `lineage.seededSeqs` allowlist (originally inherited at
seed time and since evicted from the child's bounded snapshot) is also looked
up **read-only** in the parent's current snapshot — only when child and parent
share the same non-quarantined namespace and `numberedRecall` is enabled. A
full non-truncated hit returns exact parent content with an explicit
  `[provenance: ...]` trailer, and `/vcc-recall` and plain `{type, id}`
  `vcc_recall` return identical text (windowed `query`/`offset` calls skip this
  fallback). Anything partial or budget-truncated, parent-missing, outside
`seededSeqs` (including parent rows created after the fork), `not found`,
quarantined/untrusted, or on `seeded` envelopes written before `seededSeqs`
existed abstains to the normal child expired receipt. Nothing is written back.
Snapshot retention merges continuous full-window refreshes in request order so
when the host window exceeds `snapshotMaxMessages` the cap keeps the true newest
slice without renumbering surviving `vccSeq` values; refreshes where a retained
item left the host request keep the append-prefix merge order.

## Commands

Server slash commands (plus the `./tui` companion below):
`/vcc-recall`, `/vcc-search`,
`/vcc-status`, `/vcc-compaction`. Command invocations cannot read history directly, so the
`context` hook (with `compaction` as backup) persists a cleaned snapshot
of the session's messages to `ctx.storage` (`vcc-snapshot/<sessionID>`,
growth-guarded by exact retained-content comparison when cached payloads are
available). Id-less tool results dedupe by call identity; recognized replayed
checkpoints dedupe by content. Failed/malformed cold reads skip replacement
writes, and a keyed semaphore serializes each session's full read/merge/write
transaction. The commands read that snapshot. Single writes over ~1MB log a warn tripwire (per-session
max/trip stats live under `vcc-stats/`). A snapshot written on every
context event is fresh enough for recall/search; `/vcc-status` reports
its age.

- `/vcc-recall <seq selection> | result <ref> | checkpoint <ref>` —
  restore retained original content, e.g. `/vcc-recall 3-7`,
  `/vcc-recall result 3`, `/vcc-recall checkpoint 1`. Replies with the
  recalled text plus an event/token count header. Tool-result payloads older
  than the newest `snapshotFullPayloadMessages` message window return an
  explicit `[payload aged out]` marker rather than a misleading successful
  empty body. Default raised from 20 (~3 tool-heavy turns of unaged tool
  bodies) to 60 (~9 turns, ~590 KB benchmark envelopes under the 1 MB warn
  marker); see `docs/research/tool-payload-horizon-verdict.md`.
  When no snapshot exists yet, `/vcc-recall` and `vcc_recall` (and the search
  pair below) all use the exact phrase `no retained snapshot for this session`
  (commands use the standard `**/vcc-recall**` and `**/vcc-search**` headers followed by an em dash and the same text); storage
  read failures stay distinct (`snapshot read failed, try again in a moment`).
  Evicted/expired seq misses fail closed with a single consolidated
  `has expired`/`have expired` string (at most 12 seqs listed plus `(+K more)`)
  stating re-compacting cannot restore bounded snapshot content; `not found`
  beyond the high-water stays distinct.
  Checkpoint rows get extra snapshot retention beyond `snapshotMaxMessages`:
  up to 12 checkpoint rows are pinned outside the positional tail (512,000-char
  budget on pinned bodies, newest outside-tail checkpoint always pinned), after
  which evicted ordinals still return `checkpoint N has expired (...)`. See Prior checkpoint
  carry-over for the `elidePriorCheckpoints` option built on this pinning.
- `/vcc-search <keyword-or-regex>` — e.g. `/vcc-search login`.
  Replies with `(seq N)` hits plus a recall call-to-action. Matched lines longer
  than 800 characters render a compact window around the first match (regex or
  literal, ≤700 characters with `[chars A-B of L]` labels and surrogate pairs
  kept whole), with every hit block budgeted by the engine's `truncateTokens`;
  when hits are omitted (hit cap or budget exhaustion), the reply replaces the
  unconditional "full original content" recall footer with the concrete
  `afterSeq=<last seq>` cursor for `vcc_search` plus `vcc_recall` `query`/`offset`
  guidance for cut blocks or long lines; non-cut windowed long lines keep the
  `query`/`offset` footer. Short-line searches with no cuts keep byte-identical
  engine output.
  When the stored
  snapshot's recall horizon is partial (evicted seqs, aged tool bodies, or
  inherited/unnumbered lineage), both `/vcc-search` and `vcc_search` append a
  `[search scope: retained snapshot only — horizon partial...]` note so 0 hits
  is not mistaken for proof of absence from full session history.
- `vcc_recall` / `vcc_search` model tools (namespaced to avoid collisions,
  registered only when absent) — the same snapshot readers as the slash
  commands, but results return directly to the model. `vcc_recall` takes
  `{ type: "seq" | "result" | "checkpoint", id, query?, offset?, contextChars? }` (e.g.
  `{ type: "seq", id: "3-7" }`, capped at 4000 input characters / 6000 seqs
  before expansion). `type` and `id` are the only required keys. Plain
  `{type, id}` calls match `/vcc-recall` and head-truncate bodies past the
  recall token budget (`budget-truncated` header). For very long retained
  messages (e.g. minified JSON or single-line logs longer than ~16 KB), optional
  `query` (case-insensitive **literal** substring, 1–500 chars, never regex) and
  `offset` (non-negative integer UTF-16 char offset into projected message text,
  excluding the `[seq N: role]` header) return bounded windows with exact
  `[window: seq N chars A-B of L; ...; next offset=B]` trailers appended to the
  text. By default `query` searches at or after `offset` and returns a **forward
  slice** starting up to 240 chars before the match — the forward slice runs up
  to ~24,000 chars (or the token budget / message end), NOT a tight ±240-char
  window; omitting `contextChars` leaves this forward-paging behavior unchanged.
  To get a **tight symmetric window around each match** (e.g. checking whether a
  token occurs across a seq range without pulling full bodies), pass optional
  `contextChars` (integer 0–4000, **requires `query`**): the window spans from
  `max(0, matchStart - contextChars)` to `min(L, matchEnd + contextChars)`
  (clamped by budget; `contextChars: 0` returns just the exact matched substring).
  `contextChars` works across a seq range like `id: "3-30"` in one call (under very
  small direct-JS token budgets, context on each side is symmetrically tightened
  so the match span itself is always inside the window). With `query` +
  `contextChars`, `next offset` is `max(emittedWindowEnd, matchEnd)` capped at `L`,
  so it is **always strictly greater than the input `offset`** (never loops on the
  same match); continuing `query` from that cursor skips occurrences starting
  inside the trailing context. For byte-contiguous lossless text concatenation
  paging, use `offset`-only windows. `offset` alone pages straight from that char
  offset. Passing the returned `next offset` as `offset` continues with no
  skipped non-whitespace characters (slices further cut by a small token budget carry
  `...(truncated from recall budget)` after the reported original-text range).
  Distinct non-error receipts report `query not found at or after char offset`
  (`missing: 0`) and `past end of message`; the tool schema rejects negative or
  non-integer `offset`, empty or >500-character `query`, and `contextChars` outside
  0–4000 or non-integer at decode time, while direct `recallFromSnapshot` JS callers
  (and `contextChars` passed without `query`) receive `[invalid recall window: ...]`.
  Window trailers are budget-reserved and capped within the recall budget (if
  trailers themselves exceed that reserve the reply flags `budget-truncated`
  and advises narrowing seq ranges). Under an extreme tiny-budget char-ceiling
  cut inside a pure leading whitespace run, an explicit non-range
  `whitespace-only cut skipped chars A-B` receipt advances `next offset` to the
  first non-whitespace character (all skipped characters are reported as
  whitespace, 0 non-whitespace skipped) instead of claiming a slice range. Expired/evicted seqs still fail closed, and
  windowed calls read the session's retained snapshot only (they skip the
  fork-parent full-verbatim fallback). Expired or legacy
  references fail closed with an explanatory message instead of guessed
  content. `vcc_search` takes `{ pattern, afterSeq?, allOf?, contextLines? }` (evaluated synchronously —
  prefer plain keywords and simple regexes). `pattern` is required; `afterSeq`
  (optional non-negative safe integer, validated at tool decode and in JS) is an
  exclusive durable seq lower bound. Omitting `afterSeq` runs the default first
  page (up to 50 hits / 16k tokens). Passing `afterSeq: N` returns matching
  events with `seq > N` sorted by ascending `seq` — so pages never depend on
  retained array order (e.g. pinned checkpoints) — with an explicit page receipt:
  `next afterSeq=<last seq>` when events remain above the cursor, or
  `no next afterSeq` once all matching events in that range have been listed
  (`[search page complete through end of retained snapshot: ...]`). Walk from the
  first page's advertised `afterSeq=` (or `afterSeq: 0`) and keep passing the
  returned `next afterSeq` until `no next afterSeq` to enumerate every matching
  retained event with zero duplicates and zero skips — cursors always advance
  strictly even when a tiny page budget cuts a hit block (a non-paged reply cut
  only by block budget with zero omitted events gives `vcc_recall query/offset`
  guidance instead of an unnecessary cursor hop). Page mode also emits
  `budget-cut block(s) at seq ...` (those bodies were cut on the page; read them
  via `vcc_recall type:"seq"`) and `per-event line cap on seq ...` (>10 matching
  lines in one event — page that single message with `vcc_recall query`/`offset`).

  Optional `allOf` (array of **1–8** **literal** substrings, each 1–500 chars,
  **never regex**) restricts hits to events that match `pattern` on some line
  **and** contain every `allOf` term anywhere in their projected message body —
  on the **same or different lines** and within the **same event** (terms in two
  separate events never combine). Matching uses **lowercase substring**
  (`toLowerCase().includes`, the same rule as plain keyword `pattern` — not full
  Unicode `/iu` regex folding, so e.g. `ς` and `σ` are distinct in `allOf` even
  when a regex `pattern` matches both). `\r` is stripped from each term before
  matching (projected text has `\r` removed, so `"alpha\r\nbeta"` matches as
  `"alpha\nbeta"`); all other whitespace is kept **literally** — leading/trailing
  spaces are not trimmed, and whitespace-only (or `\r`-only after normalization)
  terms are rejected. Invalid `allOf` (`[]`, >8 terms, `""` or whitespace-only
  terms or terms >500 chars, non-strings, non-array, sparse arrays, or `null`) is
  rejected at tool schema decode where applicable (whitespace-only / `\r`-only
  terms pass schema length bounds and return a clean `vcc_search failed:` string
  at runtime); direct `searchSnapshot` throws. Omitting `allOf` (or passing
  `allOf: undefined` in direct JS calls) leaves search output byte-identical.

  What the searched body contains: `projectMessageText` output — text and tool
  output text plus structural headers/labels. Notably `[tool-call <name>]`
  headers on assistant tool-call blocks ARE included (so `allOf: ["shell"]` can
  match a `shell` tool-call name from that header), whereas `tool-result` part
  names are dropped; synthetic labels like `[tool-result]` and JSON-serialized
  keys/punctuation also match. Conjunction is per message (`seq`), so a
  multi-result `tool` message can satisfy `pattern` on one result and an `allOf`
  term on another.

  Use `allOf` for cross-line AND questions like "which logs contain `X` on one
  line and `Y` 80 lines later?" in ONE `vcc_search` call instead of searching
  one token then fan-out recalling candidates to verify. `allOf` composes with
  `afterSeq` paging (pass the **same pattern and allOf** on follow-up pages;
  non-paged cut and seq-collision notes are disclosed on `allOf` runs, and
  legacy non-paged cut notes never recommend unavailable `type:"seq"` recall).
  Horizon limits are unchanged: aged tool bodies and evicted seqs never match.
  `allOf` renders only lines matching `pattern` (up to the per-event 10-line
  cap), never the `allOf`-only lines or full bodies. **One-call ID tip:** when
  you want an ID on a header line plus other tokens, put the header label (e.g.
  `job_id=`) in `pattern` and the other tokens in `allOf` — `vcc_search` prints
  the identifier lines for the exact joint hits in one call with zero recalls
  (offline `npm run bench:allof`: 778 raw search-text chars for 8/8 exact IDs vs
  14,458 for the plain-`contextChars` pipeline and 2,247 for 2-call `allOf` +
  tight recall; raw search text is not printed model-context bytes inside Code
  Mode — live context-byte evidence below). For off-line text otherwise, pair
  with a follow-up `vcc_recall` using `contextChars` for tiny match windows.
  Live pre-registered A/B on `opencode-go/deepseek-v4.1-flash` (OpenCode v2.7.0,
  wide cross-line conjunction regime where `pattern` alone matched 35/40 shell
  and 16/20 read logs, `contextChars` present in both arms, `n = 4` pairs):
  returned **`LIVE_SUPPORT`** — exact 4/4 vs 4/4 with 0 fabrications in either
  arm, **51.01%** lower `vcc_search`/`vcc_recall` context bytes (38,903 vs
  79,411 B), and 4/4 paired byte wins; treatment used `allOf` on all 3 queries
  in every trial. Scope is cross-line conjunction over wide candidate sets,
  not single-keyword search (`docs/research/allof-search-live-pilot-verdict.md`).

  Optional `contextLines` (integer **0–10**, default **0** = matching lines
  only, byte-identical output) also renders up to `contextLines` surrounding
  **non-matching same-event** neighbor lines around each shown match, prefixed
  `N-` (matching lines stay `N:`). Windows merge without duplicates and
  never cross event boundaries; extra pattern-matching lines beyond the
  10-line per-event display cap are omitted from context rather than printed
  as `N-`. Neighbor lines longer than 800 chars render a sanitized head
  window (`[chars 0-B of L]`), and each hit block renders at most **30**
  match+context lines total (all shown matches kept, context nearest to
  matches kept). Per-block match priority: enriched context is
  emitted whole-block only when it fits the page budget remaining for that
  block without cutting it; otherwise THAT block falls back to its exact
  match-only rendering (so context never cuts its own block's match lines).
  Because earlier enriched blocks spend more of the shared page budget,
  later hits CAN be cut sooner than with `contextLines: 0`, so page
  boundaries/`next afterSeq` values can differ — a full `afterSeq` cursor
  walk still enumerates every matching seq once with zero skips or
  duplicates. It composes with `allOf` and `afterSeq` paging — pass the
  same `contextLines` on follow-up pages — and appends a `[context lines: ...]`
  footer note explaining the `N-` prefix. Omitting it or passing `0` keeps
  every byte unchanged; invalid values fail schema validation (or throw in
  direct `searchSnapshot`, caught by the tool into a `vcc_search failed:`
  string). `contextLines` is an opt-in retrieval-ergonomics addition (ported
  from DSH's `contextLines` PR direction onto `searchSnapshot`), not yet live A/B
  tested here — default `0` costs nothing.

  Both tools set `options.codemode.pinned: true` so their full signatures
  stay in the host Code Mode catalog. Inside a Code Mode `execute` script,
  `await tools.vcc_recall(...)` and `await tools.vcc_search(...)` resolve to a
  `string | null` (return that string directly, not `{ content }`); the same
  text is what plain tool results carry.
  Live behavioral check on `deepseek-v4.1-flash` (within the retained, unaged
  snapshot — `snapshotFullPayloadMessages: 500`, no compactions): on a
  non-narrowable ordinal-rank task, 4/4 pre-registered trials walked `afterSeq`
  across 3 pages to `no next afterSeq` and returned 16/16 exact recalled tickets
  with 0 wrong guesses (`docs/research/afterseq-rank-live-verdict.md`); when known
  substrings allowed narrower searches, models often narrowed instead of paging
  (`docs/research/afterseq-live-paging-verdict.md`).
  On legacy unnumbered snapshots the cursor uses positional fallback seqs, is
  labeled `legacy` with a note that `type:"seq"` recall is unavailable on legacy,
  and its cut/cap notes advise narrowing the pattern instead. Colliding seqs
  (e.g. legacy positional fallback colliding with a later `vccSeq`) are
  deduplicated one entry per seq (last-wins, matching `eventAt`/`vcc_recall`
  resolution) with an explicit `seq collision note` receipt so a cursor
  boundary never drops a colliding event. Exhaustiveness
  is scoped to the retained snapshot, not full session history: if horizon is
  partial (`horizon partial` note above), evicted seqs and aged tool bodies are
  outside that completeness claim. Compaction without durable snapshot numbering abstains for host
  fallback rather than installing a positionally numbered checkpoint.
- `/vcc-status` — engine revision, resolved config
  (`maxTokens`/`keepMessages`/reasoning/hide/noise/tail-protect counts), per-session
  compaction switch state, cut history (one line per recent cut: age,
  message→entry ratio, saved percentage, kept-tail tokens (`tail <n> tok`
  when recorded), cap/fail-open flags, optional per-cut body-loss counters
  (`result-excerpted <n>` = surviving tool-result entries carrying the middle-elision marker in that cut (tiny excerpt budgets omitting the marker are not counted),
  `tool-elided <m>` = low-value (tool/result/media/note) entries whole-elided under the cap, and `aged refs <k>` =
  distinct `result N` handles in the checkpoint whose snapshot tool bodies have
  already aged out; recorded wrapper-only in cut history and omitted on legacy
  cuts, zero effect on checkpoint text or token ratios), plus a
  cumulative session-saved percentage; stored under
  `vcc-cuts/<sessionID>`, last 10 cuts stored with the 3 newest shown,
  totals cumulative so trimming never loses the session percentage), and snapshot
  freshness (version, message count, lastID, age).
  Also reports a `recall horizon:` line (`oldestSeq`, `nextSeq`,
  `retainedMessages`, `fullToolResults`/`agedToolResults`, `evictedSeqs`, and
  `coverage=full|partial` with reasons), computed from stored snapshot fields
  only (saved-% math and stored envelope shape unchanged).

- `/vcc-compaction [on|off]` — per-session switch for deterministic
  compaction (stored under `vcc-switch/<sessionID>`, defaults on).
  Bare invocation reports state; `off` makes the hook abstain (host
  native fallback) while snapshots keep running, so recall/search
  still work when re-enabled. A child session without its own key
  inherits the nearest explicit ancestor state at compaction time
  (walking `parentID`, or the fork source `info.fork.sessionID` when
  `parentID` is absent; subagent children have no command surface to
  set their own), and no explicit key anywhere keeps the default on.
  Status and bare `/vcc-compaction` report the session's own key.

Results travel as an RPC event the TUI companion renders: each command
emits `rpc.opencode-vcc-compaction.replied` and returns void with no
prompt call, so there is no model turn and no chatter — the TUI toasts
short replies and dialogs long ones (see `./tui` below). This requires
the companion: add the package to `cli.json` `plugins`. Without a
connected TUI the emit goes nowhere and the reply is silent — by
design (no wake), so non-interactive use stays quiet. Only when RPC
itself is unavailable (or an emit fails) do replies fall back to
`session.prompt`, where the agent presents them.
A nothing-to-do stays silent (log line only, never an empty agent turn);
a storage read failure replies explicitly ("snapshot read failed, try
again in a moment"), never a misleading "none yet". Unexpected command
errors attempt a visible "command failed, try again" prompt reply before
giving up to the log.

## TUI companion (`./tui` export)

`tui.tsx` listens for the reply event and renders it immediately: short
replies as toasts, long ones as large centered dialogs. No keymap
commands — none are needed, since the event carries its session. Add
the package to `cli.json` `plugins` (same package, `./tui` entrypoint;
TUI-only surface, also works against a remote server). The reply itself never lands in the transcript;
the companion is the quiet visible channel.

## Message mapping

OpenCode parts map to compiler blocks as follows: text → text; reasoning
→ reasoning (elided unless `includeReasoning`); tool-call → one-liner
(`arguments: JSON.stringify(input)`, unparseable input falls back to
name-only); tool-result → single text block via projection (json →
compact `JSON.stringify`, text → as-is, error → `[error] <message>` (host
error objects surface `error.message` plus non-empty content text; legacy
scalar errors keep `[error] <value>`), content →
`TextContent` joined / `[file name]` / `[type]`); media → image iff
`mediaType` starts with `image/`, else document; a sole text `compaction`
(optionally accompanied by transient `effort`) → synthesized checkpoint node,
as does a replayed native window (plain user message carrying the
  `<compacted-checkpoint>` tags plus the compiler header line — tags alone stay
  prose) — prior checkpoints carry over verbatim either way by default
  (`elidePriorCheckpoints: true` replaces prior bodies with recall pointers in
  the compiled prefix, without changing `toNode` tagging). Mixed
text/tool/media or opaque/encrypted compactions in the compiled prefix make
the adapter abstain; the exact raw tail preserves them. System-role messages
are skipped; `effort` parts are dropped but the message shell is kept with
empty content, so seqs still align.

## Tokenizer

Character-class heuristic, verbatim from upstream: ASCII letter runs and
digit runs count as one token each, punctuation is per-character,
whitespace is free, and CJK-density characters (CJK, kana, hangul, Thai,
Lao, Indic scripts) carry extra weight. Every cut lands on a code-point
boundary — emoji and astral characters always survive intact. ANSI escapes
and control bytes are stripped deterministically before counting.

## Layout

- `index.ts` — thin Effect wiring only (`Plugin.define` + `Effect.fn` +
  `session.hook` + `command.transform`). No logic beyond config →
  `compileCompaction` → assign (one-line summary plus a self-contained
  native window: checkpoint + exact keep tail), growth-guarded snapshot remember, RPC
  reply emit with prompt fallback, and the four `/vcc-*` command
  registrations.
- `adapter.mjs` — pure mapping + compile (unit-tested, no host). See its
  header for the vocabulary mapping (tool args, tool-result projection,
  checkpoint synthesis, skip cases, tool-link seam).
- `snapshot.mjs` — snapshot store + command policy (clean/build,
  growth-guarded write check, recall/search arg parsing, selection
  resolution, reply formatters, status text). Unit-tested; the only
  module `index.ts` imports command-side.
- `events.mjs` — reply-event contract (`rpc.opencode-vcc-compaction.replied`
  type string + payload build/validate); the single source of truth both
  `index.ts` and `tui.tsx` import.
- `tui.tsx` — the `./tui` companion (toasts short replies, dialogs long
  ones; passive listener, no keymap).
- `engine/` — the VCC reference engine, ported from upstream with
  documented fork deviations recorded in each file's header (`tokenize`,
  `compile`, `recall`, `session-compat`, `search`). Ships inside the npm
  tarball as published.
- `selftest.mjs` + `engine/selftest.mjs` + `wiring-selftest.mjs` +
  `fidelity-selftest.mjs` — adapter/command vectors, engine stage vectors,
  real `Plugin.effect` wiring with stubbed host/storage, and the frozen
  compile → retain → recall round-trip corpus. `npm run test` runs the
  plain-Node suites; `npm run test:wiring` runs the TypeScript-dependent
  wiring suite on Node 26.
- `examples/` — scratch project registering the repo root with a cheap
  `compaction.buffer` trigger for live runs (never run from a real project).
- `scripts/` — release + changelog flow (tag-triggered publish), the
  pre-publish clone check (`clone-check.mjs`), the perf bench
  (`bench.mjs`, behind the Performance table), and the retention gate
  (`bench-retention.mjs`, behind Verify).
- `docs/research/` — verdicts grounding the release claims.
- `archive/` — frozen history, not maintained: the closed probe harness,
  the deciding spec, the reuse inventory, and the port plans. Do not extend.

## Verify

```sh
npm run typecheck   # index.ts syntax + tsc server plugin + TUI companion
npm run test        # plain-Node engine + adapter/snapshot + fidelity selftests
npm run test:fidelity # frozen round-trip fidelity corpus (also in npm test)
npm run test:wiring # plugin-wiring selftest (Node 26 native TypeScript support)
npm run lint        # JS/TS lint (Biome)
npm run bench:retention  # retention gate: planted probes must survive the cut
npm run replay:pressure # deterministic offline G3 tail-budget counterfactual replay
npm run prove:recall    # deterministic offline recall-losslessness + expiry proof
npm run prove:checkpoints # deterministic offline prior-checkpoint elision floor + pin-recovery proof
npm run lint:md     # markdown lint over the tree
```

Live compaction runs only with explicit approval + explicit `--model`,
from the scratch project, never a real one. `scripts/probe-live-recall.mjs` is an
opt-in live recall probe harness (dry-run by default — never wired into tests):
passing both `--model provider/model` and `--yes-live` runs chained manual
compactions with `examples/opencode.jsonc` left untouched, deletes scratch
canaries before quizzing on a file/shell-denied agent, and writes version-stamped
JSONL lines to `docs/research/live-evidence/` (raw exports under gitignored
`.dev-framework/live-runs/`). Run it only with explicit approval.
For the end-to-end pressure/horizon tuning chronology, pre-registered-vs-executed
audit, and verification links, see
`docs/research/pressure-and-horizon-tuning-retrospective.md`.

Cut-policy changes must keep the retention gate green:
`scripts/bench-retention.mjs` plants unique probes (decisions, file
paths, error signatures, a user correction) in the cut region of a
synthetic history and reads the emitted self-contained native window
(checkpoint + exact kept tail), under the default config and a tight
`maxTokens=800` cap. Every probe must survive under the default
config; error probes must have structured error rows in the cut and survive
whole under the cap with the fail-open path engaged (`keptErrorWhole > 0`).
The same gate runs in CI after the unit/wiring suites.

## Status and limits

- Ships the hook + four server slash commands
  (`/vcc-recall`, `/vcc-search`, `/vcc-status`, `/vcc-compaction`) plus the `./tui`
  companion that renders their replies quietly. `(seq N)`
  pointers are 1-based ordinals over the compiled messages (skipped
  messages consume no seq); recall/search resolve them against the
  per-session snapshot.
- Multi-result tool messages keep the scalar first non-empty result id for
  compatibility and expose all non-empty result ids via `toolCallIds` when
  multiple are present; every call points to the same whole-message result seq.
- With host `compaction.background: true` (default on; verified in v2.5.x–v2.7.0), cached-slice cuts
  use the non-native bridge whose `<recent-context>` tail truncates tool
  results to 1,250 chars; set top-level `"compaction": { "background": false }`
  for verbatim native cuts on every compaction (see
  [Background precompute and recommended host config](#background-precompute-compactionbackground-and-recommended-host-config)).
- `effect` comes from the host instance — declared as peer
  (`effect ^4.0.0`, `@opencode/plugin ^2.0.0`), never bundled.

MIT licensed — see [`LICENSE`](https://github.com/jwitmann/opencode-vcc-compaction/blob/main/LICENSE).

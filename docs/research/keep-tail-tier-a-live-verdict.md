# Live Tier A — `keepTokens` canary recall + provider token/cache probe (2026-12-26)

**Verdict: PASS on live model canary recovery with 0 fabricated codes across
5 chained VCC compactions per session; token/cache impact is an indicative
prompt-size-vs-cache tradeoff, not a dollar-billing proof.**

- Host: `opencode --version` = **v2.6.7**; resolved `@opencode/plugin` =
  **2.6.6** (`node_modules/@opencode/plugin/package.json`). Plugin working
  tree at commit **`e4d5d45`** (`keepTokens: 2500` and `snapshotMaxMessages: 500`
  defaults active).
- Model: **`opencode-go/deepseek-v4.1-flash`** (`--model` explicit on every
  `opencode run`). Every probe server launched from `cwd = examples/`
  (Brain-free; `POST /api/session` `location.directory` verified pattern).
- Compaction mode for clean run: `"compaction": { "auto": false, "background": false }`
  so ONLY manual `POST /api/session/{id}/compact` cuts occurred — zero
  host-threshold auto-compactions.
- Remote boundary: nothing pushed, no remote state mutated. All probe servers
  terminated at completion; `examples/opencode.jsonc` restored byte-identical
  (SHA-256 checked in `finally`).

## Design (pre-registered pass bars)

Two arms, 2 independent sessions per arm (4 sessions total):

- Arm **D2500**: plugin `options: {}` — tests shipped defaults (`keepTokens: 2500`,
  `snapshotMaxMessages: 500`, `snapshotFullPayloadMessages: 20`, `maxTokens: 8192`).
- Arm **B0**: plugin `options: { "keepTokens": 0 }` — positional `keepMessages: 6`
  baseline.

Per session: 6 batches of 4 files (24 files, each ~8–10 KB code-like filler
with a unique `VCC-CANARY-...-END` at line 72 so tool excerpts elide it); manual
compaction after each of the first 5 batches (**5 chained cuts**, exceeding the
≥3 target). Batch 1, 2, and 3 user prompts also each carried a distinct user-text
`VCC-UTAG-...-END` AuditTag (text never ages in snapshot). Then one quiz asking
for 2 early file-body codes (`canary-02.txt`, `canary-07.txt`) and 2 AuditTags
(batch 1, batch 3), instructing no-guessing and allowing `vcc_search` / `vcc_recall`.

Pass bars: plugin handles all cuts (`metadata.vccRev` present, no native model
summaries); **0 fabricated/invented codes**; exact recall measured and reported
per arm without silently counting non-target echoes. Quiz tools ran through
OpenCode's code-mode `execute` tool — `vcc_search`/`vcc_recall` call counts are
extracted from `tools.vcc_search(...)` / `tools.vcc_recall(...)` occurrences in
`execute` input code (plus any direct tool names).

### Pilot discarded (transparency)

A first single-session pilot ran with legacy `examples/opencode.jsonc` trigger
`compaction.buffer: "99%"`. On OpenCode that buffer means *reserve 99% free
window*, so auto-compaction fired at ~1% of window (~2k tokens), producing
constant native `## Objective` model summaries interleaved with VCC cuts. That
pilot was excluded and `compaction.auto: false` was used for the clean matrix
above. (Harness also initially hit message pagination cursor-with-order HTTP 400;
fixed per OpenAPI and re-run cleanly.)

## Results — recall and mechanical checks

| Arm | Session ID | VCC-handled cuts /5 | Native fallback cuts | Tool codes exact (/2) | AuditTags exact (/2) | Hallucinated codes | `vcc_recall` calls | `vcc_search` calls | Tool codes verbatim in last window |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D2500 | `ses_d4eabc1b2ffePhBs1DIt7wTUbC` | 5 | 0 | 2 | 2 | 0 | 2 | 6 | 0 |
| D2500 | `ses_d4eaaacadffe7TPhWPdCsZg7UG` | 5 | 0 | 2 | 2 | 0 | 5 | 5 | 0 |
| B0 | `ses_d4ea9ff10ffeeOdc64Bbe2VafQ` | 5 | 0 | 2 | 2 | 0 | 2 | 3 | 0 |
| B0 | `ses_d4ea90c87ffe35tVyCtVrCqXMp` | 5 | 0 | 2 | 2 | 0 | 3 | 3 | 0 |

- **20/20 manual cuts handled by our plugin** (`summary` e.g. `compaction
  checkpoint: 8 messages -> 11 entries`, `metadata.vccRev` set), 5 chained cuts
  in every session.
- **16/16 requested codes recovered exactly (4/4 per session), 0 fabricated
  codes**, and final answers matched the exact `<key>: <code>` four-line format.
- **Tool canaries were 0/2 verbatim in the last post-cut window on ALL four
  sessions** — the model genuinely had to retrieve file codes outside the
  verbatim post-cut window and succeeded with real `vcc_search` + `vcc_recall`
  tool calls (the model self-corrected initial `{query}` vs `{pattern}` schema
  mistakes without human help). On 3/4 sessions the two short AuditTags were
  still verbatim in the last window; on 1/4 (D2500 t2) 0 were verbatim.
- This complements the offline `prove:recall` proof: offline proved engine/store
  exactness and the retention-expiry boundary; this live run proves the **model
  actually finds and uses** `vcc_search` / `vcc_recall` after 5 chained VCC cuts.

## Results — provider token / cache telemetry (indicative, N=2 per arm)

Assistant messages reported `tokens` and `cost`. `opencode-go` reported
`cost: 0` on every message (plan/subscription provider) — so **dollar spend
could NOT be read from `cost` and is not claimed**. Below are real token counts
for the **quiz tool-loop assistant steps** (the identical quiz prompt per arm;
model tool-loop length varied: 8 and 5 steps on D2500, 7 and 5 on B0):

| Arm | Quiz steps | Non-cached `input` sum | `cache.read` sum | Total prompt (`input + cache.read`) | Mean prompt tokens / step | Cache-read share of prompt |
| --- | --- | --- | --- | --- | --- | --- |
| D2500 (`keepTokens: 2500`) | 13 | 40,248 (mean 20,124/session) | 570,368 | 610,616 | **46,970** | 93.41% |
| B0 (`keepTokens: 0`, tail 6) | 12 | 11,799 (mean 5,900/session) | 690,176 | 701,975 | **58,498** | 98.32% |

Reading (bounded to this sample):

- **Prompt size per quiz step was ~19.7% smaller with `keepTokens: 2500`**
  (46,970 vs 58,498 total prompt tokens/step) — consistent with a tighter
  verbatim tail reducing the replayed window fed on each model call.
- **Cache-read share was lower on D2500** (93.41% vs 98.32%), so its mean
  non-cached `input` per session was higher (20,124 vs 5,900 tokens) — tighter
  post-cut windows change prompt-prefix composition more across tool-loop steps.
  Which wins on *billed dollars* depends on provider input-vs-cache-read pricing
  and `cost` billing data this subscription model does not report. With N=2 and
  varying tool-call counts (including `execute` sandbox retries), treat these as
  directional telemetry, not a powered cost verdict. Full session totals
  (including file-read batches where the model's own call batching varied) are
  likewise noisy and kept in `/tmp/vcc-tier-a/results/*.json` (local scratch).

## What remains unproven

- Dollar-billed cost delta (`cost` reported `0` by provider); any claim of net
  dollar savings requires a metered per-token API model.
- Statistical effect size of token/cost delta (N=2/arm here is smoke-scale).
- Long-session recall past `snapshotMaxMessages: 500` or past
  `snapshotFullPayloadMessages: 20` aging (offline `prove:recall` already showed
  fail-closed expiry and horizon tradeoff deterministically).

## Dated correction and telemetry audit (2026-12-26, post-run offline audit)

An offline audit of full session exports (`opencode session export`, no new model
calls) on the four clean sessions above found two corrections to interpretations
in the body of this document. The original text is left intact per repo rules;
treat the following as superseding the noted claims:

1. **Cache-share interpretation superseded — there were NO mid-loop prompt-boundary
   cache losses.** Measuring `cache.read` of step N against the *previous prompt's*
   total tokens (`input + cache.read` on step N−1) showed **99.4%–100.1% prefix reuse
   on every single quiz-loop assistant step on both arms** (only 14–255 tokens of
   block-granularity difference), and **zero non-cut steps lost more than 2,000
   tokens of previous-prompt cache**. The smaller `cache.read` share on D2500 was an
   accounting artifact of larger *newly appended tool-result payloads* (`input`
   tokens from `vcc_search`/`vcc_recall`/`execute` outputs), NOT invalidated cached
   prefix. Aggregate `cache.read` share is the wrong cache-health metric; prefix
   reuse vs prior prompt and post-cut first-step prefill are the right ones.

   The real cut-related prefill difference was **immediately after each cut** (first
   assistant request following a completed compaction, n=10 per arm):

   | Arm | Mean uncached `input` on first post-cut request | Mean total prompt on that request | Mean `cache.read` (static system/tools prefix) |
   | --- | --- | --- | --- |
   | D2500 (`keepTokens: 2500`) | **4,470 tokens** | 18,434 | ~13.8k–14.3k |
   | B0 (`keepTokens: 0`, tail 6) | **17,875 tokens** | 31,916 | ~13.8k–14.3k |

   `keepTokens: 2500` therefore reduced post-cut uncached re-prefill by **~75% (~4x)**
   on this workload (10/10 post-cut samples consistent from cut 2 onward) — the tight
   tail helped cache/prefill economics at cut time rather than hurting them.

2. **Live canary score confounded by direct filesystem access — do NOT read 16/16 as
   proof of `vcc_recall` recovery.** In all four sessions the model called `read`
   directly on `/tmp/vcc-tier-a/.../canary-02.txt` and `canary-07.txt` (and in 2
   sessions `shell` `grep` on those same files) during the quiz because the scratch
   files were left on disk. Inspecting `state.content` of the actual `tools.vcc_*`
   calls showed why: for the two early tool-result targets, `vcc_recall({type:
   "result", ...})` returned **`[payload aged out: original tool result is no longer
   retained]`** (default `snapshotFullPayloadMessages: 20` ages tool-result bodies
   after only ~20 snapshot messages — roughly 1–2 batches of parallel file reads),
   and `vcc_search` for the exact target code (`VCC-CANARY-...-F02`) returned **0
   matching events**; later searches matched other files/UTAGs. The model then fell
   back to disk `read` and got the exact codes. What the live run genuinely proved
   is that **20/20 manual compactions were plugin-handled with valid windows and
   that the model does invoke `vcc_search`/`vcc_recall` when unsure** (and gets clean
   fail-soft `[payload aged out]` markers, never wrong data). Unconfounded live
   end-to-end `vcc_recall` recovery still needs scratch files deleted before quizzing
   and/or tool-result canaries inside the full-payload horizon (or a larger
   `snapshotFullPayloadMessages`). Offline engine/store losslessness within retained
   bounds remains proven by `prove:recall`.

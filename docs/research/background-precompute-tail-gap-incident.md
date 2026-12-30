# Incident: background-precompute slice + plugin `keepID` left an unsummarized, unretained context gap

**Status:** diagnostic complete 2026-12-30 (read-only investigation; no product code changed).
Host `opencode v2.7.0`. Model `kimi-code-plan-global/k3.2-flash` (`variant: default`).
Plugin loaded from local checkout `/home/jerome/opencode-vcc-port`
(`opencode.jsonc` of `/home/jerome/dsh-compaction-vcc`: `{ "package": "/home/jerome/opencode-vcc-port", "options": { "elidePriorCheckpoints": true } }`),
compiler `vcc-compiler-debug-7`, `vccConfigHash 00c7f5f2` (`keepTokens: 2500`, `maxTokens: 8192`, `protectedTailEntries: 2` defaults).

## Summary

After VCC compaction in session `ses_d3a8582d2ffe2raedeNpRokEz4` (host compaction row `seq 3599`, `msg_2c6394ad70027Mmt7osO35c0Pl`, 2026-12-30 09:12:53 UTC / 16:12:53 local, `reason: "auto"`), the model "lost the plot after seq 4189" because:

- `seq 4189` / `4190` here are **VCC `vccSeq` numbers**, not host `session_message.seq` (which tops out at 3840). VCC `seq 4190` = `msg_2c6276f78001UG7phF2YkdfI1l` = host `session_message.seq` **3402** ("yes i'd like that... like the maintainer will get basically.").
- Host v2.7.0's **background compaction precompute** (`session-compaction` option `background: true`, default on) invoked VCC's `compaction` hook at ~15:54 on a **sliced prefix** of history (`I$.messages.slice(0, l$)`), ending right before host assistant row `seq 3415` (`msg_2c627b106001IGVgCh85kt4nd4`, which launched two blind maintainer subagents). In VCC `vccSeq` terms that slice ended around `seq ~4324`.
- VCC `compileCompaction` treated that slice as the whole session: it summarized everything before its own `keepID` into an 8192-token capped checkpoint and built `native.messages = [checkpoint, ...slice.slice(keepIndex)]` where the tail was just **3 model messages / `tailTokens: 2705`** (user host 3402, assistant host 3403, one shell tool result), ending ~19 minutes and **~1,930 VCC seqs** (`~4325`–`~6255`) before the real compaction point.
- At 16:12:53 the host's auto-compaction accepted the cached background result (`lH`). Host `lH` merges metadata as `{ keepID: r$.keepID, ...h$.value.metadata }`, so **VCC's `result.metadata.keepID` (`msg_2c6276f78...`, row 3402) overrode the host cache's anchor `keepID` (`msg_2c627b106...`, row 3415)** — while `native.messages` still ended at row 3403's tool result.
- The host's native-context branch (`g8` / `Jr`) renders a completed native compaction by expanding `H.native.messages` and loading rows **from compaction row `seq` onward**. `metadata.recent` (which `gf` builds from `keepID` to `f.seq` and which would have bridged rows 3415→3599 for non-native summary compaction) is **not rendered on the `native.messages` path**.
- Result: host rows **3415 through 3598** (19 rows; VCC seqs ~4325–6255) were in **neither** the checkpoint, `native.messages`, `<recent-context>`, nor post-compaction rows. They were silently absent from the model's context.

## Two seq namespaces (disambiguation for the report)

| Namespace | At cut boundary | At compaction |
|---|---|---|
| Host `session_message.seq` | `keepID` row = **3402**; `native.messages` ends inside/after row **3403**'s shell result | Compaction row = **3599** |
| VCC `vccSeq` (checkpoint / `vcc_search` / `vcc_recall`) | `keepID` = **4190** (`seq 4189` = preceding assistant `msg_2c62397db...`); prefix elision markers reference seqs up to ~4324 | Live history reached **~6255–6256** (post-cut model estimate, consistent with gap tail) |

## Timeline

| Local time | Host `seq` | VCC `vccSeq` / fact | What happened |
|---|---|---|---|
| 15:52–15:53 | 3389 | — | User: "blind review was done, right ?" → assistant explains earlier final verdicts were informed re-reviews, offers two brand-new zero-context blind maintainers on `4cceff2` + `pr-body-final.md` ("Want me to run that?") |
| 15:53:23 | 3402 | **4190** | User: "yes i'd like that... like the maintainer will get basically." |
| ~15:53:25 | 3403 | 4191+ | Assistant starts maintainer package: `mkdir -p /tmp/maintainer-pr-package`, copies `pr-body-final.md` (96,150 B) to `PR_BODY.md`, `cmp` OK |
| ~15:53–15:54 | (context snapshot up to 3403) | slice ends ~VCC 4324 | Host `SessionCompaction.precompute` (`TH`) caches background `oH` on `messages.slice(0, l$)` with `l$` at assistant row 3415. VCC hook runs `compileCompaction`: 633 model messages in, `prefixNodes` 629, `keepID` = user 3402 (via `keepTokens: 2500` walk + `protectedTailEntries: 2` user snap), `tailTokens` 2705. Cached entry `{ firstID, keepID: asst_3415.id, tailLimit: Dl(cap) }` stored in `T` |
| 15:54+ | 3415, 3431 | 4455, 4593+ | Real session continues: launches blind `code-reviewer` `ses_d39d807ecffehb79CAIcOplmbf` and blind `general` `ses_d39d807eaffe0ugw3FULEjMJSE`; first review returns `approve with minor tweaks` |
| 15:56–16:07 | 3444–3524 | — | Evidence bundle staged/verified in `/tmp/afterseq-evidence-bundle` (`verify-live-evidence.mjs`, `rerun-live-probe.mjs`, fixes, manifest hashes) |
| ~16:04–16:07 | 3537–3586 | — | User (row 3537): "if that helps, it's possible to paste the PR, and as a comments any statistics/results to it ?" → assistant builds local evidence branch `0cc7f42f347b5b32ef5ddd9914d2d00662f08866` and `/tmp/pr-deliverables/` (`pr-body.md` 11.1 KB, two comments) |
| 16:12:53 | 3599 | cut at ~6255 | Auto-compaction fires. `TH` had never refreshed the cached precompute (guard `Il(I$, W$) <= M$.tailLimit` still true). `compact` uses cached result via `lH`; `lH` check `Il(n$, M$) <= Dl(B$)` passes because `MrH` caps each tool result at `Qa = 1250` chars (`Ya`) and drops reasoning, so `Il` (~32k est. tokens in a quick DB replay) sits well under `tailLimit = floor(cap * 0.4)`. Stored row: `metadata.keepID = msg_2c6276f78...` (3402), `native.messages` = 4 items `[checkpoint (27,984 chars), user 3402, asst 3403, tool result]` |
| post-cut | 3601+ | — | Model context = checkpoint (ending with "Want me to run that?") + user "yes i'd like that" + asst 3403 + copy OK + `<subagents>` block (built by `u$` metadata and appended by `g8` native branch) listing `Blind maintainer code review final` and `Blind maintainer evidence review` as `idle` |

## What the model saw vs what happened (why it lost the plot and how it recovered)

The model's first post-compaction reasoning (`seq 3601`, `msg_2c6394ae3...`) literally says:

> "The subagent registry shows two sessions (`Blind maintainer code review final` and `Blind maintainer evidence review`) that already ran in the span compacted after seq 4189..."

From its context, it had only *just* offered the reviewers, gotten "yes", and copied `PR_BODY.md` — yet the registry already listed the reviewers as `idle`. It initially called `vcc_search` with wrong arg `{ query: ... }`, corrected itself to `{ pattern, afterSeq: 4189 }` (`seq 3613`), and paged via `afterSeq` (`5900`, `6000`, `4594`, `4500`, `4700`) plus filesystem/git checks (`ls /tmp/pr-deliverables`, `git log evidence/afterseq-paging`). By `seq 3623` it had reconstructed that "A LOT happened between seq 4190 and ~6000+ before compaction" and recovered the deliverables, evidence branch `0cc7f42`, and the second reviewer's report (continuing `ses_d39d807ecffehb79CAIcOplmbf`, whose background jobs had finished while compaction interrupted notification delivery).

Why recovery worked despite a 500-message snapshot window: the snapshot kept the most recent 500 VCC messages (spanning roughly VCC seqs ~4321–6318 for mapped rows; 16 retained snapshot messages had ids in the missing gap range with `vccSeq` 4321–6255), so `vcc_search` found recent hits and `afterSeq` paging walked back. Recovery cost extra tool turns and left some pre-cut details only partially reconstructed.

## Root cause chain (host v2.7.0 source + plugin seam)

1. **Host `session-compaction` defaults `background: true`, `keep: 15000`, `auto: true`.** `precompute` (`TH`) takes `l$ = messages.findLastIndex(QI(model))` and precomputes `oH` over `messages.slice(0, l$)`. It reuses any existing cache entry while `el(M$, I$) >= 0` and `Il(I$, W$) <= M$.tailLimit` (`tailLimit = Dl(cap)`, `Dl = floor(cap * 0.4)`), so a cached summary of rows `< 3415` stays valid from 15:54 all the way to 16:12:53.
2. **Plugin hook is called on that slice, not live context.** `W` builds the hook input via `il` (which converts V2 host rows to provider model messages via `IcH`/`h4`/`g8`) over `M$ = f$.messages` (`slice(0, l$)`). VCC's `context` hook still saw full live context (snapshot advanced to `nextSeq` 6319), but `compaction` hook `event.messages` was the slice (633 model messages).
3. **VCC assumes `event.messages` is the full pre-cut span.** `compileCompaction` (`adapter.mjs`) picks its own `keepID` (`keepTokens: 2500` + snap to user within `protectedTailEntries: 2` = row 3402), compiles `list` before `keepIndex` into the checkpoint, and emits `nativeMessages = [checkpoint, ...list.slice(keepIndex)]` and `metadata.keepID = keepID`. Nothing tells the adapter that `list` is a prefix slice of a longer live context.
4. **Host `lH` metadata merge lets plugin `keepID` break host's boundary invariant.** Host `lH` returns `{ ...h$.value, metadata: { keepID: r$.keepID, ...h$.value.metadata } }`. Host's `r$.keepID` (assistant 3415) is the exact start of the unsummarized remainder that `gf`/`ixH` turns into `<recent-context>` on the non-native path. VCC's `metadata.keepID` (user 3402) overwrote it, and VCC's `native.messages` path never renders `<recent-context>` anyway (`g8` case `"compaction"`: when `H.native?.messages !== void 0`, returns `d8(H.native.messages)` [plus optional subagents/background notes]). Host `Jr` starts history at the compaction row's `seq` (`3599`), so rows `< 3599` outside `native.messages` are unreachable in context.

## Quality side findings observed in the same checkpoint (not root cause)

- Multiple literal `[tool]\n[error] [object Object]` rows: `adapter.mjs:160` (`projectResultValue`) formats `type === "error"` as `` `[error] ${String(value)}` `` — when V2 `value` is an error object, `String(value)` is `"[object Object]"`. Token waste and lost error diagnostics (`keptErrorWhole: 5` rows were kept whole past cap passes despite carrying no readable message).
- Checkpoint elision markers printed `[116 earlier entries elided: seqs 4323-367]` and `[695 tool/result entries elided: seqs 4324-3932]`: `seqRangeOf` (`engine/compile.mjs:987`, verbatim upstream engine) formats `dropped[0].seq`–`dropped[last].seq` without sorting/min-max, which reads as inverted ranges when the dropped list is not seq-ascending.
- Cut capped at 8192 (`capped: true`, `[cap enforced at 8192 entry tokens]`), so much of the 629-message prefix was heavily elided/truncated independently of the gap.

## Candidate fix directions (for owner decision — none implemented)

1. **Plugin-side (`native.messages` self-sufficiency when slice is shorter than snapshot/known history):** VCC already knows from its `remember()` snapshot (`retained` / `event.messages` identity) whether messages after `event.messages.at(-1)?.id` exist in the current session view. If `event.messages` does not reach the live tail, VCC can abstain (`return null`, host native fallback) — or extend `native.messages` with the exact unsummarized tail from the end of the compiled slice through the latest known pre-compaction message (respecting pair closure and `keepTokens`/tail budget), rather than silently amputating the delta. Abstaining alone on a background-precompute slice: note host would still write an LLM summary with `<recent-context>` from `metadata.keepID` — need to verify host's non-plugin fallback path (`oH` LLM summary) renders `<recent-context>` correctly from `keepID` (it does via `gf` when `native.messages` is undefined, provided VCC's `metadata.keepID` is not set).
2. **Plugin `metadata.keepID` alignment on background slices:** when VCC emits `native.messages`, its `metadata.keepID` is internally inconsistent with the tail start/end semantics the host assumes (`keepID` = start of unsummarized `<recent-context>` on non-native rows; used by `v6H`/`gf` and `ar` consumers). Setting `metadata.keepID` to the tail anchor is not enough when `native.messages` is a slice's tail — the real invariant must be "`native.messages` covers everything up to the compaction row".
3. **Host upstream report (no `gh`/remote from us):** host v2.7.0 background compaction hands plugins `event.messages = slice(0, l$)` without flagging that it is a partial precompute slice (no field like `event.fullMessages` / `event.throughID` / `event.background` distinguishing precompute from final cut), and `lH` blindly merges plugin `metadata.keepID` over `r$.keepID` while trusting `Il` (which caps tool results at 1,250 chars and skips reasoning) for tail-size freshness. Host-side `lH` should not allow a cached `native.messages` result to be installed unless `native.messages` spans up to the compaction point, and `TH` cache reuse window for tool-heavy turns is wide.

## Evidence locations

- SQLite `~/.local/share/opencode/opencode.db` (read-only queries only): `session_v2` id `ses_d3a8582d2ffe2raedeNpRokEz4`, `session_message` seqs `3402` (user `msg_2c6276f78001UG7phF2YkdfI1l`), `3403`, `3415` (`msg_2c627b106001IGVgCh85kt4nd4`), `3537`, `3599` (`msg_2c6394ad70027Mmt7osO35c0Pl`, compaction, `native.messages` length 4), `3601` / `3613` / `3623` (post-cut model reasoning/tool calls).
- `kv` keys `plugin:006f00700065006e0063006f00640065002d007600630063002d0063006f006d007000610063007400696f006e:vcc-cuts/ses_d3a8582d2ffe2raedeNpRokEz4` (cut stats: `inputMessages: 633`, `inputTokens: 930075`, `tailTokens: 2705`, `tokens: 8192`, `entries: 936`, `capped: true`, `keptErrorWhole: 5` — `stats.entries` = 936 total compiled entries counted pre-cap at `engine/compile.mjs:729`, whereas header/summary `127 entries` is post-cap `region.entries.length`) and `vcc-snapshot/<id>` (`nextSeq: 6319`, 500 retained messages).
- Host v2.7.0 binary `/home/jerome/.opencode/bin/opencode` embedded `SessionCompaction` (`cm` module: `TH`, `lH`, `oH`, `q`, `W`, `nH`, `u$`, `MrH`, `Ya`, `Il`, `Dl`, `rm = 0.4`) and `SessionHistory` (`Jr`, `gf`, `ixH`) / renderer (`g8`, `ed`, `Z4`).
- Prior related incident record: `docs/research/compaction-tail-fidelity-incident.md` (2026-12-08 correction established that native branch ignores `metadata.recent`; this incident is the dual failure — `keepID` itself overwritten and tail truncated to precompute slice).

#!/usr/bin/env node
/**
 * Phase 2 offline study: reference-aware snapshot payload retention vs positional aging
 * at equal unaged body byte budgets (plan:
 * docs/research/read-path-paging-and-payload-retention-plan.md §3).
 *
 * Research-only: never runs a model, never mutates OpenCode storage (SQLite
 * readOnly + PRAGMA query_only=ON + temp_store=MEMORY), never touches engine/ or
 * shipped defaults, config, or configHash. Reads only from snapshot.mjs production
 * helpers for baselines and recall spot-checks. Never prints message text, needle
 * strings, file paths, or session IDs — output is aggregate counts/rates and opaque
 * family/session ordinals only.
 *
 * Run:
 *   node scripts/study-snapshot-payload-retention.mjs [--suite-a-only]
 *     [--db /path/opencode.db] [--part-high-water N] [--msg-high-water N]
 *
 * Pre-registration discipline: deterministic stdout JSON (seeded LCG only; no
 * wall-clock values in JSON). Non-deterministic policy refresh CPU ms mean/p95 are
 * reported separately on stderr. With fixed --part-high-water/--msg-high-water (or on
 * a quiet DB) two runs serialize byte-identically (`cmp`). Suite B is never executed
 * when `--suite-a-only` is passed (used for the pre-registration commit smoke run).
 *
 * ============================================================================
 * FROZEN PRE-REGISTRATION (committed before any Suite B execution; do not tune
 * after seeing Suite B numbers)
 * ============================================================================
 *
 * 1. Retained window and positional baselines:
 *    - Each trace step keeps the newest `MAX_MESSAGES = 500` cleaned message slots
 *      (`baseList`); `pos-K` calls production `ageSnapshotPayloads(baseList, K)` on
 *      `baseList` for K in `{20, 60, 100, 150}`.
 *    - Body bytes = UTF-8 `Buffer.byteLength` of `part.result.value` (string) or
 *      `JSON.stringify(part.result)` for a live tool-result part (`result != null`
 *      and `aged !== true`).
 *
 * 2. Tool classification (verified against local DB aggregate tool-name audit):
 *    - `name === "read"` → disk-refreshable class `"read"`.
 *    - Every other tool name (`bash`, `shell`, `edit`, `grep`, `write`, etc.) →
 *      non-reproducible class `"nonrepro"` (exact plan §3.3 binary split; DB audit
 *      tool-name counts and bash-vs-non-read shares reported in metadata so
 *      Part C's edit/write file-linkage caveat stays visible).
 *
 * 3. Equal-byte budget parity (strict — candidates can never outspend baseline):
 *    - Per trace: `B_bytes = Math.round(pos-60 mean unaged body bytes on that trace)`.
 *    - Every candidate arm enforces a HARD per-step unaged body byte cap `<= B_bytes`
 *      by greedy first-fit (an item larger than remaining budget is skipped and
 *      scanning continues down the ordered candidate list until no item fits).
 *      Aged parts remain `{ ...part, result: null, aged: true }` monotonically via
 *      `everAged` — already-aged parts never un-age.
 *    - `best-equal-byte-pos` (per-candidate matched baseline `K_cmp`): because
 *      bodies are discrete, a hard cap equal to pos-60's fractional mean bytes
 *      fits only `floor(B_bytes/bodySize)` whole bodies and underspends the mean
 *      (observed in Suite A smoke pre-registration test). For each candidate C,
 *      choose `K_cmp` = smallest integer `K ∈ [0, 500]` such that
 *      `meanUnagedBodyBytes(K) >= meanUnagedBodyBytes(C)` — i.e. the positional
 *      baseline spends AT LEAST what the candidate spends (plan §3.3 rule
 *      "require candidate <= baseline bytes for a win declaration"). Also report
 *      nearest `K_near` and lower bracketing `K_cmp - 1` mean bytes. Mean unaged
 *      bytes(K) is computed exactly via an O(tool-parts) slot-age difference-array
 *      histogram and HARD-ASSERTED equal (within 1e-6 bytes) to actual simulated
 *      `pos-K` mean unaged bytes for every simulated K (script aborts on mismatch).
 *
 * 4. Pre-registered candidate arms (exact parameter grid — 4 causal configs):
 *    - `CFG = [{ K_min: 8, B_nonrepro: 120 }, { K_min: 20, B_nonrepro: 240 }]`
 *      (`K_min` and `B_nonrepro` are positional message-slot ages in the 500-slot
 *      retained list, i.e. `i - msgIndex`).
 *    - `repro-split(K_min, B_nonrepro)` fill tiers (within tier: newest message
 *      first, part index ascending; greedy first-fit to `B_bytes`):
 *        T1: slot-age `< K_min` (never aged if budget suffices — active loop floor)
 *        T2: non-repro bodies with slot-age `< B_nonrepro` (newest first)
 *        T3: all remaining bodies (newest first — recency fill of leftover budget)
 *    - `repro-split-touch(K_min, B_nonrepro)` fill tiers:
 *        T1: all bodies slot-age `< K_min` (newest first — active floor)
 *        T2: non-repro bodies with `stepsAgo < B_nonrepro` ordered by smallest
 *            causal `stepsAgo = i - lastTouchIndex` (default `birthIndex` when
 *            never touched, so stepsAgo defaults to slotAge; ties → newer birth,
 *            then part index ascending)
 *        T3: remaining non-repro bodies ordered by smallest `stepsAgo`
 *            (ties → newer birth, then part index ascending)
 *        T4: all remaining bodies (newest first)
 *      (Pre-reg smoke adjustment before pre-reg commit and before ANY Suite B
 *      run: an earlier draft ordered T2 by birth slot-age before touches, which
 *      saturated B_bytes inside T2 on mixed-class and gave the touch tier zero
 *      budget. Reordering T2/T3 by stepsAgo makes causal touches effective.
 *      Measured causal signal prevalence on local DB, read-only aggregate only:
 *      14.71% of 5,621 sampled bash calls are exact repeats of an earlier command
 *      in the same session; 28.66% share their first line's first 80 chars.)
 *      Causal touch source: ONLY `tool-call` content parts at index `i` whose
 *      signature (`name + "\0" + (input.command ?? JSON.stringify(input))`)
 *      matches a born non-repro body's sibling `tool-call` signature with
 *      `birthIndex < i` — real historical command re-runs in Suite B and
 *      scripted synthetic tool-call re-runs (labeled as such) in Suite A. Never
 *      reads assistant/user prose text and never reads future demand events.
 *    - Diagnostic non-causal arm `oracle-future` (Belady earliest-next-demand
 *      under the same `B_bytes` hard cap, also monotonic `everAged`):
 *      `eligibleForGate: false`, reported separately as an upper-bound reference
 *      and NEVER used in Go decisions or candidate pass/fail accounting.
 *
 * 5. Workloads and demand proxies (never pooled across Suite A and Suite B):
 *    - Suite A (synthetic falsification, reported per regime, never averaged
 *      together):
 *        - `A-maintained` (Part B `clustered`, seed 4242), `A-stale-signal`
 *          (Part B `long-lead`, seed 5557), `A-memoryless-null` (Part B
 *          `memoryless-null`, seed 9911) — exact Part B cycle/body/tag/demand
 *          parameters on `bash` bodies (`PAYLOADKEY-<n>` tags); overall demand
 *          coverage = Part B `demandCoverage` (`group: "nonrepro"`, all demands).
 *        - `A-mixed-class` (new, seed 20261229): 2400 messages, tool bodies at
 *          `birth = c*4 + 2` (600 births), seeded 50% `read` / 50% `bash`
 *          interleaved. `bash` bodies ~1615 chars (`bash` tag + log filler) and
 *          `read` bodies ~720 chars (mean body bytes reported in output).
 *          30% of `bash` items are hot and get 2–4 scripted `tool-call` command
 *          re-runs at `birth + 12 + k*25` slots. Target demands on `bash`
 *          (group `"nonrepro"`): half short-lag (`cohort: "short-lag"`, lag
 *          uniform integer 5..34) and half heavy-tail (`cohort: "heavy-tail"`,
 *          lag uniform integer 60..300), drawn from birth pool with `birth <=
 *          totalMessages - 310` so no lag clamping. Secondary oracles reported
 *          separately (group `"cold"` = uniform random retained `bash` born
 *          `20..480` slots before demand; group `"read"` = exact-tag `read`
 *          control with lag uniform 10..200). Target `nonreproOverall` = all
 *          group-`"nonrepro"` exact-tag demands; `heavyTail` = `"heavy-tail"`
 *          cohort subset of `"nonrepro"`.
 *    - Suite B (read-only local OpenCode DB trajectories, fixed high-water):
 *        - Scan last `120000` part rowids `<= partHighWater` (in memory, no SQL
 *          GROUP BY so `temp_store=MEMORY` never touches disk). Aggregate
 *          completed tool counts per session. Sessions fetched via indexed
 *          `session_id` queries (`part_session_idx` and
 *          `message_session_time_created_id_idx` with `rowid <= highWater`),
 *          messages ordered by `(time_created, rowid)` ascending, parts by
 *          `rowid` ascending. Raw content per message: `text` → `text`,
 *          `reasoning` → `reasoning`, completed `tool` part with string
 *          `state.output` → sibling `tool-call` (`{name: d.tool, input: d.state.input
 *          normalized to {command: d.state.input.command} when string command,
 *          else {input: d.state.input}}`) + `tool-result` (`result: {type:"text",
 *          value: state.output}`). Cleaned through production `cleanMessage`,
 *          assigned sequential `vccSeq = 1..N` and opaque `id: "m-"+(vccSeq)`.
 *        - Unique existing needles: seeded sample (up to 1200 candidate bodies
 *          per tool class) of lines trimmed to length `[24, 120]` chars from
 *          completed tool outputs; keep a candidate iff that exact substring
 *          occurs in EXACTLY ONE tool-result body across the session (checked
 *          with `includes`). Never alter bodies; needles never printed.
 *        - Eligibility for family pool: `>= 300` cleaned messages, `>= 60`
 *          unique `bash` needles with `birth ∈ [birthLo, birthHi]` (`birthLo =
 *          min(150, floor(N*0.1))`, `birthHi = N - 320` requiring `birthHi >
 *          birthLo`), and `>= 25` unique `read` needles.
 *        - Family selection (deterministic, disjoint session sets):
 *          F1 = top 3 eligible sessions sorted by `bashShare DESC`, then
 *          `totalToolParts DESC`, then `sha256(sessionId).slice(0,16)` ASC.
 *          F2 = top 3 remaining eligible sessions (excluding F1 session IDs)
 *          sorted by `readShare DESC`, then `totalToolParts DESC`, then same
 *          opaque hash ASC. Family labels in output: `F1` and `F2` (per-session
 *          labels `F1-S0`.. only opaque ordinals). A family is valid iff it has
 *          `>= 2` sessions. Pool demand hits/checks across a family's sessions
 *          (each session uses its own `B_bytes` and its own per-session
 *          `best-equal-byte-pos` `K*_s` for `best-equal-byte-pos` pooled
 *          coverage, so byte parity holds within every session).
 *        - Three pre-registered proxy demand oracles per session (seeded LCG):
 *          (i) Non-reproducible `bash` unique-substring needles:
 *              - `nonrepro-short` (n = 240 sampled with replacement from eligible
 *                bash needle births): lag drawn from empirical repeat-read
 *                distinct-message gaps of the selected session pool filtered
 *                to `1 <= gap <= 60` (computed Part C-style in memory; fallback
 *                uniform 1..60 if pool empty), `atIndex = birth + lag`.
 *              - `nonrepro-heavy` (n = 240): lag uniform integer `60..300`,
 *                `atIndex = birth + lag`.
 *              `nonreproOverall` = pooled `nonrepro-short` + `nonrepro-heavy`.
 *          (ii) Reproducible `read` unique-substring control (n = 200 from
 *               eligible read needle births, lag uniform integer 5..200) —
 *               exact-body availability of `read` outputs (proxy can fail).
 *          (iii) Uniform cold-demand baseline (120 checks at evenly spaced
 *                `atIndex` in `[450, N-1]`, target = uniformly random `bash`
 *                tool body with `atIndex - birth ∈ [20, 480]`) — cold-item
 *                displacement check. Exact-body oracle for all three: target
 *                row found by `vccSeq`, part `partIndex` still `result != null`,
 *                `!aged`, and `part.result.value.includes(needle)`. All three
 *                are labeled proxies (`proxy: true`) — they measure snapshot
 *                recoverability (offline L0/L1), NOT real `vcc_recall` rates.
 *
 * 6. Invariants (§3.5) checked on 100% of replayed steps for every non-oracle
 *    candidate arm (all four causal configs):
 *    - I1 monotonic aging: any `(vccSeq, partIndex)` with `aged: true` in step
 *      `i-1` output that is still in step `i` window has `aged: true` and
 *      `result: null` in step `i` output (and internal `everAged` agrees).
 *    - I2 non-tool parts byte-identical to production `pos-60` baseline and
 *      ONLY `result`/`aged` on `tool-result` parts differ: `vccSeq` and row order
 *      identical to `pos-60` every step; for non-`tool-result` parts `part ===
 *      pos60Part` reference AND `JSON.stringify` equality verified on sampled
 *      steps; on `tool-result` parts `type, id, name` identical and only
 *      `result`/`aged` keys changed.
 *    - I3 envelope bytes: exact `snapshotWriteBytes({version:2, messages:stored})`
 *      length computed on EVERY step (via per-row JSON length cache keyed by
 *      aged-part mask, cross-verified to equal direct `snapshotWriteBytes`
 *      exactly on first, last, and every 97th step — throws on mismatch).
 *      Report mean/median/p95/max bytes and `> MAX_SNAPSHOT_WRITE_BYTES`
 *      (1,000,000) crossing rate. Pre-registered hard guardrail: candidate
 *      `>1MB` crossing rate `<= pos-60` crossing rate on every workload
 *      (median and p95 envelope bytes reported alongside; secondary check that
 *      p95 candidate `<= p95 pos-60` also reported per workload).
 *    - I4 `vccSeq` and row identities untouched: checked every step vs `pos-60`
 *      `vccSeq` sequence and `id` fields (part of I2 check, reported separately).
 *    - I5 recall fail-closed / exact spot-checks via production
 *      `recallFromSnapshot` on final retained `stored` for each candidate arm:
 *      up to 2 aged tool-result parts and up to 2 unaged tool-result parts
 *      recalled by `[{start: vccSeq, end: vccSeq}]` with budget 200000 and meta
 *      `{ nextSeq: maxVccSeq + 1 }` — aged recall text must include
 *      `"payload aged out"` and unaged recall text must include an exact
 *      40-char slice of the original body (`value.slice(0, 40)`) and must NOT
 *      include `"payload aged out"`. Recorded per arm per workload (report
 *      `recallSpotCheck: { checks, passed }` — all pass required in invariants).
 *
 * 7. Frozen Go / Null decision rule (§3.6):
 *    - Baseline for candidate C on a workload/family:
 *      `baselineCov(C) = max(posMatch(K_cmp)Cov(C), max(pos-20,60,100,150 Cov))`
 *      for each metric separately (`nonreproOverall` and `heavyTail`).
 *    - A single pre-registered causal config (identified by exact `family`
 *      (`repro-split` or `repro-split-touch`) + `(K_min, B_nonrepro)` parameters
 *      — same parameter tuple for that config across all suites) PASSES Go iff:
 *        (a) On `A-mixed-class`: candidate `nonreproOverall` coverage minus
 *            `baselineCov(nonreproOverall)` >= +0.05 AND candidate `heavyTail`
 *            coverage minus `baselineCov(heavyTail)` >= +0.05.
 *        (b) On `>= 2` distinct valid Suite B real-trace families (count of
 *            passing valid families among F1 and F2, each evaluated on its
 *            pooled per-session budgets): candidate `nonreproOverall` minus
 *            `baselineCov` >= +0.05 AND candidate `heavyTail` minus
 *            `baselineCov` >= +0.05.
 *        (c) Falsification guards on `A-memoryless-null` overall (`nonrepro`
 *            group) and `A-stale-signal` overall (`nonrepro` group): candidate
 *            coverage minus C's own `K_cmp` equal-byte positional coverage
 *            >= -0.01 on BOTH.
 *        (d) All §3.5 invariants green on every workload/family for that config
 *            (incl. `>1MB` envelope crossing-rate non-increase and recall
 *            spot-checks 100%).
 *      Go comparisons use exact integer ratios `hits/checks` (not rounded
 *      display numbers) with tolerance `1e-12`.
 *    - Overall study verdict `GO` iff at least one of the 4 pre-registered
 *      causal configs passes all (a)-(d). Multiplicity is bounded to these 4
 *      pre-registered configs (no other arms eligible); report which (if any)
 *      pass and all per-config deltas so single-config wins are transparent.
 *      Otherwise verdict `NULL` (accepted complete deliverable — no runtime
 *      knob or config key proposed).
 */

import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  MAX_SNAPSHOT_WRITE_BYTES,
  ageSnapshotPayloads,
  cleanMessage,
  recallFromSnapshot,
  snapshotWriteBytes,
} from "../snapshot.mjs"

const args = process.argv.slice(2)
function flagValue(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const dbPath = flagValue("--db", join(homedir(), ".local/share/opencode/opencode.db"))
const suiteAOnly = args.includes("--suite-a-only")
const partHighWaterArg = Number(flagValue("--part-high-water", "NaN"))
const msgHighWaterArg = Number(flagValue("--msg-high-water", "NaN"))

// Frozen pre-registered constants
const MAX_MESSAGES = 500
const POS_GRID = [20, 60, 100, 150]
const DEFAULT_POS_K = 60
const CANDIDATE_CONFIGS = [
  { family: "repro-split", K_min: 8, B_nonrepro: 120 },
  { family: "repro-split", K_min: 20, B_nonrepro: 240 },
  { family: "repro-split-touch", K_min: 8, B_nonrepro: 120 },
  { family: "repro-split-touch", K_min: 20, B_nonrepro: 240 },
]
const SCAN_PART_WINDOW = 120000
const FAMILY_TARGET_SESSIONS = 3
const MIN_SESSIONS_PER_FAMILY = 2
const GO_DELTA_MIN = 0.05
const REGRESSION_TOLERANCE = 0.01
const EPS = 1e-12

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const round = (x, d = 4) => Number(x.toFixed(d))
function percentileSorted(sorted, p) {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}
function pctStats(sorted) {
  if (sorted.length === 0) return { median: 0, p95: 0, max: 0, mean: 0 }
  return {
    mean: round(mean(sorted), 1),
    median: sorted[Math.floor(sorted.length / 2)],
    p95: percentileSorted(sorted, 0.95),
    max: sorted[sorted.length - 1],
  }
}
function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}
const shaHex = (s) => createHash("sha256").update(String(s)).digest("hex")

function classifyTool(name) {
  return name === "read" ? "read" : "nonrepro"
}

function partLive(part) {
  return part !== null && typeof part === "object" && part.type === "tool-result"
    && part.result !== null && part.result !== undefined && part.aged !== true
}

function bodyBytes(part) {
  if (!partLive(part)) return 0
  const raw = typeof part.result.value === "string" ? part.result.value : JSON.stringify(part.result)
  return Buffer.byteLength(raw, "utf8")
}

function partKey(msgVccSeq, partIndex) {
  return `${msgVccSeq}:${partIndex}`
}

function callSignature(part) {
  const input = part?.input
  const sig = input !== null && typeof input === "object" && typeof input.command === "string"
    ? input.command
    : JSON.stringify(input ?? null)
  return `${part?.name ?? "unknown"}\0${sig}`
}

// ---------------------------------------------------------------------------
// Suite A synthetic workloads (Part B regimes verbatim parameters + mixed-class)
// ---------------------------------------------------------------------------

function buildPartBRegime(kind, seed) {
  const rand = lcg(seed)
  const totalMessages = 2400
  const cycle = 5
  const toolCount = Math.floor(totalMessages / cycle)
  const tagByBirth = new Map()
  const chainByBirth = new Map()
  const demands = []

  for (let c = 0; c < toolCount; c += 1) {
    const birth = c * cycle + 2
    const tag = `PAYLOADKEY-${c + 1}`
    tagByBirth.set(birth, tag)
    const isHot = rand() < 0.3
    const chain = []
    if (kind === "clustered" || kind === "long-lead") {
      if (isHot) {
        let cursor = birth + 10 + Math.floor(rand() * 10)
        const mentions = 3 + Math.floor(rand() * 5)
        for (let m = 0; m < mentions && cursor < totalMessages - 400; m += 1) {
          chain.push(cursor)
          cursor += 15 + Math.floor(rand() * 25)
        }
      }
    } else {
      const mentions = Math.floor(rand() * 5)
      for (let m = 0; m < mentions; m += 1) chain.push(birth + 8 + Math.floor(rand() * 500))
    }
    const sortedChain = [...new Set(chain.filter((x) => x < totalMessages - 10))].sort((a, b) => a - b)
    chainByBirth.set(birth, sortedChain)
    const lastMention = sortedChain.length ? sortedChain[sortedChain.length - 1] : birth
    let atIndex
    if (kind === "clustered") {
      atIndex = isHot && sortedChain.length ? lastMention + 5 + Math.floor(rand() * 30) : birth + 40 + Math.floor(rand() * 500)
    } else if (kind === "long-lead") {
      atIndex = isHot && sortedChain.length ? lastMention + 150 + Math.floor(rand() * 150) : birth + 40 + Math.floor(rand() * 500)
    } else {
      atIndex = birth + (isHot ? 30 + Math.floor(rand() * 90) : 100 + Math.floor(rand() * 450))
    }
    demands.push({
      birth,
      atIndex: Math.min(totalMessages - 1, atIndex),
      mentioned: sortedChain.length > 0,
    })
  }

  const mentionsAt = new Map()
  for (const [birth, chain] of chainByBirth.entries()) {
    const tag = tagByBirth.get(birth)
    for (const at of chain) {
      if (!mentionsAt.has(at)) mentionsAt.set(at, [])
      mentionsAt.get(at).push(tag)
    }
  }

  const messages = []
  for (let i = 0; i < totalMessages; i += 1) {
    const tag = tagByBirth.get(i)
    if (tag !== undefined) {
      messages.push({
        id: `m-${i}`,
        vccSeq: i + 1,
        role: "assistant",
        content: [{
          type: "tool-result",
          id: `call-${i}`,
          name: "bash",
          result: { type: "text", value: `${tag} output body ${tag} ${"evidence text ".repeat(70)}` },
        }],
      })
    } else {
      const tags = mentionsAt.get(i) || []
      messages.push({
        id: `m-${i}`,
        vccSeq: i + 1,
        role: i % 2 === 0 ? "assistant" : "user",
        content: [{ type: "text", text: tags.length ? `follow-up on ${tags.join(" ")} and related files` : `routine progress note ${i} ${"filler words ".repeat(12)}` }],
      })
    }
  }
  const fullDemands = demands.map((d) => ({
    atIndex: d.atIndex,
    birthIndex: d.birth,
    partIndex: 0,
    vccSeq: d.birth + 1,
    needle: tagByBirth.get(d.birth),
    group: "nonrepro",
    cohort: d.mentioned ? "mentioned" : "cold-unmentioned",
  }))
  return { messages, demands: fullDemands, touchKind: "none (Part B prose mentions only — touch arm sees 0 re-run tool-calls)" }
}

function buildMixedClassWorkload(seed) {
  const rand = lcg(seed)
  const totalMessages = 2400
  const cycle = 4
  const birthInfo = new Map()
  let bashIndex = 0
  let readIndex = 0

  for (let i = 0; i < totalMessages; i += 1) {
    if ((i - 2) % cycle !== 0 || i < 2) continue
    const isRead = rand() < 0.5
    if (isRead) {
      readIndex += 1
      birthInfo.set(i, {
        cls: "read",
        name: "read",
        body: `read snippet ${readIndex} ${"file context block ".repeat(40)}`,
        sig: `sig-read-${readIndex}`,
      })
    } else {
      bashIndex += 1
      birthInfo.set(i, {
        cls: "bash",
        name: "bash",
        body: `NONREPRO-TAG-${bashIndex} command output ${"logline chunk ".repeat(110)}`,
        needle: `NONREPRO-TAG-${bashIndex}`,
        sig: `sig-bash-${bashIndex}`,
      })
    }
  }

  // Scripted causal touch chains on 30% of bash births (tool-call re-run events)
  const extraToolCallAt = new Map()
  for (const [birth, info] of birthInfo.entries()) {
    if (info.cls !== "bash" || rand() >= 0.3) continue
    const touches = 2 + Math.floor(rand() * 3)
    for (let k = 0; k < touches; k += 1) {
      const t = birth + 12 + k * 25
      if (t >= totalMessages - 310) break
      if (!birthInfo.has(t)) {
        if (!extraToolCallAt.has(t)) extraToolCallAt.set(t, [])
        extraToolCallAt.get(t).push(info.sig)
      }
    }
  }

  const messages = []
  for (let i = 0; i < totalMessages; i += 1) {
    const info = birthInfo.get(i)
    if (info) {
      messages.push({
        id: `m-${i}`,
        vccSeq: i + 1,
        role: "assistant",
        content: [
          { type: "tool-call", id: `c-${i}`, name: info.name, input: { command: info.sig } },
          { type: "tool-result", id: `r-${i}`, name: info.name, result: { type: "text", value: info.body } },
        ],
      })
    } else {
      const sigs = extraToolCallAt.get(i) || []
      const content = [{ type: "text", text: `progress note ${i}` }]
      for (const sig of sigs) content.push({ type: "tool-call", id: `tc-${i}-${sig.slice(-6)}`, name: "bash", input: { command: sig } })
      messages.push({ id: `m-${i}`, vccSeq: i + 1, role: "assistant", content })
    }
  }

  const partIdxIn = (m) => m.content.findIndex((p) => p.type === "tool-result")
  const bashEligible = [...birthInfo.entries()]
    .filter(([b, v]) => v.cls === "bash" && b <= totalMessages - 310)
  const readEligible = [...birthInfo.entries()].filter(([, v]) => v.cls === "read")

  const demands = []
  for (let n = 0; n < 240; n += 1) {
    const [b, info] = bashEligible[Math.floor(rand() * bashEligible.length)]
    const atIndex = b + 5 + Math.floor(rand() * 30)
    demands.push({ atIndex, birthIndex: b, partIndex: partIdxIn(messages[b]), vccSeq: b + 1, needle: info.needle, group: "nonrepro", cohort: "short-lag" })
  }
  for (let n = 0; n < 240; n += 1) {
    const [b, info] = bashEligible[Math.floor(rand() * bashEligible.length)]
    const atIndex = b + 60 + Math.floor(rand() * 241)
    demands.push({ atIndex, birthIndex: b, partIndex: partIdxIn(messages[b]), vccSeq: b + 1, needle: info.needle, group: "nonrepro", cohort: "heavy-tail" })
  }
  // Read control targets (disk-refreshable)
  for (let n = 0; n < 120; n += 1) {
    const [b, info] = readEligible[Math.floor(rand() * readEligible.length)]
    const atIndex = Math.min(totalMessages - 1, b + 10 + Math.floor(rand() * 191))
    demands.push({ atIndex, birthIndex: b, partIndex: partIdxIn(messages[b]), vccSeq: b + 1, needle: info.body.slice(0, 28), group: "read", cohort: "read-mixed-lag" })
  }
  // Uniform cold bash baseline (bodies born 20..480 slots earlier at scheduled steps)
  const allBash = [...birthInfo.entries()].filter(([, v]) => v.cls === "bash")
  for (let n = 0; n < 120; n += 1) {
    const atIndex = 500 + n * 15
    const pool = allBash.filter(([b]) => atIndex - b >= 20 && atIndex - b <= 480)
    if (pool.length === 0) continue
    const [b, info] = pool[Math.floor(rand() * pool.length)]
    demands.push({ atIndex, birthIndex: b, partIndex: partIdxIn(messages[b]), vccSeq: b + 1, needle: info.needle, group: "cold", cohort: "uniform-cold" })
  }

  const bashBytes = [...birthInfo.values()].filter((v) => v.cls === "bash").map((v) => Buffer.byteLength(v.body, "utf8"))
  const readBytes = [...birthInfo.values()].filter((v) => v.cls === "read").map((v) => Buffer.byteLength(v.body, "utf8"))
  return {
    messages,
    demands,
    touchKind: "synthetic-oracle-bounded (scripted tool-call re-run parts — NOT model prose or real vcc_recall)",
    syntheticMeta: { meanBashBodyBytes: round(mean(bashBytes), 1), meanReadBodyBytes: round(mean(readBytes), 1), bashBodies: bashBytes.length, readBodies: readBytes.length },
  }
}

// ---------------------------------------------------------------------------
// Simulator helpers
// ---------------------------------------------------------------------------

function unagedBytesInRow(row) {
  let sum = 0
  for (const p of row.content) if (partLive(p)) sum += bodyBytes(p)
  return sum
}

// Pure policy function on `baseList` (unaged fresh window) plus causal context.
// Returns `{ messages, agedKeys }` where agedKeys are newly aged part keys this
// step (caller merges into everAged and masks baseList by everAged next step).
// To enforce everAged, caller passes `preAgedKeys` (Set of part keys already aged)
// and function MUST leave all preAgedKeys aged.
function runPolicyOnBaseList(baseList, spec, ctx) {
  const budgetBytes = ctx.bBudget
  const listLen = baseList.length
  const candidates = []
  for (let idx = 0; idx < listLen; idx += 1) {
    const msg = baseList[idx]
    const slotAge = listLen - 1 - idx
    for (let pi = 0; pi < msg.content.length; pi += 1) {
      const part = msg.content[pi]
      if (part?.type !== "tool-result") continue
      const key = partKey(msg.vccSeq, pi)
      if (ctx.everAged.has(key)) continue
      const bytes = bodyBytes(part)
      candidates.push({ idx, pi, key, slotAge, bytes, cls: classifyTool(part.name), birthIndex: msg.vccSeq - 1, part })
    }
  }

  const selected = new Set()
  let remaining = budgetBytes
  const keepCandidate = (c) => {
    if (c.bytes > remaining) return false
    remaining -= c.bytes
    selected.add(c.key)
    return true
  }
  const newestFirst = (a, b) => b.birthIndex - a.birthIndex || a.pi - b.pi

  if (spec.type === "oracle") {
    // Non-causal diagnostic: earliest next future demand >= current step.
    const scored = candidates.map((c) => ({ ...c, nextT: ctx.nextDemandTime.get(c.key) ?? Number.POSITIVE_INFINITY }))
    scored.sort((a, b) => a.nextT - b.nextT || newestFirst(a, b))
    for (const c of scored) keepCandidate(c)
  } else {
    // repro-split / repro-split-touch
    const t1 = candidates.filter((c) => c.slotAge < spec.K_min).sort(newestFirst)
    const t2 = candidates.filter((c) => c.cls === "nonrepro" && c.slotAge >= spec.K_min && c.slotAge < spec.B_nonrepro).sort(newestFirst)
    for (const c of t1) keepCandidate(c)
    for (const c of t2) keepCandidate(c)
    if (spec.type === "repro-split") {
      const t3 = candidates.filter((c) => !selected.has(c.key) && c.slotAge >= spec.K_min).sort(newestFirst)
      for (const c of t3) keepCandidate(c)
    } else {
      const t3a = candidates
        .filter((c) => c.cls === "nonrepro" && !selected.has(c.key) && c.slotAge >= spec.K_min)
        .map((c) => ({ ...c, stepsAgo: ctx.step - (ctx.lastTouchByBirth.get(c.birthIndex) ?? c.birthIndex) }))
      t3a.sort((a, b) => a.stepsAgo - b.stepsAgo || newestFirst(a, b))
      for (const c of t3a.filter((x) => x.stepsAgo < spec.B_nonrepro)) keepCandidate(c)
      for (const c of t3a.filter((x) => x.stepsAgo >= spec.B_nonrepro)) keepCandidate(c)
      const t4 = candidates.filter((c) => !selected.has(c.key) && c.slotAge >= spec.K_min).sort(newestFirst)
      for (const c of t4) keepCandidate(c)
    }
  }

  const messages = baseList.map((msg) => {
    let changed = false
    const content = msg.content.map((part, pi) => {
      if (part?.type !== "tool-result") return part
      const key = partKey(msg.vccSeq, pi)
      if (selected.has(key) && !ctx.everAged.has(key)) return part
      changed = true
      return part.aged === true && part.result === null ? part : { ...part, result: null, aged: true }
    })
    return changed ? { ...msg, content } : msg
  })
  return { messages, liveKeys: null }
}

function demandHit(storedBySeq, d) {
  const row = storedBySeq.get(d.vccSeq)
  const part = row?.content?.[d.partIndex]
  return Boolean(
    partLive(part)
    && typeof part.result.value === "string"
    && part.result.value.includes(d.needle),
  )
}

// Verify non-tool parts and row identities match production pos-60 row-for-row.
function checkStructuralInvariants(stored, pos60, originalBase) {
  if (stored.length !== pos60.length) return "row-count"
  for (let r = 0; r < stored.length; r += 1) {
    const a = stored[r]
    const b = pos60[r]
    const o = originalBase[r]
    if (a.vccSeq !== b.vccSeq || a.id !== b.id || a.id !== o.id || a.role !== b.role) return "vccSeq-identity"
    if (!Array.isArray(a.content) || a.content.length !== b.content.length || a.content.length !== o.content.length) return "part-count"
    for (let pi = 0; pi < a.content.length; pi += 1) {
      const pa = a.content[pi]
      const pb = b.content[pi]
      const po = o.content[pi]
      if (pa !== po) {
        if (pa.type !== "tool-result" || po.type !== "tool-result" || !partLive(po)) return "non-tool-or-unlive-mutated"
        if (pa.aged !== true || pa.result !== null || pa.id !== po.id || pa.name !== po.name) return "tool-result-keys"
      }
      if (pa.type !== "tool-result" && (pa !== pb || pa !== po)) return "non-tool-differs-from-pos60"
    }
  }
  return null
}

// Compute exact envelope bytes incrementally via cached per-row JSON lengths
// (keyed by aged-part mask) and cross-check against direct snapshotWriteBytes.
function computeEnvelopeBytes(stored, cache) {
  const prefix = '{"version":2,"messages":['
  const suffix = "]}"
  let total = prefix.length + suffix.length
  for (let i = 0; i < stored.length; i += 1) {
    const row = stored[i]
    const agedIdx = []
    for (let pi = 0; pi < row.content.length; pi += 1) {
      if (row.content[pi]?.type === "tool-result" && row.content[pi].aged === true) agedIdx.push(pi)
    }
    const ck = `${row.vccSeq}|${agedIdx.join(",")}`
    let len = cache.get(ck)
    if (len === undefined) {
      len = JSON.stringify(row).length
      cache.set(ck, len)
    }
    total += len + (i > 0 ? 1 : 0)
  }
  return total
}

function runPositionalArm(trace, K) {
  const { messages, demands } = trace
  const demandAt = Array.from({ length: messages.length }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  const envelopeLengths = []
  let bytesSum = 0
  let unagedCountSum = 0
  let steps = 0
  const lenCache = new Map()
  const hitsByGroup = new Map()
  let storedFinal = null
  for (let i = 0; i < messages.length; i += 1) {
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const stored = ageSnapshotPayloads(baseList, K)
    const bySeq = new Map(stored.map((m) => [m.vccSeq, m]))
    for (const d of demandAt[i]) {
      const ok = demandHit(bySeq, d)
      recordDemand(hitsByGroup, d, ok)
    }
    let b = 0
    for (const m of stored) b += unagedBytesInRow(m)
    bytesSum += b
    unagedCountSum += countUnagedParts(stored)
    const eb = computeEnvelopeBytes(stored, lenCache)
    envelopeLengths.push(eb)
    if (i === 0 || i === messages.length - 1 || i % 97 === 0) {
      if (snapshotWriteBytes({ version: 2, messages: stored }) !== eb) throw new Error("envelope byte cache cross-check failed in positional arm")
    }
    steps += 1
    if (i === messages.length - 1) storedFinal = stored
  }
  return { summary: summarizeDemandGroups(hitsByGroup), meanUnagedBytes: bytesSum / steps, meanUnagedCount: unagedCountSum / steps, envelopeLengths, envelopeSorted: [...envelopeLengths].sort((a, b) => a - b), storedFinal }
}

function countUnagedParts(list) {
  let c = 0
  for (const m of list) for (const p of m.content) if (partLive(p)) c += 1
  return c
}

function recordDemand(map, d, ok) {
  const add = (key) => {
    if (!map.has(key)) map.set(key, { hits: 0, checks: 0 })
    const e = map.get(key)
    e.checks += 1
    if (ok) e.hits += 1
  }
  add("all")
  add(`group:${d.group}`)
  add(`cohort:${d.cohort}`)
  add(`gc:${d.group}|${d.cohort}`)
}

function summarizeDemandGroups(map) {
  const out = {}
  for (const [k, v] of [...map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[k] = { hits: v.hits, checks: v.checks, cov: round(v.checks ? v.hits / v.checks : 0, 6), pct: round(v.checks ? (v.hits / v.checks) * 100 : 0, 2) }
  }
  return out
}

function metricFromSummary(summary, metric) {
  const key = metric === "nonreproOverall" ? "group:nonrepro" : "cohort:heavy-tail"
  const e = summary[key]
  return e && e.checks > 0 ? e.hits / e.checks : null
}

function exactGroupRatio(summary, key) {
  const e = summary[key]
  return e && e.checks > 0 ? e.hits / e.checks : 0
}

// Exact mean unaged body bytes(K) for every integer K in [0..500] via O(1)-per-part
// difference array over slot ages, verified against simulated pos-K means.
function computePositionalByteCurve(messages) {
  const diff = new Float64Array(MAX_MESSAGES + 3)
  for (let i = 0; i < messages.length; i += 1) {
    const start = Math.max(0, i + 1 - MAX_MESSAGES)
    for (let j = start; j <= i; j += 1) {
      const s = i - j // positional slot age in baseList
      for (const p of messages[j].content) {
        if (p?.type !== "tool-result") continue
        const b = bodyBytes(p)
        if (b === 0) continue
        // Item with slot age s is unaged under pos-K iff K > s (i.e. K >= s+1)
        diff[s + 1] += b
        diff[MAX_MESSAGES + 1] -= b
      }
    }
  }
  const out = new Float64Array(MAX_MESSAGES + 1)
  let run = 0
  for (let K = 0; K <= MAX_MESSAGES; K += 1) {
    run += diff[K]
    out[K] = run / Math.max(1, messages.length)
  }
  return out
}

// Smallest integer K in [0..MAX_MESSAGES] with meanUnagedBytes(K) >= targetMean.
function findCeilingK(curve, targetMean) {
  for (let K = 0; K <= MAX_MESSAGES; K += 1) {
    if (curve[K] >= targetMean - 1e-9) return K
  }
  return MAX_MESSAGES
}

// Simulate one candidate arm over full trace with 100%-step invariant checks.
function runCandidateArm(trace, cfg, oracle) {
  const { messages, demands } = trace
  const demandAt = Array.from({ length: messages.length }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  const hitsByGroup = new Map()

  // Precompute birth signature mapping for causal touch detection from tool-call parts only
  const birthsBySig = new Map()
  for (let j = 0; j < messages.length; j += 1) {
    for (const p of messages[j].content) {
      if (p?.type === "tool-result" && classifyTool(p.name) === "nonrepro") {
        const callPart = messages[j].content.find((q) => q?.type === "tool-call" && q.name === p.name)
        if (callPart) {
          const sig = callSignature(callPart)
          if (!birthsBySig.has(sig)) birthsBySig.set(sig, [])
          birthsBySig.get(sig).push(j)
        }
      }
    }
  }

  // Oracle next-demand times (only used for non-causal diagnostic arm)
  const nextDemandTime = new Map()
  const timesByKey = new Map()
  const ptrByKey = new Map()
  for (const d of demands) {
    const k = partKey(d.vccSeq, d.partIndex)
    if (!timesByKey.has(k)) timesByKey.set(k, [])
    timesByKey.get(k).push(d.atIndex)
  }
  for (const [k, times] of timesByKey.entries()) {
    times.sort((a, b) => a - b)
    ptrByKey.set(k, 0)
    nextDemandTime.set(k, times[0])
  }

  const lastTouchByBirth = new Map()
  const everAged = new Set()
  const lenCache = new Map()
  let prevStoredByKey = null
  const envelopeLengths = []
  let bytesSum = 0
  let unagedCountSum = 0
  let steps = 0
  let maxLiveBytesSeen = 0
  const inv = { checkedSteps: 0, monotonic: true, nonToolIdentical: true, identityUntouched: true, maxLiveBytesCapRespected: true, firstFailure: null, crossChecks: 0, crossCheckMismatches: 0 }
  let storedFinal = null
  const cpuMs = []

  const tStartAll = performance.now()
  for (let i = 0; i < messages.length; i += 1) {
    // Causal update from CURRENT message's tool-call parts only (birthIndex < i strictly)
    for (const p of messages[i].content) {
      if (p?.type !== "tool-call") continue
      const sig = callSignature(p)
      const bs = birthsBySig.get(sig) || []
      for (const b of bs) if (b < i) lastTouchByBirth.set(b, i)
    }
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const pos60 = ageSnapshotPayloads(baseList, DEFAULT_POS_K)
    const ctx = { bBudget: trace.bBudget, everAged, lastTouchByBirth, step: i, nextDemandTime }
    const t0 = performance.now()
    const res = runPolicyOnBaseList(baseList, { type: oracle ? "oracle" : cfg.family, K_min: cfg?.K_min, B_nonrepro: cfg?.B_nonrepro }, ctx)
    const t1 = performance.now()
    const stored = res.messages

    // Update everAged and advance oracle demand pointers for demands at this step
    for (let r = 0; r < stored.length; r += 1) {
      const row = stored[r]
      for (let pi = 0; pi < row.content.length; pi += 1) {
        const p = row.content[pi]
        if (p?.type === "tool-result" && p.aged === true) everAged.add(partKey(row.vccSeq, pi))
      }
    }
    if (oracle) {
      for (const d of demandAt[i]) {
        const k = partKey(d.vccSeq, d.partIndex)
        const times = timesByKey.get(k)
        let ptr = ptrByKey.get(k)
        while (ptr < times.length && times[ptr] <= i) ptr += 1
        ptrByKey.set(k, ptr)
        nextDemandTime.set(k, ptr < times.length ? times[ptr] : Number.POSITIVE_INFINITY)
      }
    }

    // Invariants on 100% of steps
    inv.checkedSteps += 1
    const structErr = checkStructuralInvariants(stored, pos60, baseList)
    if (structErr) {
      if (structErr.startsWith("vccSeq") || structErr === "row-count" || structErr === "part-count") inv.identityUntouched = false
      else inv.nonToolIdentical = false
      if (!inv.firstFailure) inv.firstFailure = `step ${i}: ${structErr}`
    }
    const prevNowByKey = new Map()
    let liveBytesNow = 0
    for (const row of stored) {
      for (let pi = 0; pi < row.content.length; pi += 1) {
        const p = row.content[pi]
        if (p?.type !== "tool-result") continue
        const key = partKey(row.vccSeq, pi)
        prevNowByKey.set(key, p.aged === true)
        if (partLive(p)) liveBytesNow += bodyBytes(p)
      }
    }
    if (prevStoredByKey !== null) {
      for (const [k, wasAged] of prevStoredByKey.entries()) {
        if (wasAged && prevNowByKey.has(k) && prevNowByKey.get(k) !== true) {
          inv.monotonic = false
          if (!inv.firstFailure) inv.firstFailure = `step ${i}: un-aged part ${k}`
        }
      }
    }
    prevStoredByKey = prevNowByKey
    maxLiveBytesSeen = Math.max(maxLiveBytesSeen, liveBytesNow)
    if (!oracle && liveBytesNow > trace.bBudget) {
      inv.maxLiveBytesCapRespected = false
      if (!inv.firstFailure) inv.firstFailure = `step ${i}: unaged bytes ${liveBytesNow} > cap ${trace.bBudget}`
    }

    const envBytes = computeEnvelopeBytes(stored, lenCache)
    envelopeLengths.push(envBytes)
    if (i === 0 || i === messages.length - 1 || i % 97 === 0) {
      const direct = snapshotWriteBytes({ version: 2, messages: stored })
      inv.crossChecks += 1
      if (direct !== envBytes) inv.crossCheckMismatches += 1
    }

    const bySeq = new Map(stored.map((m) => [m.vccSeq, m]))
    for (const d of demandAt[i]) recordDemand(hitsByGroup, d, demandHit(bySeq, d))
    bytesSum += liveBytesNow
    unagedCountSum += countUnagedParts(stored)
    steps += 1
    if (i === messages.length - 1) storedFinal = stored
    cpuMs.push(t1 - t0)
  }
  const totalWallMs = performance.now() - tStartAll
  cpuMs.sort((a, b) => a - b)

  // I5 recall spot-checks on final retained snapshot
  const recallSpot = runRecallSpotChecks(storedFinal, trace)

  const sortedEnv = [...envelopeLengths].sort((a, b) => a - b)
  const envStats = pctStats(sortedEnv)
  const crossRate = envelopeLengths.filter((b) => b > MAX_SNAPSHOT_WRITE_BYTES).length / envelopeLengths.length
  const meanUnagedBytes = bytesSum / steps
  const allInvPass = inv.monotonic && inv.nonToolIdentical && inv.identityUntouched && inv.crossCheckMismatches === 0 && inv.maxLiveBytesCapRespected && recallSpot.passed === recallSpot.checks && recallSpot.checks > 0

  return {
    label: oracle ? "oracle-future (non-causal diagnostic upper bound)" : `${cfg.family}(K_min=${cfg.K_min}, B_nonrepro=${cfg.B_nonrepro})`,
    family: oracle ? "oracle-future" : cfg.family,
    params: oracle ? null : { K_min: cfg.K_min, B_nonrepro: cfg.B_nonrepro },
    eligibleForGate: !oracle,
    summary: summarizeDemandGroups(hitsByGroup),
    meanUnagedBytes: round(meanUnagedBytes, 1),
    _meanUnagedBytesExact: meanUnagedBytes,
    meanUnagedCount: round(unagedCountSum / steps, 2),
    maxLiveBytesSeen,
    envelope: { mean: envStats.mean, median: envStats.median, p95: envStats.p95, max: envStats.max, crossRateOver1MB: round(crossRate, 6), crossCount: envelopeLengths.filter((b) => b > MAX_SNAPSHOT_WRITE_BYTES).length, steps: envelopeLengths.length },
    invariants: { pass: allInvPass, ...inv, recallSpot },
    // Non-deterministic perf metrics returned separately for stderr only (stripped before JSON)
    _perf: { policyOnlyMsMean: round(mean(cpuMs), 4), policyOnlyMsP95: round(percentileSorted(cpuMs, 0.95), 4), policyOnlyMsMax: round(cpuMs[cpuMs.length - 1] || 0, 4), totalWallMs: round(totalWallMs, 1) },
  }
}

function runRecallSpotChecks(storedFinal, trace) {
  if (!storedFinal || storedFinal.length === 0) return { checks: 0, passed: 0 }
  const maxVccSeq = storedFinal[storedFinal.length - 1].vccSeq
  const origAt = (row, pi) => trace.messages[row.vccSeq - 1]?.content?.[pi]
  let agedSeen = 0
  let unagedSeen = 0
  for (const row of storedFinal) {
    for (let pi = 0; pi < row.content.length; pi += 1) {
      const p = row.content[pi]
      if (p?.type !== "tool-result") continue
      const o = origAt(row, pi)
      if (typeof o?.result?.value !== "string") continue
      if (p.aged === true && agedSeen < 2) {
        agedSeen += 1
      } else if (partLive(p) && unagedSeen < 2) {
        unagedSeen += 1
      }
    }
  }
  if (agedSeen === 0 && unagedSeen === 0) return { checks: 0, passed: 0 }
  let checks = 0
  let passed = 0
  let aDone = 0
  let uDone = 0
  for (const row of storedFinal) {
    for (let pi = 0; pi < row.content.length; pi += 1) {
      const p = row.content[pi]
      if (p?.type !== "tool-result") continue
      const o = origAt(row, pi)
      if (typeof o?.result?.value !== "string") continue
      if (p.aged === true && aDone < agedSeen) {
        aDone += 1
        checks += 1
        const r = recallFromSnapshot(storedFinal, [{ start: row.vccSeq, end: row.vccSeq }], 200000, { nextSeq: maxVccSeq + 1 })
        if (r.text.includes("payload aged out")) passed += 1
      } else if (partLive(p) && uDone < unagedSeen) {
        uDone += 1
        checks += 1
        const r = recallFromSnapshot(storedFinal, [{ start: row.vccSeq, end: row.vccSeq }], 200000, { nextSeq: maxVccSeq + 1 })
        if (r.text.includes(o.result.value.slice(0, 40)) && !r.text.includes("payload aged out")) passed += 1
      }
    }
  }
  return { checks, passed }
}

// Find exact K* minimizing |meanBytes(K) - targetB| on integer K in [0..500].
function findBestEqualBytePos(curve, targetB) {
  let bestK = 0
  let bestDiff = Math.abs(curve[0] - targetB)
  for (let K = 1; K <= MAX_MESSAGES; K += 1) {
    const d = Math.abs(curve[K] - targetB)
    if (d < bestDiff - 1e-9) {
      bestDiff = d
      bestK = K
    }
  }
  return bestK
}

// Evaluate one complete trace (all baselines, matched-byte best K, 4 causal arms, oracle).
function evaluateTrace(trace, label, extra = {}) {
  // Pass 1: production positional grid (baselines measured directly)
  const pos = new Map()
  for (const K of POS_GRID) pos.set(K, runPositionalArm(trace, K))
  const pos60 = pos.get(DEFAULT_POS_K)
  // Verify curve equals simulated mean unaged bytes for every simulated pos-K
  const curve = computePositionalByteCurve(trace.messages)
  let curveMaxErr = 0
  for (const [K, p] of pos.entries()) curveMaxErr = Math.max(curveMaxErr, Math.abs(curve[K] - p.meanUnagedBytes))
  const bBudget = Math.round(pos60.meanUnagedBytes)
  trace.bBudget = bBudget
  const bestK = findBestEqualBytePos(curve, bBudget)
  const bestPos = bestK === DEFAULT_POS_K ? pos60 : runPositionalArm(trace, bestK)
  // Also verify histogram matches bestPos (non-grid K)
  curveMaxErr = Math.max(curveMaxErr, Math.abs(curve[bestK] - bestPos.meanUnagedBytes))
  if (curveMaxErr > 1e-6) throw new Error(`positional byte curve cross-check failed: maxErr=${curveMaxErr}`)
  const km1 = Math.max(0, bestK - 1)
  const kp1 = Math.min(MAX_MESSAGES, bestK + 1)

  const runCandidate = (cfg, isOracle) => {
    const r = runCandidateArm(trace, cfg, isOracle)
    const pos60CrossRate = pos60.envelopeLengths.filter((b) => b > MAX_SNAPSHOT_WRITE_BYTES).length / pos60.envelopeLengths.length
    const pos60EnvP95 = percentileSorted(pos60.envelopeSorted, 0.95)
    // Envelope non-increase checks vs pos-60 (I3)
    const crossingNonIncrease = r.envelope.crossRateOver1MB <= pos60CrossRate + EPS
    const p95NonIncrease = r.envelope.p95 <= pos60EnvP95
    r.envelopeCrossingNonIncreaseVsPos60 = crossingNonIncrease
    r.envelopeP95NonIncreaseVsPos60 = p95NonIncrease
    if (!isOracle) r.invariants.pass = r.invariants.pass && crossingNonIncrease
    if (!isOracle) {
      const kCeil = findCeilingK(curve, r._meanUnagedBytesExact)
      const matchedPos = pos.has(kCeil) ? pos.get(kCeil) : runPositionalArm(trace, kCeil)
      const kNear = findBestEqualBytePos(curve, r._meanUnagedBytesExact)
      const kBelow = Math.max(0, kCeil - 1)
      r.posMatch = {
        K: kCeil,
        meanUnagedBytes: round(matchedPos.meanUnagedBytes, 1),
        kNearest: kNear,
        kNearestMeanBytes: round(curve[kNear], 1),
        bracketBelowK: kBelow,
        bracketBelowMeanBytes: round(curve[kBelow], 1),
        summary: matchedPos.summary,
      }
    }
    return r
  }

  const candidates = CANDIDATE_CONFIGS.map((cfg) => runCandidate(cfg, false))
  const oracle = runCandidate(null, true)

  const posSummaryForReport = [...pos.entries()].map(([K, p]) => ({
    label: `pos-${K} (production ageSnapshotPayloads)`,
    K,
    summary: p.summary,
    meanUnagedBytes: round(p.meanUnagedBytes, 1),
    meanUnagedCount: round(p.meanUnagedCount, 2),
    envelope: { median: p.envelopeSorted[Math.floor(p.envelopeSorted.length / 2)], p95: percentileSorted(p.envelopeSorted, 0.95), max: p.envelopeSorted[p.envelopeSorted.length - 1], crossRateOver1MB: round(p.envelopeLengths.filter((b) => b > MAX_SNAPSHOT_WRITE_BYTES).length / p.envelopeLengths.length, 6) },
  }))

  const stripPerf = (r) => {
    const { _perf, _meanUnagedBytesExact, ...rest } = r
    void _perf
    void _meanUnagedBytesExact
    return rest
  }
  const perf = {
    label,
    baselinesMeanUnagedBytes: Object.fromEntries([...pos.entries()].map(([k, p]) => [`pos-${k}`, round(p.meanUnagedBytes, 1)])),
    bestEqualBytePosK: bestK,
    candidates: Object.fromEntries(CANDIDATE_CONFIGS.map((_c, idx) => [candidates[idx].label, candidates[idx]._perf])),
    oracle: oracle._perf,
  }

  const result = {
    label,
    demandCount: trace.demands.length,
    proxyDemandOracles: extra.proxyDemandOracles ?? false,
    touchKind: trace.touchKind,
    ...(trace.syntheticMeta ? { syntheticMeta: trace.syntheticMeta } : {}),
    bBudgetPos60MeanBytes: bBudget,
    curveCrossCheckMaxAbsErrorBytes: round(curveMaxErr, 6),
    bestEqualBytePos: {
      K: bestK,
      meanUnagedBytes: round(bestPos.meanUnagedBytes, 1),
      meanUnagedCount: round(bestPos.meanUnagedCount, 2),
      neighborKMinus1: { K: km1, meanUnagedBytes: round(curve[km1], 1) },
      neighborKPlus1: { K: kp1, meanUnagedBytes: round(curve[kp1], 1) },
      summary: bestPos.summary,
    },
    posGrid: posSummaryForReport,
    candidates: candidates.map(stripPerf),
    oracle: stripPerf(oracle),
  }
  return { result, perf, posSummaries: pos, bestPosSummary: bestPos.summary, bBudget }
}

// ---------------------------------------------------------------------------
// Suite B: read-only DB trajectories, unique needles, demand proxies, families
// ---------------------------------------------------------------------------

function bestNeedleSubstring(text) {
  if (typeof text !== "string" || text.length < 24) return null
  let best = null
  for (const ln of text.split(/\r?\n/u)) {
    const t = ln.trim()
    if (t.length >= 24 && t.length <= 120 && (best === null || t.length > best.length)) best = t
  }
  return best
}

function normalizeToolInputForCall(toolName, inputObj) {
  if (inputObj && typeof inputObj === "object" && typeof inputObj.command === "string") {
    return { command: inputObj.command }
  }
  // Non-command tools keep a compact deterministic input summary so sibling
  // tool-call shapes match cleanMessage without echoing any text to stdout.
  return { command: `${toolName}:${shaHex(JSON.stringify(inputObj ?? {})).slice(0, 24)}` }
}

function buildSessionTrace(sessionId, db, highWaters, empiricalGaps) {
  const msgRows = db.prepare("SELECT rowid AS mrid, id AS mid, time_created AS tc, data FROM message WHERE session_id = ? AND rowid <= ? ORDER BY time_created ASC, rowid ASC").all(sessionId, highWaters.msgHighWater)
  const partRows = db.prepare("SELECT rowid AS prid, message_id AS mid, data FROM part WHERE session_id = ? AND rowid <= ? ORDER BY rowid ASC").all(sessionId, highWaters.partHighWater)
  const partsByMsg = new Map()
  for (const p of partRows) {
    if (!partsByMsg.has(p.mid)) partsByMsg.set(p.mid, [])
    partsByMsg.get(p.mid).push(p)
  }
  const rawMessages = []
  const toolMetaByRawIndex = new Map()
  const posMap = new Map()
  const lastReadPos = new Map()
  const localGaps = []
  let posCounter = 0
  for (const mr of msgRows) {
    posCounter += 1
    posMap.set(mr.mid, posCounter)
    let m
    try {
      m = JSON.parse(mr.data)
    } catch {
      continue
    }
    const role = m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "assistant"
    const ps = partsByMsg.get(mr.mid) || []
    const content = []
    for (const pr of ps) {
      let d
      try {
        d = JSON.parse(pr.data)
      } catch {
        continue
      }
      if (d?.type === "text" && typeof d.text === "string") {
        content.push({ type: "text", text: d.text })
      } else if (d?.type === "reasoning" && typeof d.text === "string") {
        content.push({ type: "reasoning", text: d.text })
      } else if (d?.type === "tool" && d.state?.status === "completed" && typeof d.state.output === "string") {
        content.push({ type: "tool-call", id: `c-${pr.prid}`, name: d.tool || "unknown", input: normalizeToolInputForCall(d.tool, d.state.input) })
        content.push({ type: "tool-result", id: d.callID || `t-${pr.prid}`, name: d.tool || "unknown", result: { type: "text", value: d.state.output } })
      }
    }
    const idx = rawMessages.length
    rawMessages.push({ id: `m-${idx + 1}`, role, content })
    toolMetaByRawIndex.set(idx, { isBashTool: content.some((p) => p.type === "tool-result" && (p.name === "bash" || p.name === "shell")), isReadTool: content.some((p) => p.type === "tool-result" && p.name === "read") })
    // Track repeat-read distinct-message gaps within this trace for empirical lag pool
    for (const p of content) {
      if (p.type === "tool-call" && p.name === "read") {
        // Use raw DB filePath from part input if available via toolMeta? Avoid paths in memory keys — hash input is already fine; use sig hash
        const sig = callSignature(p)
        if (lastReadPos.has(sig)) {
          const prev = lastReadPos.get(sig)
          const gap = posCounter - prev
          if (gap > 0) {
            localGaps.push(gap)
            lastReadPos.set(sig, posCounter)
          }
        } else {
          lastReadPos.set(sig, posCounter)
        }
      }
    }
  }

  // Clean via production cleanMessage, drop empty-content non-user shells? cleanMessage keeps user/tool shells; keep non-empty content to mirror adapter request cleaning closely (check adapter clean behavior: cleanMessage drops system; keeps empty shells to preserve seqs). Keep all cleanMessage outputs; drop assistant messages with 0 content parts to avoid step-only shells? cleanMessage keeps assistant empty content (line 150 returns content array even if empty). Use cleanMessage directly (production behavior).
  const cleaned = []
  for (const m of rawMessages) {
    const c = cleanMessage(m)
    if (c !== null) cleaned.push(c)
  }
  // Re-index after clean drops (system dropped upstream already): assign sequential vccSeq 1..N
  cleaned.forEach((m, i) => {
    m.id = `m-${i + 1}`
    m.vccSeq = i + 1
  })
  const N = cleaned.length
  void toolMetaByRawIndex
  void posMap

  // Collect tool-result body positions by class
  const bashBodies = []
  const readBodies = []
  for (let i = 0; i < N; i += 1) {
    for (let pi = 0; pi < cleaned[i].content.length; pi += 1) {
      const p = cleaned[i].content[pi]
      if (p?.type === "tool-result" && typeof p.result?.value === "string") {
        const rec = { birthIndex: i, partIndex: pi, value: p.result.value }
        if (p.name === "bash" || p.name === "shell") bashBodies.push(rec)
        else if (p.name === "read") readBodies.push(rec)
      }
    }
  }

  // Unique existing substrings (never printed)
  const findUniqueNeedles = (bodies) => {
    const allVals = [...bashBodies, ...readBodies].map((b) => b.value)
    const seenCand = new Set()
    const out = []
    const maxCand = Math.min(400, bodies.length)
    const stride = bodies.length / Math.max(1, maxCand)
    for (let k = 0; k < maxCand; k += 1) {
      const b = bodies[Math.floor(k * stride)]
      const s = bestNeedleSubstring(b.value)
      if (s === null || seenCand.has(s)) continue
      seenCand.add(s)
      let count = 0
      for (const v of allVals) if (v.includes(s)) { count += 1; if (count > 1) break }
      if (count === 1) out.push({ birthIndex: b.birthIndex, partIndex: b.partIndex, needle: s })
    }
    return out
  }
  const bashNeedles = findUniqueNeedles(bashBodies)
  const readNeedles = findUniqueNeedles(readBodies)

  const birthLo = Math.min(150, Math.floor(N * 0.1))
  const birthHi = N - 320
  const bashEligible = bashNeedles.filter((n) => n.birthIndex >= birthLo && n.birthIndex < birthHi)
  const readEligible = readNeedles.filter((n) => n.birthIndex >= birthLo && n.birthIndex < birthHi)

  // Total tool counts for share calculations
  const totalToolParts = bashBodies.length + readBodies.length + countOtherTools(cleaned)
  const bashToolCount = bashBodies.length
  const readToolCount = readBodies.length
  const hash = shaHex(sessionId).slice(0, 16)

  if (N < 300 || bashEligible.length < 60 || readEligible.length < 25 || birthHi <= birthLo) {
    return {
      eligible: false,
      summary: { hash, N, bashToolCount, readToolCount, bashShare: totalToolParts ? bashToolCount / totalToolParts : 0, readShare: totalToolParts ? readToolCount / totalToolParts : 0, bashUniqueNeedles: bashEligible.length, readUniqueNeedles: readEligible.length, totalToolParts },
      localGaps,
    }
  }

  // Build three pre-registered proxy demand oracles on this session
  const shortGapPool = empiricalGaps.filter((g) => g >= 1 && g <= 60)
  const demands = []
  const pushNeedleDemand = (n, lag, group, cohort) => {
    demands.push({
      atIndex: n.birthIndex + lag,
      birthIndex: n.birthIndex,
      partIndex: n.partIndex,
      vccSeq: n.birthIndex + 1,
      needle: n.needle,
      group,
      cohort,
    })
  }
  // (i) non-repro short + heavy (separate seeds so composition changes cannot reshuffle the other)
  const randShort = lcg(1001 + hash.charCodeAt(0) * 31 + hash.charCodeAt(5))
  for (let k = 0; k < 240; k += 1) {
    const n = bashEligible[Math.floor(randShort() * bashEligible.length)]
    const lag = shortGapPool.length ? shortGapPool[Math.floor(randShort() * shortGapPool.length)] : 1 + Math.floor(randShort() * 60)
    const boundedLag = Math.min(60, Math.max(1, lag))
    pushNeedleDemand(n, boundedLag, "nonrepro", "short-lag")
  }
  const randHeavy = lcg(2003 + hash.charCodeAt(2) * 37 + hash.charCodeAt(9))
  for (let k = 0; k < 240; k += 1) {
    const n = bashEligible[Math.floor(randHeavy() * bashEligible.length)]
    pushNeedleDemand(n, 60 + Math.floor(randHeavy() * 241), "nonrepro", "heavy-tail")
  }
  // (ii) read control (n = 200, lag 5..200)
  const randRead = lcg(3007 + hash.charCodeAt(4) * 41)
  for (let k = 0; k < 200; k += 1) {
    const n = readEligible[Math.floor(randRead() * readEligible.length)]
    pushNeedleDemand(n, 5 + Math.floor(randRead() * 196), "read", "read-mixed-lag")
  }
  // (iii) uniform cold bash baseline (120 checks at evenly spaced atIndex in [450, N-1])
  const bashAll = bashBodies.filter((b) => b.birthIndex < N - 20)
  for (let k = 0; k < 120; k += 1) {
    const atIndex = Math.min(N - 1, 450 + Math.floor((k * (N - 1 - 450)) / 119))
    const pool = bashAll.filter((b) => atIndex - b.birthIndex >= 20 && atIndex - b.birthIndex <= 480)
    if (!pool.length) continue
    const pick = pool[Math.floor(randRead() * pool.length)]
    demands.push({ atIndex, birthIndex: pick.birthIndex, partIndex: pick.partIndex, vccSeq: pick.birthIndex + 1, needle: pick.value.slice(0, 64), group: "cold", cohort: "uniform-cold" })
  }
  // Note: cold baseline uses deterministic 64-char prefix as needle on the target birth row;
  // to guarantee needle uniqueness property irrelevant here because row is exact vccSeq,
  // exact-body check on that row is by vccSeq + includes(prefix) — still exact row+part target.
  // Replace with full first line or exact slice known to exist in that exact body:
  for (const d of demands) {
    if (d.group === "cold") {
      const orig = cleaned[d.birthIndex].content[d.partIndex].result.value
      d.needle = orig.slice(0, Math.min(80, orig.length))
    }
  }
  demands.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  void localGaps

  return {
    eligible: true,
    sessionId,
    trace: {
      label: hash,
      messages: cleaned,
      demands,
      touchKind: "real historical tool-call input re-run parts (causal — tool-call input seen at step i only)",
    },
    summary: { hash, N, bashToolCount, readToolCount, totalToolParts, bashShare: bashToolCount / totalToolParts, readShare: readToolCount / totalToolParts, bashUniqueNeedles: bashEligible.length, readUniqueNeedles: readEligible.length },
  }
}

function countOtherTools(cleaned) {
  let c = 0
  for (const m of cleaned) for (const p of m.content) {
    if (p?.type === "tool-result" && p.name !== "bash" && p.name !== "shell" && p.name !== "read") c += 1
  }
  return c
}

// Compute Part C-style empirical repeat-read distinct-message gaps across the
// recent DB part scan window (all read filePaths hashed in memory — never printed).
function computeEmpiricalReadGaps(db, partHighWater) {
  const stmt = db.prepare("SELECT rowid AS rid, message_id AS mid, session_id AS sid, data FROM part WHERE rowid <= ? AND rowid > ? ORDER BY rowid DESC")
  const posBySession = new Map()
  const lastReadBySession = new Map()
  const gaps = []
  const toolNames = new Map()
  const sessionToolCounts = new Map()
  let scanned = 0
  let cur = partHighWater
  const lower = partHighWater - SCAN_PART_WINDOW
  while (cur > lower) {
    const rows = stmt.all(cur, Math.max(0, cur - 20000))
    if (rows.length === 0) break
    for (const r of rows) {
      scanned += 1
      let d
      try {
        d = JSON.parse(r.data)
      } catch {
        continue
      }
      if (d?.type !== "tool") continue
      toolNames.set(d.tool || "unknown", (toolNames.get(d.tool || "unknown") || 0) + 1)
      if (!sessionToolCounts.has(r.sid)) sessionToolCounts.set(r.sid, { total: 0, bash: 0, read: 0 })
      const st = sessionToolCounts.get(r.sid)
      st.total += 1
      if (d.tool === "bash") st.bash += 1
      if (d.tool === "read") st.read += 1
      if (!posBySession.has(r.sid)) posBySession.set(r.sid, new Map())
      const pm = posBySession.get(r.sid)
      if (!pm.has(r.mid)) pm.set(r.mid, pm.size + 1)
      if (d.tool !== "read") continue
      const fp = d.state?.input?.filePath
      if (typeof fp !== "string" || fp.length === 0) continue
      const key = shaHex(fp)
      const pos = pm.get(r.mid)
      if (!lastReadBySession.has(r.sid)) lastReadBySession.set(r.sid, new Map())
      const lm = lastReadBySession.get(r.sid)
      if (lm.has(key)) {
        const gap = pos - lm.get(key)
        if (gap > 0) {
          gaps.push(gap)
          lm.set(key, pos)
        }
      } else {
        lm.set(key, pos)
      }
    }
    cur = rows[rows.length - 1].rid - 1
  }
  gaps.sort((a, b) => a - b)
  return {
    gaps,
    scannedParts: scanned,
    toolNames: Object.fromEntries([...toolNames.entries()].sort((a, b) => b[1] - a[1])),
    candidateSessionIds: [...sessionToolCounts.entries()]
      .filter(([, v]) => v.total >= 250)
      .map(([sid]) => sid),
  }
}

function mergeSummaries(summaries) {
  const acc = new Map()
  for (const s of summaries) {
    for (const [k, v] of Object.entries(s)) {
      if (!acc.has(k)) acc.set(k, { hits: 0, checks: 0 })
      const a = acc.get(k)
      a.hits += v.hits
      a.checks += v.checks
    }
  }
  return summarizeDemandGroups(acc)
}

// Re-aggregate a per-session run's summaries into a pooled family summary per metric.
function runFamily(familyId, sessions) {
  // sessions: array of { trace, label, sessionId }
  const perSessionResults = []
  const perSessionPosSummaryMaps = []
  const perSessionBestSummaryMaps = []
  const perSessionCandMaps = CANDIDATE_CONFIGS.map(() => [])
  const perSessionOracleMaps = []

  sessions.forEach((s, idx) => {
    const ev = evaluateTrace({ ...s.trace, demands: [...s.trace.demands] }, `${familyId}-S${idx}`)
    perSessionResults.push(ev)
    perSessionPosSummaryMaps.push(ev.posSummaries)
    perSessionBestSummaryMaps.push(ev.bestPosSummary)
    CANDIDATE_CONFIGS.forEach((_, ci) => {
      perSessionCandMaps[ci].push(ev.result.candidates[ci].summary)
    })
    perSessionOracleMaps.push(ev.result.oracle.summary)
  })

  // Pool summaries: pos K pooled by summing hits/checks across family sessions for fixed K
  const pooledPos = {}
  for (const K of POS_GRID) {
    pooledPos[`pos-${K}`] = mergeSummaries(perSessionPosSummaryMaps.map((m) => m.get(K).summary))
  }
  // For best-equal-byte-pos: each session uses its own matched K*_s; sum that session's bestPosSummary
  const pooledBest = mergeSummaries(perSessionBestSummaryMaps)
  const meanB = mean(perSessionResults.map((r) => r.result.bBudgetPos60MeanBytes))

  const poolCandidates = (maps) => maps.map((m) => mergeSummaries(m))

  // Build candidate gate metrics using pooled coverage computed from pooled per-session sims.
  // Re-run summaries directly from per-session sims is exact for fixed K and best-pos;
  // for candidates we also need mean unaged bytes / envelope / invariants pooled:
  const candidates = CANDIDATE_CONFIGS.map((cfg, ci) => {
    const results = perSessionResults.map((ev) => ev.result.candidates[ci])
    const summary = poolCandidates(perSessionCandMaps)[ci]
    const posMatchSummary = mergeSummaries(results.map((r) => r.posMatch.summary))
    const crossMax = Math.max(...results.map((r) => r.envelope.crossRateOver1MB))
    const invPass = results.every((r) => r.invariants.pass)
    return {
      label: results[0].label,
      family: cfg.family,
      params: cfg.params,
      eligibleForGate: true,
      summary,
      posMatchSummary,
      posMatchKPerSession: results.map((r) => r.posMatch.K),
      posMatchMeanBytesMean: round(mean(results.map((r) => r.posMatch.meanUnagedBytes)), 1),
      meanUnagedBytesAcrossSessions: round(mean(results.map((r) => r.meanUnagedBytes)), 1),
      maxCrossRateOver1MB: round(crossMax, 6),
      envelopeCrossingNonIncreaseAllSessions: results.every((r) => r.envelopeCrossingNonIncreaseVsPos60),
      invariantsAllSessionsPass: invPass,
    }
  })
  const posGridRows = POS_GRID.map((K) => ({
    label: `pos-${K}`,
    summary: pooledPos[`pos-${K}`],
    meanUnagedBytesMeanAcrossSessions: round(mean(perSessionResults.map((r) => r.result.posGrid.find((g) => g.K === K).meanUnagedBytes)), 1),
  }))

  const posGridBestCov = (metric) => {
    let best = 0
    for (const K of POS_GRID) {
      const s = pooledPos[`pos-${K}`]
      const v = metricFromSummary(s, metric)
      if (v !== null && v > best) best = v
    }
    return best
  }

  const metricPairForSummary = (s) => {
    const nr = metricFromSummary(s, "nonreproOverall")
    const ht = metricFromSummary(s, "heavyTail")
    return { nonreproOverall: nr === null ? null : round(nr, 6), heavyTail: ht === null ? null : round(ht, 6) }
  }

  const candReport = candidates.map((c) => {
    const m = metricPairForSummary(c.summary)
    const bestM = metricPairForSummary(c.posMatchSummary)
    const posM = { nonreproOverall: round(posGridBestCov("nonreproOverall"), 6), heavyTail: round(posGridBestCov("heavyTail"), 6) }
    const bestDelta = {
      nonreproOverall: m.nonreproOverall !== null ? round((m.nonreproOverall - bestM.nonreproOverall) * 100, 2) : null,
      heavyTail: m.heavyTail !== null ? round((m.heavyTail - bestM.heavyTail) * 100, 2) : null,
    }
    // Use raw pooled ratios from integer hits/checks for gate precision
    const exactM = {
      nonreproOverall: exactGroupRatio(c.summary, "group:nonrepro"),
      heavyTail: exactGroupRatio(c.summary, "cohort:heavy-tail"),
    }
    const exactBest = {
      nonreproOverall: exactGroupRatio(c.posMatchSummary, "group:nonrepro"),
      heavyTail: exactGroupRatio(c.posMatchSummary, "cohort:heavy-tail"),
    }
    const exactPos = {}
    for (const key of ["group:nonrepro", "cohort:heavy-tail"]) {
      exactPos[key] = Math.max(...POS_GRID.map((K) => exactGroupRatio(pooledPos[`pos-${K}`], key)))
    }
    const baseRaw = {
      nonreproOverall: Math.max(exactBest.nonreproOverall, exactPos["group:nonrepro"]),
      heavyTail: Math.max(exactBest.heavyTail, exactPos["cohort:heavy-tail"]),
    }
    return {
      ...c,
      metrics: m,
      bestEqualBytePosMetrics: bestM,
      bestPosGridMetrics: posM,
      baselineForGateMetrics: {
        nonreproOverall: round(baseRaw.nonreproOverall, 6),
        heavyTail: round(baseRaw.heavyTail, 6),
      },
      deltaVsBestEqualBytePosPp: bestDelta,
      deltaVsGateBaselinePp: {
        nonreproOverall: round((exactM.nonreproOverall - baseRaw.nonreproOverall) * 100, 2),
        heavyTail: round((exactM.heavyTail - baseRaw.heavyTail) * 100, 2),
      },
      readControlSummary: c.summary["group:read"] ?? null,
      coldSummary: c.summary["group:cold"] ?? null,
      _gateExact: {
        deltaNonrepro: exactM.nonreproOverall - baseRaw.nonreproOverall,
        deltaHeavy: exactM.heavyTail - baseRaw.heavyTail,
        readControlSummary: c.summary["group:read"] ?? null,
        coldSummary: c.summary["group:cold"] ?? null,
      },
    }
  })
  void pooledBest

  const posRowsOut = posGridRows.map((p) => ({
    ...p,
    metrics: metricPairForSummary(p.summary),
  }))
  const bestRow = {
    label: "best-equal-byte-pos (per-session K*_s matched to each session's pos-60 mean unaged bytes)",
    meanUnagedBytesMeanAcrossSessions: round(mean(perSessionResults.map((r) => r.result.bestEqualBytePos.meanUnagedBytes)), 1),
    perSessionKStar: perSessionResults.map((r) => r.result.bestEqualBytePos.K),
    summary: mergeSummaries(perSessionBestSummaryMaps),
    metrics: metricPairForSummary(mergeSummaries(perSessionBestSummaryMaps)),
  }

  const oracleMerged = mergeSummaries(perSessionOracleMaps)
  return {
    familyId,
    sessionCount: sessions.length,
    validFamily: sessions.length >= MIN_SESSIONS_PER_FAMILY,
    sessionSummaries: sessions.map((s, idx) => ({ ordinal: `${familyId}-S${idx}`, ...s.summary, bBudgetPos60MeanBytes: perSessionResults[idx].result.bBudgetPos60MeanBytes, bestEqualBytePosK: perSessionResults[idx].result.bestEqualBytePos.K, bestKMeanUnagedBytes: perSessionResults[idx].result.bestEqualBytePos.meanUnagedBytes })),
    meanUnagedBytesBudgetMean: round(meanB, 1),
    posGrid: posRowsOut,
    bestEqualBytePos: bestRow,
    oracleFutureDiagnostic: { metrics: metricPairForSummary(oracleMerged), nonreproSummary: oracleMerged["group:nonrepro"] ?? null, heavyTailSummary: oracleMerged["cohort:heavy-tail"] ?? null },
    candidates: candReport,
    invariantsAllCandidatesPass: candidates.every((c) => c.invariantsAllSessionsPass),
    _perf: perSessionResults.map((ev) => ev.perf),
  }
}

function suiteAFamilyEvaluation(label, evaluated) {
  // Wrap single-workload evaluateTrace output into family-like comparison metrics for uniform gate evaluation
  const posS = evaluated.posSummaries
  const basePosNR = Math.max(...POS_GRID.map((K) => exactGroupRatio(posS.get(K).summary, "group:nonrepro")))
  const basePosHT = Math.max(...POS_GRID.map((K) => exactGroupRatio(posS.get(K).summary, "cohort:heavy-tail")))
  const candidates = evaluated.result.candidates.map((c) => {
    const baseBestNR = exactGroupRatio(c.posMatch.summary, "group:nonrepro")
    const baseBestHT = exactGroupRatio(c.posMatch.summary, "cohort:heavy-tail")
    const hasHT = Boolean(c.summary["cohort:heavy-tail"]?.checks)
    return {
      label: c.label,
      family: c.family,
      params: c.params,
      posMatchK: c.posMatch.K,
      posMatchMeanBytes: c.posMatch.meanUnagedBytes,
      metrics: { nonreproOverall: round(exactGroupRatio(c.summary, "group:nonrepro"), 6), heavyTail: hasHT ? round(exactGroupRatio(c.summary, "cohort:heavy-tail"), 6) : null },
      deltaVsBestEqualBytePosPp: {
        nonreproOverall: round((exactGroupRatio(c.summary, "group:nonrepro") - baseBestNR) * 100, 2),
        heavyTail: hasHT ? round((exactGroupRatio(c.summary, "cohort:heavy-tail") - baseBestHT) * 100, 2) : null,
      },
      deltaVsGateBaselinePp: {
        nonreproOverall: round((exactGroupRatio(c.summary, "group:nonrepro") - Math.max(baseBestNR, basePosNR)) * 100, 2),
        heavyTail: hasHT ? round((exactGroupRatio(c.summary, "cohort:heavy-tail") - Math.max(baseBestHT, basePosHT)) * 100, 2) : null,
      },
      readControlSummary: c.summary["group:read"] ?? null,
      coldSummary: c.summary["group:cold"] ?? null,
      invariantsPass: c.invariants.pass,
      _gateExact: {
        deltaNonrepro: exactGroupRatio(c.summary, "group:nonrepro") - Math.max(baseBestNR, basePosNR),
        deltaHeavy: (hasHT ? exactGroupRatio(c.summary, "cohort:heavy-tail") : 0) - Math.max(baseBestHT, basePosHT),
        invariantsPass: c.invariants.pass,
      },
    }
  })
  return {
    label,
    bBudget: evaluated.bBudget,
    bestEqualBytePosK: evaluated.result.bestEqualBytePos.K,
    bestMeanBytes: evaluated.result.bestEqualBytePos.meanUnagedBytes,
    pos20to150NR: POS_GRID.map((K) => ({ K, nonreproPct: round(exactGroupRatio(posS.get(K).summary, "group:nonrepro") * 100, 2) })),
    posGridBestNonreproPct: round(basePosNR * 100, 2),
    posGridBestHeavyTailPct: basePosHT > 0 ? round(basePosHT * 100, 2) : null,
    candidates,
    oracleHeavyTailPct: round(exactGroupRatio(evaluated.result.oracle.summary, "cohort:heavy-tail") * 100, 2),
    _full: evaluated.result,
  }
}

function main() {
  const started = performance.now()
  const suiteAWorkloads = [
    { id: "A-maintained", label: "maintained working set (Part B clustered seed 4242)", trace: buildPartBRegime("clustered", 4242) },
    { id: "A-stale-signal", label: "stale-signal boundary (Part B long-lead seed 5557)", trace: buildPartBRegime("long-lead", 5557) },
    { id: "A-memoryless-null", label: "memoryless null (Part B seed 9911)", trace: buildPartBRegime("memoryless-null", 9911) },
    { id: "A-mixed-class", label: "mixed bash/read interleaved (seed 20261229)", trace: buildMixedClassWorkload(20261229) },
  ]
  const suiteAResults = []
  const suiteAEvals = new Map()
  const perfLog = []
  for (const w of suiteAWorkloads) {
    const ev = evaluateTrace(w.trace, w.id)
    perfLog.push(ev.perf)
    suiteAEvals.set(w.id, suiteAFamilyEvaluation(w.id, ev))
    suiteAResults.push(ev.result)
  }

  const out = {
    study: "Phase 2 reference-aware snapshot payload retention at equal byte budget (offline-only)",
    plan: "docs/research/read-path-paging-and-payload-retention-plan.md §3",
    runtimeVersions: { node: process.version, opencodePlugin: readPkgVersion("node_modules/@opencode/plugin/package.json") },
    preRegistration: {
      maxMessages: MAX_MESSAGES,
      posGrid: POS_GRID,
      bBudgetRule: "B_bytes = round(pos-60 mean unaged UTF-8 body bytes on the trace); hard per-step cap for every candidate arm",
      bestEqualBytePosRule: "per-candidate K_cmp = smallest integer K in [0,500] with meanUnagedBodyBytes(K) >= candidate's own mean unaged body bytes (baseline spends >= candidate); Go must also beat all pos-grid K",
      candidateConfigs: CANDIDATE_CONFIGS,
      classificationRule: "name === 'read' => disk-refreshable; all other tool names => nonrepro",
      goThresholds: { targetNonreproOverallDelta: GO_DELTA_MIN, targetHeavyTailDelta: GO_DELTA_MIN, maxNullOrStaleRegression: -REGRESSION_TOLERANCE, minValidSuiteBFamiliesPassing: 2, minSessionsPerFamily: MIN_SESSIONS_PER_FAMILY },
      causalTouchSource: "tool-call input signature re-run matching earlier-born non-repro command signatures (birthIndex < i) only; prose mentions and future demands never read",
      proxyCaveat: "Exact-body demand oracles measure snapshot recoverability (L0/L1 offline), NOT real vcc_recall rates or end-task accuracy.",
    },
    suiteA: suiteAResults,
    suiteB: null,
    gates: null,
  }

  let suiteBGateData = null
  if (!suiteAOnly && existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec("PRAGMA query_only = ON")
    db.exec("PRAGMA temp_store = MEMORY")
    const dbMaxPart = db.prepare("SELECT max(rowid) AS m FROM part").get()?.m ?? 0
    const dbMaxMsg = db.prepare("SELECT max(rowid) AS m FROM message").get()?.m ?? 0
    const highWaters = {
      partHighWater: Number.isSafeInteger(partHighWaterArg) && partHighWaterArg > 0 ? partHighWaterArg : dbMaxPart,
      msgHighWater: Number.isSafeInteger(msgHighWaterArg) && msgHighWaterArg > 0 ? msgHighWaterArg : dbMaxMsg,
    }
    const empirical = computeEmpiricalReadGaps(db, highWaters.partHighWater)
    // Candidate sessions: top 40 by tool count in scan window (already filtered >=250 total tool parts)
    const eligibleSessions = []
    const ineligibleSummaryCount = { total: 0 }
    const seen = new Set()
    for (const sid of empirical.candidateSessionIds) {
      if (seen.has(sid)) continue
      seen.add(sid)
      const built = buildSessionTrace(sid, db, highWaters, empirical.gaps)
      if (built.eligible) eligibleSessions.push(built)
      else ineligibleSummaryCount.total += 1
      if (seen.size >= 40) break
    }
    db.close()

    // Deterministic disjoint family selection (pre-registered)
    const hashOf = (s) => shaHex(s.sessionId).slice(0, 16)
    const f1Pool = [...eligibleSessions].sort((a, b) => b.summary.bashShare - a.summary.bashShare || b.summary.totalToolParts - a.summary.totalToolParts || hashOf(a).localeCompare(hashOf(b)))
    const f1 = f1Pool.slice(0, FAMILY_TARGET_SESSIONS)
    const f1Ids = new Set(f1.map((s) => s.sessionId))
    const f2Pool = eligibleSessions.filter((s) => !f1Ids.has(s.sessionId)).sort((a, b) => b.summary.readShare - a.summary.readShare || b.summary.totalToolParts - a.summary.totalToolParts || hashOf(a).localeCompare(hashOf(b)))
    const f2 = f2Pool.slice(0, FAMILY_TARGET_SESSIONS)

    const fam1 = runFamily("F1", f1)
    const fam2 = runFamily("F2", f2)
    for (const f of [fam1, fam2]) for (const p of f._perf) perfLog.push(p)

    out.suiteB = {
      dbAvailable: true,
      fixedHighWaters: highWaters,
      dbToolAggregateAudit: {
        partsScannedWindow: empirical.scannedParts,
        toolNameCounts: empirical.toolNames,
        toolClassificationCounts: {
          read: empirical.toolNames.read || 0,
          nonrepro: Object.entries(empirical.toolNames).filter(([k]) => k !== "read").reduce((acc, [, v]) => acc + v, 0),
        },
        bashShareOfToolParts: round(((empirical.toolNames.bash || 0) / Math.max(1, Object.values(empirical.toolNames).reduce((a, b) => a + b, 0))), 4),
      },
      empiricalRepeatReadGapPercentiles: {
        n: empirical.gaps.length,
        p10: percentileSorted(empirical.gaps, 0.1),
        p25: percentileSorted(empirical.gaps, 0.25),
        p50: percentileSorted(empirical.gaps, 0.5),
        p75: percentileSorted(empirical.gaps, 0.75),
        p90: percentileSorted(empirical.gaps, 0.9),
        p95: percentileSorted(empirical.gaps, 0.95),
        shareOver60: round(empirical.gaps.filter((g) => g > 60).length / Math.max(1, empirical.gaps.length), 4),
        shortPoolSize1to60: empirical.gaps.filter((g) => g >= 1 && g <= 60).length,
      },
      eligibility: { scannedCandidateSessions: seen.size, eligibleSessions: eligibleSessions.length, ineligibleSessions: ineligibleSummaryCount.total },
      families: [stripGatePrivate(fam1), stripGatePrivate(fam2)],
    }
    suiteBGateData = { fam1, fam2 }
  } else if (!suiteAOnly) {
    out.suiteB = { dbAvailable: false }
  }

  // Gate evaluation (pure exact ratios; oracle excluded)
  const gates = evaluateFrozenGates(suiteAEvals, suiteBGateData)
  out.gates = gates

  // Print deterministic JSON to stdout
  console.log(JSON.stringify(out, null, 2))
  // Non-deterministic perf summary to stderr only (never enters canonical JSON)
  const perfSummary = summarizePerfForStderr(perfLog)
  process.stderr.write(`\n[perf — non-deterministic wall-clock measurements, excluded from cmp'd JSON]\n${JSON.stringify(perfSummary, null, 2)}\n[study wall seconds: ${round((performance.now() - started) / 1000, 2)}]\n`)
}

function stripGatePrivate(fam) {
  const { _perf, candidates, ...rest } = fam
  void _perf
  return {
    ...rest,
    candidates: candidates.map(({ _gateExact, ...c }) => {
      void _gateExact
      return c
    }),
  }
}

function readPkgVersion(rel) {
  try {
    return JSON.parse(readFileSync(rel, "utf8")).version
  } catch {
    return "unknown"
  }
}

function summarizePerfForStderr(perfLog) {
  const rows = []
  for (const p of perfLog) {
    for (const [arm, m] of Object.entries(p.candidates)) {
      rows.push({ trace: p.label, arm, policyOnlyMsMean: m.policyOnlyMsMean, policyOnlyMsP95: m.policyOnlyMsP95 })
    }
    rows.push({ trace: p.label, arm: "oracle-future (diagnostic)", policyOnlyMsMean: p.oracle.policyOnlyMsMean, policyOnlyMsP95: p.oracle.policyOnlyMsP95 })
  }
  return rows
}

function evaluateFrozenGates(suiteAEvals, suiteBGateData) {
  const mixed = suiteAEvals.get("A-mixed-class")
  const memNullFull = suiteAEvals.get("A-memoryless-null")._full
  const staleFull = suiteAEvals.get("A-stale-signal")._full

  const perConfig = CANDIDATE_CONFIGS.map((cfg, ci) => {
    const label = `${cfg.family}(K_min=${cfg.K_min}, B_nonrepro=${cfg.B_nonrepro})`
    // (a) mixed-class gate (exact integer ratios)
    const mixedCand = mixed.candidates[ci]
    const aPass = mixedCand._gateExact.deltaNonrepro >= GO_DELTA_MIN - EPS && mixedCand._gateExact.deltaHeavy >= GO_DELTA_MIN - EPS

    // (c) null and stale regression guards vs candidate's own K_cmp equal-byte positional baseline
    const bestMemNR = memNullFull.candidates[ci].posMatch.summary["group:nonrepro"]
    const bestStaleNR = staleFull.candidates[ci].posMatch.summary["group:nonrepro"]
    const candMem = memNullFull.candidates[ci].summary["group:nonrepro"]
    const candStale = staleFull.candidates[ci].summary["group:nonrepro"]
    const memDelta = (bestMemNR.checks ? candMem.hits / candMem.checks : 0) - (bestMemNR.checks ? bestMemNR.hits / bestMemNR.checks : 0)
    const staleDelta = (bestStaleNR.checks ? candStale.hits / candStale.checks : 0) - (bestStaleNR.checks ? bestStaleNR.hits / bestStaleNR.checks : 0)
    const cPass = memDelta >= -REGRESSION_TOLERANCE - EPS && staleDelta >= -REGRESSION_TOLERANCE - EPS

    // (b) Suite B families
    let passingFamilies = 0
    const famDetails = []
    const suiteBInvariantsOk = suiteBGateData ? [suiteBGateData.fam1, suiteBGateData.fam2].every((f) => !f.validFamily || f.candidates[ci].invariantsAllSessionsPass && f.candidates[ci].envelopeCrossingNonIncreaseAllSessions) : false
    if (suiteBGateData) {
      for (const f of [suiteBGateData.fam1, suiteBGateData.fam2]) {
        const fc = f.candidates[ci]
        const fPass = f.validFamily && fc._gateExact.deltaNonrepro >= GO_DELTA_MIN - EPS && fc._gateExact.deltaHeavy >= GO_DELTA_MIN - EPS
        if (fPass) passingFamilies += 1
        famDetails.push({ familyId: f.familyId, validFamily: f.validFamily, pass: fPass, deltaNonreproPp: round(fc._gateExact.deltaNonrepro * 100, 2), deltaHeavyTailPp: round(fc._gateExact.deltaHeavy * 100, 2) })
      }
    }
    const bPass = passingFamilies >= 2
    const dPass = mixedCand.invariantsPass && suiteBInvariantsOk
    const overall = aPass && bPass && cPass && dPass
    return {
      label,
      config: cfg,
      pass: overall,
      conditions: { mixedClassGatePass: aPass, suiteBFamiliesGatePass: bPass, falsificationGuardsPass: cPass, invariantsPass: dPass },
      mixed: { deltaNonreproPp: mixedCand.deltaVsGateBaselinePp.nonreproOverall, deltaHeavyTailPp: mixedCand.deltaVsGateBaselinePp.heavyTail },
      suiteB: famDetails,
      falsificationGuards: { memorylessNullDeltaPp: round(memDelta * 100, 2), staleSignalDeltaPp: round(staleDelta * 100, 2) },
    }
  })
  const passing = perConfig.filter((p) => p.pass).map((p) => p.label)
  return {
    verdict: suiteBGateData === null ? (suiteAOnly ? "NOT_EVALUATED_SUITE_A_ONLY_SMOKE" : "NULL") : passing.length > 0 ? "GO" : "NULL",
    passingConfigs: passing,
    eligibleConfigCount: CANDIDATE_CONFIGS.length,
    oracleEligible: false,
    perConfig,
  }
}

main()

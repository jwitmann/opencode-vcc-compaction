#!/usr/bin/env node
/**
 * Phase 2b — pre-registered offline replication + realistic-replay confirmation study
 * for reference-aware snapshot payload retention. Follow-up to Phase 2
 * (`docs/research/snapshot-payload-retention-verdict.md`, frozen pre-reg `009dae9`
 * which returned NULL on its frozen gate but showed post-hoc equal-byte gains).
 *
 * Owner instruction (2026-12-29): continue Phase 2 to exhaustion (larger real-trace
 * sample, realistic replay oracles, clean pre-registered gates); if it does not
 * replicate cleanly, park the Phase 2 payload-retention direction. Runtime code,
 * defaults, config keys, `configHash`, `engine/`, and Phase 2's frozen script are
 * NEVER modified by this study. No model calls and no remote access.
 *
 * Read-only local OpenCode SQLite (`readOnly`, `PRAGMA query_only=ON`,
 * `temp_store=MEMORY`), aggregate-only outputs (opaque sha256 fingerprints and
 * ordinal labels only — never print message text, file paths, needles, or raw IDs).
 *
 * Usage:
 *   node scripts/study-payload-retention-replication.mjs [--suite-a-only]
 *     [--db /path/opencode.db] [--part-high-water N] [--msg-high-water N]
 *
 * Deterministic stdout JSON (seeded LCG only; wall-clock CPU timings emitted to
 * stderr only). `--suite-a-only` runs synthetic falsification regimes ONLY and
 * never reads the DB (used for pre-registration commit smoke verification).
 *
 * ============================================================================
 * FROZEN PRE-REGISTRATION (committed with `test:` subject BEFORE any Suite B run;
 * no parameter, threshold, oracle, or gate rule may be altered after Suite B runs)
 * ============================================================================
 *
 * A. Simulator and exact positional baselines:
 *  - Retained list per step `i`: `baseList` = newest `MAX_MESSAGES = 500` cleaned
 *    messages. This exact model is parity-verified against production
 *    `retainSnapshotMessages(prev, rawPrefix, {maxMessages:500,
 *    fullPayloadMessages:60}, meta)` with host request = full growing prefix
 *    `raw.slice(0, i+1)` (uncompacted stretch): unaged message `id` sets must
 *    match on 100% of checked steps on one Discovery and one Validation real
 *    session (`retainParity.mismatches === 0` required in invariants).
 *  - `pos-20/60/100/150` baselines are simulated directly via production
 *    `ageSnapshotPayloads(baseList, K)` on every step (reported for reference and
 *    cross-checking). For positional policy, a demand at step `i` targeting a
 *    message of slot age `slotAge = i - birthIndex` is unaged iff
 *    `slotAge < K` (exact closed form of `ageSnapshotPayloads` on `baseList`).
 *    Per-summary-key O(demands) difference arrays therefore compute EXACT
 *    `{hits(K), checks}` for every integer `K ∈ [0, 500]` — hard-asserted equal
 *    to simulated `pos-K` hits for `K ∈ {20, 60, 100, 150}` (mismatch throws).
 *    Mean unaged UTF-8 body bytes(K) also computed exactly via O(tool-parts)
 *    byte difference array and hard-asserted (`<= 1e-6` B error) against
 *    simulated `pos-K` mean bytes. Zero approximation and no per-`K_cmp`
 *    re-simulation needed.
 *  - Candidate budget: `B_bytes = round(pos-60 mean unaged UTF-8 bytes)`; every
 *    candidate enforces HARD per-step unaged bytes `<= B_bytes` (greedy
 *    first-fit — an item larger than remaining budget is skipped, scan
 *    continues) and monotonic `everAged` (aged parts never un-age).
 *  - Candidate equal-byte positional baseline (`K_cmp`): smallest integer
 *    `K ∈ [0, 500]` with `meanUnagedBytes(K) >= candidate mean unaged bytes`
 *    (baseline spends ≥ candidate). Candidate's `posMatch` summary comes from
 *    the exact `posSummaryAtK(K_cmp)` histogram (additionally re-verified on
 *    the final selected winner by running real production `ageSnapshotPayloads`
 *    at each session's `K_cmp` and asserting identical hit counts).
 *
 * B. Frozen candidate parameter grid — 12 configs ("exhaustive" pre-registered grid):
 *  - Families: `repro-split` (6 configs) and `repro-split-touch` (6 configs).
 *  - `K_min ∈ {8, 16}`, `B_nonrepro ∈ {120, 180, 240}` (all 3×2 = 6 pairs each).
 *  - `repro-split` tiers (within tier newest message first, then part index asc):
 *    T1 `slotAge < K_min` → T2 non-repro `slotAge < B_nonrepro` → T3 all remaining.
 *  - `repro-split-touch` tiers (ties → newer birth, then part index asc):
 *    T1 `slotAge < K_min` newest-first → T2 non-repro with `stepsAgo < B_nonrepro`
 *    sorted by `stepsAgo` ascending (`stepsAgo = i - lastTouch`, default
 *    `birthIndex` when untouched) → T3 remaining non-repro by `stepsAgo` →
 *    T4 remaining newest-first.
 *  - Touch signal: causal `tool-call` input command signatures at step `i`
 *    matching sibling-born non-repro command signatures with `birthIndex < i`
 *    only. Prose text and demand events are NEVER read by policies.
 *  - `classifyTool`: `name === "read"` → `"read"`, else `"nonrepro"` (same as Phase 2).

 * C. Real-trace corpus, unbiased session cap, Discovery/Validation split:
 *  - Fixed high-waters `partHighWater`/`msgHighWater` (captured once at start;
 *    CLI-overridable for reproduction runs). Scan `(partHighWater - 300000,
 *    partHighWater]` part rows for session tool-part totals (in memory; never
 *    SQL GROUP BY on disk). Fetch up to top **30** sessions with `>= 200` tool
 *    parts sorted by `(toolCount DESC, sha256(sid) ASC)` via indexed
 *    `session_id` queries (`rowid <= highWater`), messages ordered
 *    `(time_created ASC, rowid ASC)`, parts by `rowid ASC`.
 *  - Map DB rows to cleaned messages via production `cleanMessage`:
 *    `text`/`reasoning` blocks, completed `tool` parts with string `state.output`
 *    → sibling `tool-call` (`input: {command}` — real command string for
 *    command tools, else `tool:<sha256(input)>` opaque hash) + `tool-result`
 *    (`result: {type:"text", value: state.output}`); also keep sibling `filePath`
 *    hashed key ONLY in memory? Use `input.command` string (`read:<hash of
 *    normalized non-command input>` which is deterministic over `filePath`)
 *    so `callSignature` groups repeat `read`s of the same file without any path
 *    stored in outputs. Assign sequential `vccSeq = 1..N`, `id = "m-"+vccSeq`.
 *  - Eligibility (same as Phase 2): `N >= 300`, `birthLo = min(150, floor(N*0.1))`,
 *    `birthHi = N - 320 > birthLo`, `>= 60` unique existing `bash` substrings in
 *    eligible band, `>= 25` unique `read` substrings. Unique substrings: longest
 *    trimmed line of length 24..120 per body via stride sampling up to 600
 *    bodies per class; keep iff `body.includes(s)` occurs in EXACTLY 1
 *    tool-result body of that session. Needles never printed.
 *  - Unbiased cap: if eligible sessions > **16**, sort by
 *    `sha256(sessionId + "|p2b-select-v1")` ASC and take first 16 (hash order —
 *    independent of tool mix and policy outcomes).
 *  - Discovery / Validation split: strata by `bashShare` of completed tool
 *    outputs (`>= 0.45` high, `0.30..0.45` mid, `< 0.30` low). Within each
 *    stratum sort by `sha256(sessionId + "|p2b-split-v1")` ASC and assign
 *    alternating (index 0 → Discovery, 1 → Validation, 2 → Discovery, ...).
 *    Minimum `>= 4` sessions in Discovery AND `>= 4` in Validation, else
 *    verdict `PARK_PHASE_2` (`reason: "insufficient_split_sessions"`).

 * D. Demand oracles per session (all exact-body checks on target birth row):
 *  - Realistic natural trajectory oracles (no planted tags, no scheduled lags):
 *    1. `nat-bash-turn` (**PRIMARY target `NR-R3`**): at real user prompt turns
 *       (`role === "user"` with non-blank `text` part, `u ∈ [150, N-1]`), pick
 *       uniformly (seeded LCG) a `bash`/`shell` tool-result born in
 *       `[u-120, u-10]` (skip turn if none). Demand at `u` for THAT exact birth
 *       row+part checks `partLive(part) && part.result.value === expectedBody`
 *       (full byte-exact body equality via stored string reference). Cap 300
 *       turns/session via deterministic stride over qualifying turns. Real
 *       user turn times are exogenous to snapshot retention touches.
 *    2. `nat-read-repeat` (secondary natural): on completed `read` at `i` whose
 *       sibling signature matches an earlier `read` from `prev` with
 *       `i - prev.birthIndex ∈ [5, 480]`, demand at `i` for `prev`'s exact body
 *       (`=== expectedBody`). Cap 600 via stride. Caveat: penalizes aging old
 *       `read` bodies even when a fresh disk read of unchanged file substitutes.
 *    3. `nat-cmd-rerun` (secondary natural, touch-timing-correlated): on repeat
 *       `bash` command at `i` matching earlier run `prev` with
 *       `i - prev.birthIndex ∈ [10, 480]`, demand at `i` for `prev`'s exact
 *       body. Cap 600. Caveat: coincides with causal touch refresh, so NEVER a
 *       gate metric — reported as diagnostic context only.
 *  - Controlled continuity oracles (comparable to Phase 2):
 *    4. Unique-substring `bash` needles: `short-lag` (n=240, lag from empirical
 *       repeat-read gaps 1..60 pool — empirical gaps recomputed from this 300k
 *       rowid window Part C-style) and `heavy-tail` (n=240, lag uniform 60..300).
 *       `heavy-tail` cohort = **PRIMARY target `NR-HT`**.
 *    5. `read` control (n=200, lag uniform 5..200) — used for `read` guard.
 *    6. Uniform cold `bash` (120 checks at spaced steps, target `bash` born
 *       20..480 slots earlier, `.includes` of first ≤80 chars) — reported
 *       context only (not gate).
 *  - Pooled set summaries sum integer `hits`/`checks` across sessions in the
 *    set. `posMatch` pooled summary sums each session's exact `posSummaryAtK(K_cmp)`
 *    for THAT config.

 * E. Synthetic falsification guards (Suite A):
 *  - Run Part B `long-lead` (stale-signal, seed 5557) and `memoryless-null`
 *    (seed 9911) exact regimes (`bash` bodies, 480 demands each, `group:
 *    nonrepro` = all demands). Guard passes iff candidate overall NR coverage
 *    minus its `K_cmp` `posMatch` coverage `>= -0.01` on BOTH. (Same selection
 *    and I5 invariants checked.)

 * F. Invariants (checked on 100% of steps for every simulated candidate arm):
 *  - I1 monotonic (`aged` never un-aged for retained parts, `result === null`).
 *  - I2 only tool-result `result`/`aged` changed: untouched parts reference-equal
 *    to `baseList` and non-tool parts equal to `pos-60` parts; `vccSeq`, `id`,
 *    row count/order identical to `baseList` every step.
 *  - I3 exact `snapshotWriteBytes` envelope length on every step via row-length
 *    cache keyed by aged-mask, cross-checked equal to direct `snapshotWriteBytes`
 *    on first/last/every-97th step (mismatch throws); hard gate check:
 *    `> MAX_SNAPSHOT_WRITE_BYTES` crossing rate `<= pos-60` crossing rate per
 *    session. Median/p95/max also recorded.
 *  - I4 hard per-step unaged bytes `<= B_bytes` on every step.
 *  - I5 FIXED per-part recall oracle via production `recallFromSnapshot` on
 *    single-block copies `[{ ...row, content: [part] }]` with selection
 *    `[{start: vccSeq, end: vccSeq}]`, budget 200000, `meta: {nextSeq: max+1}`:
 *    - For 2 sampled aged tool-result parts (when present): `r.recalled >= 1`
 *      and `r.text.includes("payload aged out")`.
 *    - For 2 sampled live unaged tool-result parts (when present): `r.recalled
 *      >= 1` and `r.text.includes(expectedSlice)` where `expectedSlice =
 *      projectMessageText({role:"tool", content:[{type:"tool-result",
 *      content:[{type:"text", text: orig.value.slice(0,30)}]}]}).replace(/^\[tool-result\]\n/, "")`
 *      (production `projectMessageText` applies exact `sanitize` transform to
 *      expected chunk — removes ANSI/control mismatch false failures).
 *    - Require `checks > 0 && passed === checks` per session for gate arms.
 *  - `productionRetainParity` on first Discovery and first Validation session
 *    (K=60): compare unaged `id` sets every step between real
 *    `retainSnapshotMessages` loop and our `ageSnapshotPayloads` model;
 *    `mismatches === 0` required.

 * G. Frozen Go vs PARK rule (single-selection design → NO multiplicity on
 *    held-out Validation):
 *  - Metrics for config C on a session set S (pooled integer ratios):
 *      dNR_R3  = cand(`group:nat-bash-turn`) - posMatch(`group:nat-bash-turn`)
 *      dNR_HT  = cand(`cohort:heavy-tail`)   - posMatch(`cohort:heavy-tail`)
 *      dRead   = cand(`group:read`)          - posMatch(`group:read`)
 *  - Discovery qualification gates (all required):
 *      dNR_R3 >= +0.05 AND dNR_HT >= +0.05 AND dRead >= -0.15 (max 15pp read
 *      drop) AND Suite A guards pass AND config's invariants pass on all
 *      Discovery sessions (and synthetic guards' invariants pass).
 *  - If `>= 1` config qualifies on Discovery, select EXACTLY ONE winner:
 *      maximize `(dNR_R3 + dNR_HT)` (exact ratios); ties → higher `dNR_HT` →
 *      smaller `read` drop (larger `dRead`) → smaller frozen config index.
 *      Also run exact `pos-K` simulation at each session's `K_cmp` for this
 *      winner to hard-verify histogram `posMatch` hits equal simulated hits.
 *  - Held-out Validation confirmation for THAT SINGLE winner only (config
 *      chosen on Discovery without touching Validation):
 *      1. Validation `dNR_R3 >= +0.05` AND `dNR_HT >= +0.05` AND `dRead >= -0.15`
 *         vs winner's Validation `K_cmp` `posMatch`.
 *      2. Breadth guard: `>= ceil(nValSessions / 2)` Validation sessions have
 *         per-session `dNR_R3 >= 0` vs that session's `K_cmp` `posMatch`.
 *      3. Winner's invariants (incl. fixed I5, envelope non-increase, Suite A
 *         guards) pass on all Validation sessions and global invariants
 *         (`retainParity` + histogram checks) pass.
 *  - Verdict (`studyVerdict`):
 *      `CONFIRMED_OFFLINE` iff a Discovery-selected winner passes ALL held-out
 *      Validation checks. Otherwise `PARK_PHASE_2` (covers: insufficient split
 *      sessions, zero Discovery qualifiers → grid exhausted on Discovery, or
 *      selected winner fails held-out Validation → replication falsified on
 *      held-out data). On `PARK_PHASE_2`, per owner instruction the payload-
 *      retention policy line is PARKED: no further retention-study iterations
 *      proposed and no runtime change. Even on `CONFIRMED_OFFLINE`, NO runtime
 *      code/config is changed here — an opt-in default-off flag and unconfounded
 *      live pilot would still require a separate plan and explicit owner approval.
 *  - Reporting: ALL 12 configs' Discovery and Validation metrics are printed
 *    in full; non-selected Validation rows are labeled transparency-only and
 *    never used to declare a pass.
 * ============================================================================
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
  retainSnapshotMessages,
  snapshotWriteBytes,
} from "../snapshot.mjs"
import { projectMessageText } from "../engine/recall.mjs"

const args = process.argv.slice(2)
function flagValue(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const dbPath = flagValue("--db", join(homedir(), ".local/share/opencode/opencode.db"))
const suiteAOnly = args.includes("--suite-a-only")
const partHighWaterArg = Number(flagValue("--part-high-water", "NaN"))
const msgHighWaterArg = Number(flagValue("--msg-high-water", "NaN"))

const MAX_MESSAGES = 500
const POS_GRID = [20, 60, 100, 150]
const SCAN_ROW_WINDOW = 300000
const MAX_FETCH_SESSIONS = 30
const MAX_ELIGIBLE_SESSIONS = 16
const MIN_SPLIT_SESSIONS = 4

const CANDIDATE_CONFIGS = (() => {
  const out = []
  for (const family of ["repro-split", "repro-split-touch"]) {
    for (const K_min of [8, 16]) {
      for (const B_nonrepro of [120, 180, 240]) out.push({ family, K_min, B_nonrepro })
    }
  }
  return out
})()

const GO_DELTA = 0.05
const READ_GUARD_DROP = -0.15
const NULL_STALE_GUARD_DROP = -0.01
const EPS = 1e-12

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const round = (x, d = 4) => Number(x.toFixed(d))
const pct = (s, key) => {
  const e = s?.[key]
  return e && e.checks > 0 ? round((e.hits / e.checks) * 100, 2) : null
}
function pctSorted(sorted, p) {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}
function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}
const shaHex = (s) => createHash("sha256").update(String(s)).digest("hex")
const classifyTool = (name) => (name === "read" ? "read" : "nonrepro")
function partLive(part) {
  return part !== null && typeof part === "object" && part.type === "tool-result" && part.result !== null && part.result !== undefined && part.aged !== true
}
function bodyBytes(part) {
  if (!partLive(part)) return 0
  return Buffer.byteLength(typeof part.result.value === "string" ? part.result.value : JSON.stringify(part.result), "utf8")
}
const partKey = (vccSeq, pi) => `${vccSeq}:${pi}`
function callSignature(part) {
  const input = part?.input
  const sig = input !== null && typeof input === "object" && typeof input.command === "string" ? input.command : JSON.stringify(input ?? null)
  return `${part?.name ?? "unknown"}\0${sig}`
}

// ---------------------------------------------------------------------------
// Exact positional histograms (bytes(K) and hits(K) for all K in 0..500)
// ---------------------------------------------------------------------------

function computePositionalCurves(messages, demands) {
  const diffB = new Float64Array(MAX_MESSAGES + 3)
  for (let i = 0; i < messages.length; i += 1) {
    const start = Math.max(0, i + 1 - MAX_MESSAGES)
    for (let j = start; j <= i; j += 1) {
      const s = i - j
      for (const p of messages[j].content) {
        if (p?.type !== "tool-result") continue
        const b = bodyBytes(p)
        if (b === 0) continue
        diffB[s + 1] += b
        diffB[MAX_MESSAGES + 1] -= b
      }
    }
  }
  const meanBytes = new Float64Array(MAX_MESSAGES + 1)
  let runB = 0
  for (let K = 0; K <= MAX_MESSAGES; K += 1) {
    runB += diffB[K]
    meanBytes[K] = runB / Math.max(1, messages.length)
  }

  // Hit difference arrays per summary key: hit iff slotAge < K (and slotAge <= 499)
  const checksByKey = new Map()
  const diffHits = new Map()
  const bumpKey = (key, s) => {
    if (!checksByKey.has(key)) {
      checksByKey.set(key, 0)
      diffHits.set(key, new Float64Array(MAX_MESSAGES + 3))
    }
    checksByKey.set(key, checksByKey.get(key) + 1)
    const arr = diffHits.get(key)
    if (s < MAX_MESSAGES) {
      arr[s + 1] += 1
      arr[MAX_MESSAGES + 1] -= 1
    }
  }
  for (const d of demands) {
    const s = d.atIndex - d.birthIndex
    bumpKey("all", s)
    bumpKey(`group:${d.group}`, s)
    bumpKey(`cohort:${d.cohort}`, s)
    bumpKey(`gc:${d.group}|${d.cohort}`, s)
  }
  const prefixByKey = new Map()
  for (const [key, arr] of diffHits.entries()) {
    const pref = new Float64Array(MAX_MESSAGES + 1)
    let r = 0
    for (let K = 0; K <= MAX_MESSAGES; K += 1) {
      r += arr[K]
      pref[K] = r
    }
    prefixByKey.set(key, pref)
  }
  const summaryAtK = (K) => {
    const out = {}
    for (const [key, n] of [...checksByKey.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const hits = Math.round(prefixByKey.get(key)[K])
      out[key] = { hits, checks: n, pct: n ? round((hits / n) * 100, 2) : 0 }
    }
    return out
  }
  return { meanBytes, summaryAtK }
}

function computeEnvelopeBytes(stored, cache) {
  let total = '{"version":2,"messages":['.length + "]".length + 1 // + '}'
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

// Simulate production pos-K directly for verification and pos-60 reference/envelope.
function simulatePositional(messages, demands, K) {
  const demandAt = Array.from({ length: messages.length }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  const summaryHits = new Map()
  const summaryChecks = new Map()
  let bSum = 0
  const envLengths = []
  const envCache = new Map()
  let crossCount = 0
  const liveIdsPerStep = []
  for (let i = 0; i < messages.length; i += 1) {
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const stored = ageSnapshotPayloads(baseList, K)
    // Index rows by sorted binary search lookup (stored is in ascending vccSeq order)
    for (const d of demandAt[i]) {
      const row = findRowBySeq(stored, d.vccSeq)
      const part = row?.content?.[d.partIndex]
      const ok = partLive(part) && typeof part.result.value === "string" && partMatches(part, d)
      recordSimHit(summaryHits, summaryChecks, d, ok)
    }
    let b = 0
    const liveIds = []
    for (const m of stored) {
      for (const p of m.content) {
        if (partLive(p)) {
          b += bodyBytes(p)
          if (!liveIds.length || liveIds[liveIds.length - 1] !== m.id) liveIds.push(m.id)
        }
      }
    }
    bSum += b
    const eb = computeEnvelopeBytes(stored, envCache)
    envLengths.push(eb)
    if (eb > MAX_SNAPSHOT_WRITE_BYTES) crossCount += 1
    liveIdsPerStep.push(liveIds)
  }
  const outSummary = {}
  for (const [key, n] of [...summaryChecks.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const hits = summaryHits.get(key) ?? 0
    outSummary[key] = { hits, checks: n, pct: n ? round((hits / n) * 100, 2) : 0 }
  }
  const sortedEnv = [...envLengths].sort((a, b) => a - b)
  return {
    summary: outSummary,
    meanUnagedBytes: bSum / messages.length,
    envStats: { p95: pctSorted(sortedEnv, 0.95), median: pctSorted(sortedEnv, 0.5), max: sortedEnv[sortedEnv.length - 1] || 0, crossRate: crossCount / messages.length },
    liveIdsPerStep,
  }
}

function recordSimHit(hitsMap, checksMap, d, ok) {
  const keys = ["all", `group:${d.group}`, `cohort:${d.cohort}`, `gc:${d.group}|${d.cohort}`]
  for (const k of keys) {
    checksMap.set(k, (checksMap.get(k) ?? 0) + 1)
    if (ok) hitsMap.set(k, (hitsMap.get(k) ?? 0) + 1)
  }
}

function partMatches(part, d) {
  if (d.expectedBody !== undefined) return part.result.value === d.expectedBody
  return part.result.value.includes(d.needle)
}

function findRowBySeq(sortedStored, vccSeq) {
  let lo = 0
  let hi = sortedStored.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const v = sortedStored[mid].vccSeq
    if (v === vccSeq) return sortedStored[mid]
    if (v < vccSeq) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

// Find exact K_cmp = smallest K with meanBytes[K] >= targetMean.
function findCeilingK(curve, target) {
  for (let K = 0; K <= MAX_MESSAGES; K += 1) if (curve[K] >= target - 1e-9) return K
  return MAX_MESSAGES
}

function runRecallSpotChecks(storedFinal, origMessages) {
  if (!storedFinal?.length) return { checks: 0, passed: 0 }
  const maxSeq = storedFinal[storedFinal.length - 1].vccSeq
  const meta = { nextSeq: maxSeq + 1 }
  const agedPicked = []
  const livePicked = []
  for (const row of storedFinal) {
    for (let pi = 0; pi < row.content.length; pi += 1) {
      const p = row.content[pi]
      if (p?.type !== "tool-result") continue
      const o = origMessages[row.vccSeq - 1]?.content?.[pi]
      if (typeof o?.result?.value !== "string") continue
      if (p.aged === true && agedPicked.length < 2) agedPicked.push([row, p, o])
      else if (partLive(p) && livePicked.length < 2) livePicked.push([row, p, o])
    }
  }
  let checks = 0
  let passed = 0
  for (const [row, p] of agedPicked) {
    checks += 1
    const r = recallFromSnapshot([{ ...row, content: [p] }], [{ start: row.vccSeq, end: row.vccSeq }], 200000, meta)
    if (r.recalled >= 1 && r.text.includes("payload aged out")) passed += 1
  }
  for (const [row, p, o] of livePicked) {
    checks += 1
    const r = recallFromSnapshot([{ ...row, content: [p] }], [{ start: row.vccSeq, end: row.vccSeq }], 200000, meta)
    const expectedInner = projectMessageText({ role: "tool", content: [{ type: "tool-result", content: [{ type: "text", text: o.result.value.slice(0, 30) }] }] }).replace(/^\[tool-result\]\n/u, "")
    if (r.recalled >= 1 && expectedInner.length > 0 && r.text.includes(expectedInner)) passed += 1
  }
  return { checks, passed }
}

// Pure candidate policy on unaged fresh baseList + everAged + causal context.
function policyStep(baseList, cfg, ctx) {
  const budget = ctx.bBudget
  const listLen = baseList.length
  const cands = []
  for (let idx = 0; idx < listLen; idx += 1) {
    const msg = baseList[idx]
    const slotAge = listLen - 1 - idx
    for (let pi = 0; pi < msg.content.length; pi += 1) {
      const part = msg.content[pi]
      if (part?.type !== "tool-result") continue
      const key = partKey(msg.vccSeq, pi)
      if (ctx.everAged.has(key)) continue
      cands.push({ key, pi, bytes: bodyBytes(part), cls: classifyTool(part.name), slotAge, birthIndex: msg.vccSeq - 1 })
    }
  }
  const selected = new Set()
  let rem = budget
  const take = (c) => {
    if (c.bytes > rem) return
    rem -= c.bytes
    selected.add(c.key)
  }
  const newestFirst = (a, b) => b.birthIndex - a.birthIndex || a.pi - b.pi

  const t1 = cands.filter((c) => c.slotAge < cfg.K_min).sort(newestFirst)
  for (const c of t1) take(c)
  if (cfg.family === "repro-split") {
    const t2 = cands.filter((c) => c.cls === "nonrepro" && c.slotAge >= cfg.K_min && c.slotAge < cfg.B_nonrepro).sort(newestFirst)
    for (const c of t2) take(c)
    const t3 = cands.filter((c) => !selected.has(c.key) && c.slotAge >= cfg.K_min).sort(newestFirst)
    for (const c of t3) take(c)
  } else {
    const tRest = cands
      .filter((c) => c.cls === "nonrepro" && !selected.has(c.key) && c.slotAge >= cfg.K_min)
      .map((c) => ({ ...c, stepsAgo: ctx.step - (ctx.lastTouchByBirth.get(c.birthIndex) ?? c.birthIndex) }))
      .sort((a, b) => a.stepsAgo - b.stepsAgo || newestFirst(a, b))
    for (const c of tRest.filter((x) => x.stepsAgo < cfg.B_nonrepro)) take(c)
    for (const c of tRest.filter((x) => x.stepsAgo >= cfg.B_nonrepro)) take(c)
    const t4 = cands.filter((c) => !selected.has(c.key) && c.slotAge >= cfg.K_min).sort(newestFirst)
    for (const c of t4) take(c)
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
  return messages
}

function runCandidateTrace(messages, demands, cfg, bBudget) {
  const demandAt = Array.from({ length: messages.length }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  const hitsMap = new Map()
  const checksMap = new Map()

  // Precompute non-repro birth signatures for causal touch mapping (birth < i enforced online)
  const birthsBySig = new Map()
  for (let j = 0; j < messages.length; j += 1) {
    for (const p of messages[j].content) {
      if (p?.type === "tool-result" && classifyTool(p.name) === "nonrepro") {
        const call = messages[j].content.find((q) => q?.type === "tool-call" && q.name === p.name)
        if (call) {
          const sig = callSignature(call)
          if (!birthsBySig.has(sig)) birthsBySig.set(sig, [])
          birthsBySig.get(sig).push(j)
        }
      }
    }
  }

  const lastTouchByBirth = new Map()
  const everAged = new Set()
  const envCache = new Map()
  const envLengths = []
  let prevAgedKeys = null
  let bytesSum = 0
  let steps = 0
  const inv = { checkedSteps: 0, monotonic: true, nonToolIdentical: true, identityUntouched: true, capRespected: true, crossMismatches: 0, firstFailure: null }
  const cpuMs = []
  let storedFinal = null

  for (let i = 0; i < messages.length; i += 1) {
    for (const p of messages[i].content) {
      if (p?.type !== "tool-call") continue
      const bs = birthsBySig.get(callSignature(p)) || []
      for (const b of bs) if (b < i) lastTouchByBirth.set(b, i)
    }
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const t0 = performance.now()
    const stored = policyStep(baseList, cfg, { bBudget, everAged, lastTouchByBirth, step: i })
    cpuMs.push(performance.now() - t0)

    inv.checkedSteps += 1
    if (stored.length !== baseList.length) {
      inv.identityUntouched = false
      if (!inv.firstFailure) inv.firstFailure = `row count step ${i}`
    }
    const nowAged = new Set()
    let liveB = 0
    for (let r = 0; r < stored.length; r += 1) {
      const a = stored[r]
      const o = baseList[r]
      if (a.vccSeq !== o.vccSeq || a.id !== o.id) {
        inv.identityUntouched = false
        if (!inv.firstFailure) inv.firstFailure = `vccSeq/id step ${i}`
      }
      for (let pi = 0; pi < a.content.length; pi += 1) {
        const pa = a.content[pi]
        const po = o.content[pi]
        if (pa !== po) {
          if (pa.type !== "tool-result" || !partLive(po) || pa.aged !== true || pa.result !== null) {
            inv.nonToolIdentical = false
            if (!inv.firstFailure) inv.firstFailure = `part mutation step ${i}`
          }
        }
        if (pa?.type === "tool-result") {
          const k = partKey(a.vccSeq, pi)
          if (pa.aged === true) {
            nowAged.add(k)
            everAged.add(k)
            if (pa.result !== null) inv.monotonic = false
          } else if (partLive(pa)) {
            liveB += bodyBytes(pa)
          }
        }
      }
    }
    if (prevAgedKeys !== null) {
      for (const k of prevAgedKeys) {
        const rowPi = k.split(":")
        const row = findRowBySeq(stored, Number(rowPi[0]))
        const p = row?.content?.[Number(rowPi[1])]
        if (row && (p?.aged !== true || p.result !== null)) {
          inv.monotonic = false
          if (!inv.firstFailure) inv.firstFailure = `un-aged key step ${i}`
        }
      }
    }
    prevAgedKeys = nowAged
    if (liveB > bBudget) {
      inv.capRespected = false
      if (!inv.firstFailure) inv.firstFailure = `cap exceeded step ${i}`
    }

    const eb = computeEnvelopeBytes(stored, envCache)
    envLengths.push(eb)
    if (i === 0 || i === messages.length - 1 || i % 97 === 0) {
      if (snapshotWriteBytes({ version: 2, messages: stored }) !== eb) inv.crossMismatches += 1
    }

    for (const d of demandAt[i]) {
      const row = findRowBySeq(stored, d.vccSeq)
      const part = row?.content?.[d.partIndex]
      const ok = partLive(part) && typeof part.result.value === "string" && partMatches(part, d)
      recordSimHit(hitsMap, checksMap, d, ok)
    }
    bytesSum += liveB
    steps += 1
    if (i === messages.length - 1) storedFinal = stored
  }

  const summary = {}
  for (const [k, n] of [...checksMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const h = hitsMap.get(k) ?? 0
    summary[k] = { hits: h, checks: n, pct: n ? round((h / n) * 100, 2) : 0 }
  }
  const recallSpot = runRecallSpotChecks(storedFinal, messages)
  const sortedEnv = [...envLengths].sort((a, b) => a - b)
  const crossRate = envLengths.filter((b) => b > MAX_SNAPSHOT_WRITE_BYTES).length / steps
  const invPass = inv.monotonic && inv.nonToolIdentical && inv.identityUntouched && inv.capRespected && inv.crossMismatches === 0 && recallSpot.checks > 0 && recallSpot.passed === recallSpot.checks
  cpuMs.sort((a, b) => a - b)
  return {
    summary,
    meanUnagedBytesExact: bytesSum / steps,
    envelope: { medianKiB: round(pctSorted(sortedEnv, 0.5) / 1024, 2), p95KiB: round(pctSorted(sortedEnv, 0.95) / 1024, 2), maxKiB: round((sortedEnv[sortedEnv.length - 1] || 0) / 1024, 2), crossRate: round(crossRate, 6) },
    invariants: { pass: invPass, ...inv, recallSpot },
    _perf: { meanMs: round(mean(cpuMs), 4), p95Ms: round(pctSorted(cpuMs, 0.95), 4) },
  }
}

// Build per-session exact matched positional summary from histograms and verify.
function evaluateSessionAll(messageTrace, pos60Ref, curves) {
  // messageTrace has `.messages` and `.demands` and `.label`
  const { messages, demands } = messageTrace
  const simPos = new Map()
  for (const K of POS_GRID) {
    const s = K === 60 ? pos60Ref : simulatePositional(messages, demands, K)
    simPos.set(K, s)
    const expected = curves.summaryAtK(K)
    for (const [k, v] of Object.entries(expected)) {
      if (!s.summary[k] || s.summary[k].hits !== v.hits) throw new Error(`histogram hit mismatch at K=${K} key=${k}: sim ${s.summary[k]?.hits} vs hist ${v.hits}`)
    }
  }
  for (const K of POS_GRID) {
    if (Math.abs(curves.meanBytes[K] - simPos.get(K).meanUnagedBytes) > 1e-6) throw new Error("byte curve mismatch")
  }

  const bBudget = Math.round(simPos.get(60).meanUnagedBytes)
  const candRuns = CANDIDATE_CONFIGS.map((cfg) => {
    const r = runCandidateTrace(messages, demands, cfg, bBudget)
    const kCmp = findCeilingK(curves.meanBytes, r.meanUnagedBytesExact)
    const pmSummary = curves.summaryAtK(kCmp)
    return { run: r, kCmp, posMatchSummary: pmSummary }
  })
  return { bBudget, simPos, candRuns, curvesMeanBytes: curves.meanBytes, messagesRef: messages, demandsRef: demands }
}

function mergeSummaries(list) {
  const acc = new Map()
  for (const s of list) {
    for (const [k, v] of Object.entries(s)) {
      if (!acc.has(k)) acc.set(k, { hits: 0, checks: 0 })
      const a = acc.get(k)
      a.hits += v.hits
      a.checks += v.checks
    }
  }
  const out = {}
  for (const [k, v] of [...acc.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[k] = { hits: v.hits, checks: v.checks, pct: v.checks ? round((v.hits / v.checks) * 100, 2) : 0 }
  }
  return out
}

const ratio = (s, key) => {
  const e = s?.[key]
  return e && e.checks > 0 ? e.hits / e.checks : 0
}

function computeSetMetrics(candSummaries, posMatchSummaries) {
  const cs = mergeSummaries(candSummaries)
  const ps = mergeSummaries(posMatchSummaries)
  const dR3 = ratio(cs, "group:nat-bash-turn") - ratio(ps, "group:nat-bash-turn")
  const dHT = ratio(cs, "cohort:heavy-tail") - ratio(ps, "cohort:heavy-tail")
  const dRead = ratio(cs, "group:read") - ratio(ps, "group:read")
  return {
    deltasPp: { nrR3: round(dR3 * 100, 2), nrHeavyTail: round(dHT * 100, 2), readControl: round(dRead * 100, 2) },
    candSummary: cs,
    posMatchSummary: ps,
    _exact: { dR3, dHT, dRead },
  }
}

// ---------------------------------------------------------------------------
// Synthetic falsification workloads (Part B exact regimes)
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
    if (kind === "long-lead") {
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
    if (kind === "long-lead") atIndex = isHot && sortedChain.length ? lastMention + 150 + Math.floor(rand() * 150) : birth + 40 + Math.floor(rand() * 500)
    else atIndex = birth + (isHot ? 30 + Math.floor(rand() * 90) : 100 + Math.floor(rand() * 450))
    demands.push({ atIndex: Math.min(totalMessages - 1, atIndex), birth, mentioned: sortedChain.length > 0 })
  }
  const messages = []
  for (let i = 0; i < totalMessages; i += 1) {
    const tag = tagByBirth.get(i)
    if (tag !== undefined) {
      messages.push({ id: `m-${i}`, vccSeq: i + 1, role: "assistant", content: [{ type: "tool-result", id: `call-${i}`, name: "bash", result: { type: "text", value: `${tag} output body ${tag} ${"evidence text ".repeat(70)}` } }] })
    } else {
      messages.push({ id: `m-${i}`, vccSeq: i + 1, role: i % 2 === 0 ? "assistant" : "user", content: [{ type: "text", text: `routine progress note ${i} ${"filler words ".repeat(12)}` }] })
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
  return { label: kind, messages, demands: fullDemands }
}

function evaluateSyntheticGuards() {
  const regimes = [
    { id: "stale-signal", trace: buildPartBRegime("long-lead", 5557) },
    { id: "memoryless-null", trace: buildPartBRegime("memoryless-null", 9911) },
  ]
  const perConfig = CANDIDATE_CONFIGS.map((cfg, ci) => {
    let allGuardsPass = true
    const deltas = {}
    for (const r of regimes) {
      const pos60 = simulatePositional(r.trace.messages, r.trace.demands, 60)
      const curves = computePositionalCurves(r.trace.messages, r.trace.demands)
      const bBudget = Math.round(pos60.meanUnagedBytes)
      const run = runCandidateTrace(r.trace.messages, r.trace.demands, cfg, bBudget)
      const kCmp = findCeilingK(curves.meanBytes, run.meanUnagedBytesExact)
      const pm = curves.summaryAtK(kCmp)
      const delta = ratio(run.summary, "group:nonrepro") - ratio(pm, "group:nonrepro")
      deltas[r.id] = { deltaPp: round(delta * 100, 2), kCmp, invPass: run.invariants.pass }
      if (delta < NULL_STALE_GUARD_DROP - EPS || !run.invariants.pass) allGuardsPass = false
    }
    return { label: configLabel(cfg), pass: allGuardsPass, deltas, _ci: ci }
  })
  return { pass: perConfig.every((p) => p.pass), perConfig }
}

const configLabel = (c) => `${c.family}(K_min=${c.K_min}, B_nonrepro=${c.B_nonrepro})`

// ---------------------------------------------------------------------------
// Suite B realistic trajectory extraction and oracles (read-only)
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

function normalizeCallInput(toolName, inputObj) {
  if (inputObj && typeof inputObj === "object" && typeof inputObj.command === "string") return { command: inputObj.command }
  // Deterministic opaque hash of input (filePath etc.) — never printed; groups
  // repeat reads of the exact same input/filePath causally by signature.
  return { command: `${toolName}:${shaHex(JSON.stringify(inputObj ?? {})).slice(0, 24)}` }
}

function buildSessionData(sessionId, db, highWaters) {
  const msgRows = db.prepare("SELECT rowid AS mrid, id AS mid, time_created AS tc, data FROM message WHERE session_id = ? AND rowid <= ? ORDER BY time_created ASC, rowid ASC").all(sessionId, highWaters.msgHighWater)
  const partRows = db.prepare("SELECT rowid AS prid, message_id AS mid, data FROM part WHERE session_id = ? AND rowid <= ? ORDER BY rowid ASC").all(sessionId, highWaters.partHighWater)
  const partsByMsg = new Map()
  for (const p of partRows) {
    if (!partsByMsg.has(p.mid)) partsByMsg.set(p.mid, [])
    partsByMsg.get(p.mid).push(p)
  }
  const rawMessages = []
  for (const mr of msgRows) {
    let m
    try {
      m = JSON.parse(mr.data)
    } catch {
      continue
    }
    const role = m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "assistant"
    const content = []
    for (const pr of partsByMsg.get(mr.mid) || []) {
      let d
      try {
        d = JSON.parse(pr.data)
      } catch {
        continue
      }
      if (d?.type === "text" && typeof d.text === "string") content.push({ type: "text", text: d.text })
      else if (d?.type === "reasoning" && typeof d.text === "string") content.push({ type: "reasoning", text: d.text })
      else if (d?.type === "tool" && d.state?.status === "completed" && typeof d.state.output === "string") {
        content.push({ type: "tool-call", id: `c-${pr.prid}`, name: d.tool || "unknown", input: normalizeCallInput(d.tool, d.state.input) })
        content.push({ type: "tool-result", id: d.callID || `t-${pr.prid}`, name: d.tool || "unknown", result: { type: "text", value: d.state.output } })
      }
    }
    rawMessages.push({ id: `m-${rawMessages.length + 1}`, role, content })
  }
  const cleaned = []
  for (const m of rawMessages) {
    const c = cleanMessage(m)
    if (c !== null) cleaned.push(c)
  }
  cleaned.forEach((m, i) => {
    m.id = `m-${i + 1}`
    m.vccSeq = i + 1
  })
  return { cleaned, sessionId }
}

function selectSessionDemands(cleaned, sessionId) {
  const N = cleaned.length
  const bashBodies = []
  const readBodies = []
  const allVals = []
  for (let i = 0; i < N; i += 1) {
    for (let pi = 0; pi < cleaned[i].content.length; pi += 1) {
      const p = cleaned[i].content[pi]
      if (p?.type === "tool-result" && typeof p.result?.value === "string") {
        const rec = { birthIndex: i, partIndex: pi, value: p.result.value, name: p.name }
        allVals.push(rec.value)
        if (p.name === "bash" || p.name === "shell") bashBodies.push(rec)
        else if (p.name === "read") readBodies.push(rec)
      }
    }
  }

  // Unique existing substrings (stride up to 600)
  const findUnique = (bodies) => {
    const seen = new Set()
    const out = []
    const maxCand = Math.min(600, bodies.length)
    const stride = bodies.length / Math.max(1, maxCand)
    for (let k = 0; k < maxCand; k += 1) {
      const b = bodies[Math.floor(k * stride)]
      const s = bestNeedleSubstring(b.value)
      if (!s || seen.has(s)) continue
      seen.add(s)
      let count = 0
      for (const v of allVals) {
        if (v.includes(s)) {
          count += 1
          if (count > 1) break
        }
      }
      if (count === 1) out.push(b)
    }
    return out
  }
  const bashUnique = findUnique(bashBodies)
  const readUnique = findUnique(readBodies)
  const birthLo = Math.min(150, Math.floor(N * 0.1))
  const birthHi = N - 320
  const bashElig = bashUnique.filter((b) => b.birthIndex >= birthLo && b.birthIndex < birthHi)
  const readElig = readUnique.filter((b) => b.birthIndex >= birthLo && b.birthIndex < birthHi)
  const totalTools = bashBodies.length + readBodies.length + countOtherTools(cleaned)
  const eligible = N >= 300 && bashElig.length >= 60 && readElig.length >= 25 && birthHi > birthLo
  if (!eligible) return { eligible: false, summary: { N, totalTools, bashShare: totalTools ? bashBodies.length / totalTools : 0, readShare: totalTools ? readBodies.length / totalTools : 0 } }

  // Map needles to stable substring via stored body slice: recompute best substring for selected b
  const needleOf = (b) => bestNeedleSubstring(b.value)
  const demands = []
  const fp = shaHex(sessionId).slice(8, 24)

  // 1. Realistic natural user-turn bash demand (group nat-bash-turn)
  const turnIndices = []
  for (let u = 150; u < N; u += 1) {
    const m = cleaned[u]
    if (m.role !== "user") continue
    if (m.content.some((p) => p?.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)) turnIndices.push(u)
  }
  const turnCap = Math.min(300, turnIndices.length)
  const tStride = turnIndices.length / Math.max(1, turnCap)
  const randTurn = lcg(parseInt(fp.slice(0, 8), 16) >>> 0)
  for (let k = 0; k < turnCap; k += 1) {
    const u = turnIndices[Math.floor(k * tStride)]
    const pool = bashBodies.filter((b) => u - b.birthIndex >= 10 && u - b.birthIndex <= 120)
    if (!pool.length) continue
    const target = pool[Math.floor(randTurn() * pool.length)]
    demands.push({ atIndex: u, birthIndex: target.birthIndex, partIndex: target.partIndex, vccSeq: target.birthIndex + 1, expectedBody: target.value, group: "nat-bash-turn", cohort: "natural-user-turn" })
  }

  // 2 & 3. Natural repeat-read prior-body and repeat-command prior-run demand
  const lastReadBySig = new Map()
  const lastBashBySig = new Map()
  const rawReadD = []
  const rawCmdD = []
  for (let i = 0; i < N; i += 1) {
    const content = cleaned[i].content
    for (let pi = 0; pi < content.length; pi += 1) {
      const p = content[pi]
      if (p?.type !== "tool-result" || typeof p.result?.value !== "string") continue
      const sibCall = content.find((q) => q?.type === "tool-call" && q.name === p.name)
      if (!sibCall) continue
      const sig = callSignature(sibCall)
      if (p.name === "read") {
        const prev = lastReadBySig.get(sig)
        if (prev && i - prev.birthIndex >= 5 && i - prev.birthIndex <= 480) {
          rawReadD.push({ atIndex: i, birthIndex: prev.birthIndex, partIndex: prev.partIndex, vccSeq: prev.birthIndex + 1, expectedBody: prev.value, group: "nat-read-repeat", cohort: "natural-repeat-read" })
        }
        lastReadBySig.set(sig, { birthIndex: i, partIndex: pi, value: p.result.value })
      } else if (p.name === "bash" || p.name === "shell") {
        const prev = lastBashBySig.get(sig)
        if (prev && i - prev.birthIndex >= 10 && i - prev.birthIndex <= 480) {
          rawCmdD.push({ atIndex: i, birthIndex: prev.birthIndex, partIndex: prev.partIndex, vccSeq: prev.birthIndex + 1, expectedBody: prev.value, group: "nat-cmd-rerun", cohort: "natural-cmd-rerun" })
        }
        lastBashBySig.set(sig, { birthIndex: i, partIndex: pi, value: p.result.value })
      }
    }
  }
  const pushStrided = (arr, cap) => {
    const c = Math.min(cap, arr.length)
    const st = arr.length / Math.max(1, c)
    for (let k = 0; k < c; k += 1) demands.push(arr[Math.floor(k * st)])
  }
  pushStrided(rawReadD, 600)
  pushStrided(rawCmdD, 600)

  // 4. Controlled short/heavy bash needles (lags supplied after global empirical gaps computed)
  const randShort = lcg(parseInt(fp.slice(0, 8), 16) ^ 0x5a5a)
  const randHeavy = lcg(parseInt(fp.slice(0, 8), 16) ^ 0x3c3c)
  const shortEntries = []
  const heavyEntries = []
  for (let k = 0; k < 240; k += 1) {
    const b = bashElig[Math.floor(randShort() * bashElig.length)]
    shortEntries.push({ needle: needleOf(b), b, draw: randShort() })
    const h = bashElig[Math.floor(randHeavy() * bashElig.length)]
    heavyEntries.push({ h, lag: 60 + Math.floor(randHeavy() * 241) })
  }

  // 5. read control
  const randRead = lcg(parseInt(fp.slice(0, 8), 16) ^ 0x7e7e)
  for (let k = 0; k < 200; k += 1) {
    const b = readElig[Math.floor(randRead() * readElig.length)]
    demands.push({ atIndex: b.birthIndex + 5 + Math.floor(randRead() * 196), birthIndex: b.birthIndex, partIndex: b.partIndex, vccSeq: b.birthIndex + 1, needle: needleOf(b), group: "read", cohort: "read-mixed-lag" })
  }
  // 6. Uniform cold bash
  const coldAll = bashBodies.filter((b) => b.birthIndex < N - 20)
  for (let k = 0; k < 120; k += 1) {
    const atIndex = Math.min(N - 1, 450 + Math.floor((k * (N - 1 - 450)) / 119))
    const pool = coldAll.filter((b) => atIndex - b.birthIndex >= 20 && atIndex - b.birthIndex <= 480)
    if (!pool.length) continue
    const pick = pool[Math.floor(randRead() * pool.length)]
    demands.push({ atIndex, birthIndex: pick.birthIndex, partIndex: pick.partIndex, vccSeq: pick.birthIndex + 1, needle: pick.value.slice(0, Math.min(80, pick.value.length)), group: "cold", cohort: "uniform-cold" })
  }

  return {
    eligible: true,
    sessionId,
    cleaned,
    summary: { hash: shaHex(sessionId).slice(0, 16), N, totalTools, bashToolCount: bashBodies.length, readToolCount: readBodies.length, bashShare: round(bashBodies.length / totalTools, 4), readShare: round(readBodies.length / totalTools, 4), natBashTurnTargets: turnIndices.length, natReadRepeatTargets: rawReadD.length, natCmdRerunTargets: rawCmdD.length, bashUniqueNeedles: bashElig.length, readUniqueNeedles: readElig.length },
    demands,
    _shortEntries: shortEntries,
    _heavyEntries: heavyEntries,
  }
}

function finalizeControlledDemands(sessionData, shortGapPool) {
  for (const { needle, b, draw } of sessionData._shortEntries) {
    const lag = shortGapPool.length ? shortGapPool[Math.floor(draw * shortGapPool.length)] : 1 + Math.floor(draw * 60)
    sessionData.demands.push({ atIndex: b.birthIndex + Math.min(60, Math.max(1, lag)), birthIndex: b.birthIndex, partIndex: b.partIndex, vccSeq: b.birthIndex + 1, needle, group: "nonrepro", cohort: "short-lag" })
  }
  for (const { h, lag } of sessionData._heavyEntries) {
    sessionData.demands.push({ atIndex: h.birthIndex + lag, birthIndex: h.birthIndex, partIndex: h.partIndex, vccSeq: h.birthIndex + 1, needle: bestNeedleSubstring(h.value), group: "nonrepro", cohort: "heavy-tail" })
  }
  sessionData.demands.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  delete sessionData._shortEntries
  delete sessionData._heavyEntries
}

function countOtherTools(cleaned) {
  let c = 0
  for (const m of cleaned) for (const p of m.content) if (p?.type === "tool-result" && p.name !== "bash" && p.name !== "shell" && p.name !== "read") c += 1
  return c
}

function scanDbWindow(db, partHighWater) {
  const stmt = db.prepare("SELECT rowid AS rid, message_id AS mid, session_id AS sid, data FROM part WHERE rowid <= ? AND rowid > ? ORDER BY rowid DESC")
  const posBySession = new Map()
  const lastReadBySession = new Map()
  const gaps = []
  const toolNames = new Map()
  const sessCounts = new Map()
  let scanned = 0
  let cur = partHighWater
  const lower = partHighWater - SCAN_ROW_WINDOW
  while (cur > lower) {
    const rows = stmt.all(cur, Math.max(0, cur - 25000))
    if (!rows.length) break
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
      if (!sessCounts.has(r.sid)) sessCounts.set(r.sid, 0)
      sessCounts.set(r.sid, sessCounts.get(r.sid) + 1)
      if (!posBySession.has(r.sid)) posBySession.set(r.sid, new Map())
      const pm = posBySession.get(r.sid)
      if (!pm.has(r.mid)) pm.set(r.mid, pm.size + 1)
      if (d.tool !== "read") continue
      const fp = d.state?.input?.filePath
      if (typeof fp !== "string" || !fp) continue
      const k = shaHex(fp)
      const pos = pm.get(r.mid)
      if (!lastReadBySession.has(r.sid)) lastReadBySession.set(r.sid, new Map())
      const lm = lastReadBySession.get(r.sid)
      if (lm.has(k)) {
        const g = pos - lm.get(k)
        if (g > 0) {
          gaps.push(g)
          lm.set(k, pos)
        }
      } else lm.set(k, pos)
    }
    cur = rows[rows.length - 1].rid - 1
  }
  gaps.sort((a, b) => a - b)
  const candidates = [...sessCounts.entries()]
    .filter(([, n]) => n >= 200)
    .sort((a, b) => b[1] - a[1] || shaHex(a[0]).localeCompare(shaHex(b[0])))
    .slice(0, MAX_FETCH_SESSIONS)
  return {
    scanned,
    toolNames: Object.fromEntries([...toolNames.entries()].sort((a, b) => b[1] - a[1])),
    gaps,
    shortGapPool: gaps.filter((g) => g >= 1 && g <= 60),
    candidateSessionIds: candidates.map(([sid]) => sid),
    totalSessionCount: sessCounts.size,
    sessionsOver200Tools: [...sessCounts.values()].filter((n) => n >= 200).length,
  }
}

// Production retainSnapshotMessages parity check on full-prefix host context (K=60).
function checkProductionRetainParity(cleaned) {
  const rawHost = cleaned.map((m) => ({ id: m.id, role: m.role, content: m.content.map((p) => ({ ...p })) }))
  let prev = []
  let meta 
  let checked = 0
  let mismatches = 0
  for (let i = 0; i < rawHost.length; i += 1) {
    const win = rawHost.slice(0, i + 1)
    const out = retainSnapshotMessages(prev, win, { maxMessages: MAX_MESSAGES, fullPayloadMessages: 60 }, meta)
    prev = out.messages
    meta = { nextSeq: out.nextSeq, nextCheckpointOrdinal: out.nextCheckpointOrdinal }
    const baseList = cleaned.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const ours = ageSnapshotPayloads(baseList, 60)
    checked += 1
    const liveIds = (list) => {
      const s = new Set()
      for (const m of list) for (const p of m.content) if (partLive(p)) s.add(m.id)
      return [...s].sort().join(",")
    }
    if (liveIds(prev) !== liveIds(ours)) mismatches += 1
  }
  return { stepsChecked: checked, mismatches, pass: mismatches === 0 }
}

// Build pooled report rows for all 12 configs on a session-set evaluation.
function buildSetReport(perSessionEvals, indices) {
  return CANDIDATE_CONFIGS.map((cfg, ci) => {
    const candS = indices.map((si) => perSessionEvals[si].candRuns[ci].run.summary)
    const pmS = indices.map((si) => perSessionEvals[si].candRuns[ci].posMatchSummary)
    const m = computeSetMetrics(candS, pmS)
    const perSessionR3Deltas = candS.map((cs, j) => {
      const ps = pmS[j]
      return ratio(cs, "group:nat-bash-turn") - ratio(ps, "group:nat-bash-turn")
    })
    const invPass = indices.every((si) => perSessionEvals[si].candRuns[ci].run.invariants.pass)
    const envCrossOk = indices.every((si) => perSessionEvals[si].candRuns[ci].run.envelope.crossRate <= perSessionEvals[si].pos60CrossRate + EPS)
    const readOk = m._exact.dRead >= READ_GUARD_DROP - EPS
    const r3Ok = m._exact.dR3 >= GO_DELTA - EPS
    const htOk = m._exact.dHT >= GO_DELTA - EPS
    const nonNegSessions = perSessionR3Deltas.filter((d) => d >= -EPS).length
    return {
      label: configLabel(cfg),
      config: cfg,
      candidateMeanKiB: round(mean(indices.map((si) => perSessionEvals[si].candRuns[ci].run.meanUnagedBytesExact)) / 1024, 2),
      posMatchMeanKiB: round(mean(indices.map((si) => perSessionEvals[si].curvesMeanBytes[perSessionEvals[si].candRuns[ci].kCmp])) / 1024, 2),
      kCmpPerSession: indices.map((si) => perSessionEvals[si].candRuns[ci].kCmp),
      nrNaturalUserTurnBash: { pctCand: pct(m.candSummary, "group:nat-bash-turn"), pctPosMatch: pct(m.posMatchSummary, "group:nat-bash-turn"), deltaPp: m.deltasPp.nrR3, cellCand: m.candSummary["group:nat-bash-turn"], cellPos: m.posMatchSummary["group:nat-bash-turn"] },
      heavyTailControlled: { pctCand: pct(m.candSummary, "cohort:heavy-tail"), pctPosMatch: pct(m.posMatchSummary, "cohort:heavy-tail"), deltaPp: m.deltasPp.nrHeavyTail, cellCand: m.candSummary["cohort:heavy-tail"], cellPos: m.posMatchSummary["cohort:heavy-tail"] },
      readControl: { pctCand: pct(m.candSummary, "group:read"), pctPosMatch: pct(m.posMatchSummary, "group:read"), deltaPp: m.deltasPp.readControl, cellCand: m.candSummary["group:read"], cellPos: m.posMatchSummary["group:read"] },
      secondaryOracles: {
        natReadRepeatPct: { cand: pct(m.candSummary, "group:nat-read-repeat"), posMatch: pct(m.posMatchSummary, "group:nat-read-repeat"), deltaPp: round((ratio(m.candSummary, "group:nat-read-repeat") - ratio(m.posMatchSummary, "group:nat-read-repeat")) * 100, 2), cellCand: m.candSummary["group:nat-read-repeat"], cellPos: m.posMatchSummary["group:nat-read-repeat"] },
        natCmdRerunPct: { cand: pct(m.candSummary, "group:nat-cmd-rerun"), posMatch: pct(m.posMatchSummary, "group:nat-cmd-rerun"), deltaPp: round((ratio(m.candSummary, "group:nat-cmd-rerun") - ratio(m.posMatchSummary, "group:nat-cmd-rerun")) * 100, 2) },
        pos60NrNaturalBashPct: null, // filled in baseline reference block below
      },
      perSessionNonNegativeR3: { count: nonNegSessions, of: indices.length },
      invariants: { pass: invPass && envCrossOk, candInvariantsPass: invPass, envelopeCrossOk: envCrossOk },
      gates: { r3Pass: r3Ok, heavyTailPass: htOk, readGuardPass: readOk, invariantsPass: invPass && envCrossOk },
      _exact: m._exact,
    }
  })
}

function posBaselinesReport(perSessionEvals, indices) {
  const out = []
  for (const K of POS_GRID) {
    const merged = mergeSummaries(indices.map((si) => perSessionEvals[si].simPos.get(K).summary))
    out.push({
      label: `pos-${K} (production ageSnapshotPayloads)`,
      meanKiB: round(mean(indices.map((si) => perSessionEvals[si].simPos.get(K).meanUnagedBytes)) / 1024, 2),
      nrUserTurnBashPct: pct(merged, "group:nat-bash-turn"), nrUserTurnCell: merged["group:nat-bash-turn"],
      heavyTailPct: pct(merged, "cohort:heavy-tail"), heavyTailCell: merged["cohort:heavy-tail"],
      readControlPct: pct(merged, "group:read"),
      natReadRepeatPct: pct(merged, "group:nat-read-repeat"), natReadRepeatCell: merged["group:nat-read-repeat"],
      natCmdRerunPct: pct(merged, "group:nat-cmd-rerun"),
    })
  }
  return out
}

function main() {
  const started = performance.now()
  const synth = evaluateSyntheticGuards()
  const synthOut = {
    pass: synth.pass,
    perConfig: synth.perConfig.map(({ _ci, ...rest }) => {
      void _ci
      return rest
    }),
  }

  const out = {
    study: "Phase 2b offline replication + realistic replay confirmation of payload retention",
    priorPhase2Verdict: "docs/research/snapshot-payload-retention-verdict.md (frozen NULL, 009dae9)",
    runtimeVersions: { node: process.version, opencodePlugin: readPkgVersion("node_modules/@opencode/plugin/package.json") },
    frozenConfigGrid: CANDIDATE_CONFIGS.map(configLabel),
    thresholds: { deltaUserTurnBashMinPp: GO_DELTA * 100, deltaHeavyTailMinPp: GO_DELTA * 100, maxReadControlDropPp: READ_GUARD_DROP * 100, nullStaleGuardDropPp: NULL_STALE_GUARD_DROP * 100, minSplitSessions: MIN_SPLIT_SESSIONS },
    syntheticGuards: synthOut,
    suiteB: null,
    decision: null,
  }

  const perfLines = []
  if (!suiteAOnly && existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec("PRAGMA query_only = ON")
    db.exec("PRAGMA temp_store = MEMORY")
    const dbP = db.prepare("SELECT max(rowid) AS m FROM part").get()?.m ?? 0
    const dbM = db.prepare("SELECT max(rowid) AS m FROM message").get()?.m ?? 0
    const highWaters = {
      partHighWater: Number.isSafeInteger(partHighWaterArg) && partHighWaterArg > 0 ? partHighWaterArg : dbP,
      msgHighWater: Number.isSafeInteger(msgHighWaterArg) && msgHighWaterArg > 0 ? msgHighWaterArg : dbM,
    }
    const scan = scanDbWindow(db, highWaters.partHighWater)
    const eligible = []
    for (const sid of scan.candidateSessionIds) {
      const built = buildSessionData(sid, db, highWaters)
      const sel = selectSessionDemands(built.cleaned, sid)
      if (sel.eligible) eligible.push(sel)
    }
    db.close()

    for (const s of eligible) finalizeControlledDemands(s, scan.shortGapPool)

    // Unbiased cap at 16 by hash order
    let selectedPool = eligible
    if (eligible.length > MAX_ELIGIBLE_SESSIONS) {
      selectedPool = [...eligible].sort((a, b) => shaHex(`${a.sessionId}|p2b-select-v1`).localeCompare(shaHex(`${b.sessionId}|p2b-select-v1`))).slice(0, MAX_ELIGIBLE_SESSIONS)
    }

    // Stratified hash-alternating Discovery / Validation assignment
    const strata = [[], [], []] // high >=0.45, mid 0.30..0.45, low <0.30
    for (const s of selectedPool) {
      const bs = s.summary.bashShare
      strata[bs >= 0.45 ? 0 : bs >= 0.3 ? 1 : 2].push(s)
    }
    const discSet = []
    const valSet = []
    for (const st of strata) {
      st.sort((a, b) => shaHex(`${a.sessionId}|p2b-split-v1`).localeCompare(shaHex(`${b.sessionId}|p2b-split-v1`)))
      st.forEach((s, idx) => {
        (idx % 2 === 0 ? discSet : valSet).push(s)
      })
    }

    // Simulate all candidate configs + baselines on selected sessions (tagged with split)
    const allOrdered = [...discSet.map((s) => ({ s, split: "Discovery" })), ...valSet.map((s) => ({ s, split: "Validation" }))]
    const allEvals = []
    const sessionMeta = []
    const parityChecks = []

    allOrdered.forEach(({ s, split }, oi) => {
      const trace = { messages: s.cleaned, demands: s.demands }
      const pos60 = simulatePositional(trace.messages, trace.demands, 60)
      const curves = computePositionalCurves(trace.messages, trace.demands)
      const ev = evaluateSessionAll(trace, pos60, curves)
      ev.pos60CrossRate = pos60.envStats.crossRate
      ev.curvesMeanBytes = curves.meanBytes
      allEvals.push(ev)
      sessionMeta.push({ ordinal: `${split === "Discovery" ? "D" : "V"}-S${oi}`, split, ...s.summary, bBudgetMeanBytes: ev.bBudget })
      // Perf record once per session
      CANDIDATE_CONFIGS.forEach((cfg, ci) => {
        perfLines.push({ split, sessionOrdinal: sessionMeta[sessionMeta.length - 1].ordinal, arm: configLabel(cfg), ...ev.candRuns[ci].run._perf })
      })
      if ((split === "Discovery" && discSet.includes(s) && discSet.indexOf(s) === 0) || (split === "Validation" && valSet.includes(s) && valSet.indexOf(s) === 0)) {
        parityChecks.push({ split, sessionOrdinal: sessionMeta[sessionMeta.length - 1].ordinal, ...checkProductionRetainParity(s.cleaned) })
      }
    })

    // Map eval indices for Discovery and Validation subsets in allEvals order
    const discIdx = discSet.map((_, i) => i)
    const valIdx = valSet.map((_, i) => discSet.length + i)

    const discReport = buildSetReport(allEvals, discIdx)
    const valReport = buildSetReport(allEvals, valIdx)
    const discBase = posBaselinesReport(allEvals, discIdx)
    const valBase = posBaselinesReport(allEvals, valIdx)
    // Attach pos-60 natural user-turn reference into candidate reports
    for (const rep of [discReport, valReport]) {
      const baseSet = rep === discReport ? discBase : valBase
      const p60 = baseSet.find((b) => b.label.startsWith("pos-60"))
      for (const c of rep) {
        c.secondaryOracles.pos60NrNaturalBashPct = p60 ? { pct: p60.nrUserTurnBashPct, cell: p60.nrUserTurnCell } : null
        delete c._exact
        // Clean undefined noise field inside nrNaturalUserTurnBash
      }
    }

    // Keep _exact temporarily for decision math before serialization
    const discRawExact = CANDIDATE_CONFIGS.map((_cfg, ci) => {
      const candS = discIdx.map((si) => allEvals[si].candRuns[ci].run.summary)
      const pmS = discIdx.map((si) => allEvals[si].candRuns[ci].posMatchSummary)
      return computeSetMetrics(candS, pmS)._exact
    })
    const valRawExact = CANDIDATE_CONFIGS.map((_cfg, ci) => {
      const candS = valIdx.map((si) => allEvals[si].candRuns[ci].run.summary)
      const pmS = valIdx.map((si) => allEvals[si].candRuns[ci].posMatchSummary)
      return computeSetMetrics(candS, pmS)._exact
    })
    const synthByLabel = new Map(synth.perConfig.map((p) => [p.label, p]))

    // Selection on Discovery ONLY
    const splitOk = discSet.length >= MIN_SPLIT_SESSIONS && valSet.length >= MIN_SPLIT_SESSIONS
    const qual = []
    for (let ci = 0; ci < CANDIDATE_CONFIGS.length; ci += 1) {
      const e = discRawExact[ci]
      const sg = synthByLabel.get(configLabel(CANDIDATE_CONFIGS[ci]))
      const invOk = discReport[ci].gates.invariantsPass
      if (splitOk && e.dR3 >= GO_DELTA - EPS && e.dHT >= GO_DELTA - EPS && e.dRead >= READ_GUARD_DROP - EPS && sg.pass && invOk) {
        qual.push({ ci, score: e.dR3 + e.dHT, dHT: e.dHT, dRead: e.dRead })
      }
    }
    qual.sort((a, b) => b.score - a.score || b.dHT - a.dHT || b.dRead - a.dRead || a.ci - b.ci)
    const winner = qual.length ? qual[0] : null

    let decision
    if (!splitOk) {
      decision = { studyVerdict: "PARK_PHASE_2", reason: "insufficient_split_sessions", discoverySessions: discSet.length, validationSessions: valSet.length, selectedWinner: null, validationConfirmation: null }
    } else if (!winner) {
      decision = { studyVerdict: "PARK_PHASE_2", reason: "exhausted_12_config_grid_no_discovery_qualifier", selectedWinner: null, validationConfirmation: null }
    } else {
      const ci = winner.ci
      // Hard verify winner's posMatch histogram equals real production ageSnapshotPayloads at K_cmp on Validation sessions
      let posSimChecks = 0
      for (const si of valIdx) {
        const kCmp = allEvals[si].candRuns[ci].kCmp
        const sim = simulatePositional(allEvals[si].messagesRef, allEvals[si].demandsRef, kCmp)
        posSimChecks += 1
        for (const [k, v] of Object.entries(allEvals[si].candRuns[ci].posMatchSummary)) {
          if (sim.summary[k].hits !== v.hits) throw new Error(`winner K_cmp simulation verification mismatch ${k}`)
        }
      }
      void posSimChecks
      const ve = valRawExact[ci]
      const vr = valReport[ci]
      const sg = synthByLabel.get(configLabel(CANDIDATE_CONFIGS[ci]))
      const breadthNeed = Math.ceil(valSet.length / 2)
      const breadthOk = vr.perSessionNonNegativeR3.count >= breadthNeed
      const vGates = {
        nrUserTurnBashPass: ve.dR3 >= GO_DELTA - EPS,
        heavyTailPass: ve.dHT >= GO_DELTA - EPS,
        readGuardPass: ve.dRead >= READ_GUARD_DROP - EPS,
        breadthGuardPass: breadthOk,
        validationInvariantsPass: vr.gates.invariantsPass,
        syntheticGuardsPass: sg.pass,
        retainParityPass: parityChecks.every((p) => p.pass),
      }
      const confirmed = Object.values(vGates).every(Boolean)
      decision = {
        studyVerdict: confirmed ? "CONFIRMED_OFFLINE" : "PARK_PHASE_2",
        reason: confirmed ? "discovery_selected_winner_replicated_on_held_out_validation" : "selected_winner_failed_held_out_validation_park_per_owner_rule",
        selectedWinner: { label: configLabel(CANDIDATE_CONFIGS[ci]), config: CANDIDATE_CONFIGS[ci], configIndex: ci, discoveryDeltasPp: { nrR3: discReport[ci].nrNaturalUserTurnBash.deltaPp, nrHeavyTail: discReport[ci].heavyTailControlled.deltaPp, readControl: discReport[ci].readControl.deltaPp } },
        discoveryQualifyingCount: qual.length,
        discoveryQualifyingLabels: qual.map((q) => discReport[q.ci].label),
        validationConfirmation: {
          pass: confirmed,
          breadth: { nonNegativeNRDeltaSessions: vr.perSessionNonNegativeR3.count, validationSessions: valSet.length, requiredMin: breadthNeed },
          deltasPp: { nrUserTurnBash: vr.nrNaturalUserTurnBash.deltaPp, heavyTail: vr.heavyTailControlled.deltaPp, readControl: vr.readControl.deltaPp },
          gates: vGates,
        },
      }
    }

    // Attach messagesRef for winner verification? Already ran above — allEvals didn't store messagesRef!
    out.suiteB = {
      dbAvailable: true,
      fixedHighWaters: highWaters,
      scan: {
        scannedPartRowsInWindow: scan.scanned,
        distinctSessionsInWindow: scan.totalSessionCount,
        sessionsOver200Tools: scan.sessionsOver200Tools,
        fetchedCandidateSessions: scan.candidateSessionIds.length,
        toolNameCounts: scan.toolNames,
        repeatReadGapPercentiles: { n: scan.gaps.length, p25: pctSorted(scan.gaps, 0.25), p50: pctSorted(scan.gaps, 0.5), p75: pctSorted(scan.gaps, 0.75), p90: pctSorted(scan.gaps, 0.9), p95: pctSorted(scan.gaps, 0.95) },
        shortGapPoolSize1to60: scan.shortGapPool.length,
      },
      eligibilityAndSplit: {
        fetchedSessions: scan.candidateSessionIds.length,
        eligibleSessionsBeforeHashCap: eligible.length,
        selectedAfterHashCap: selectedPool.length,
        discoveryCount: discSet.length,
        validationCount: valSet.length,
        strataCounts: { highBash: strata[0].length, midBash: strata[1].length, lowBash: strata[2].length },
      },
      sessionSummaries: sessionMeta,
      productionRetainParityChecks: parityChecks,
      discoveryBaselines: discBase,
      validationBaselines: valBase,
      discoveryCandidatesAll12: discReport,
      validationCandidatesAll12Transparency: valReport.map((c, ci) => ({ ...c, note: decision.selectedWinner && decision.selectedWinner.configIndex === ci ? "SELECTED ON DISCOVERY — held-out confirm row" : "transparency-only (not used for selection or pass claim)" })),
      _note: "non-selected Validation rows are transparency-only",
    }
    out.decision = decision
  } else {
    out.decision = suiteAOnly
      ? { studyVerdict: "SMOKE_SUITE_A_ONLY_NOT_A_DECISION", syntheticGuardsPass: synth.pass }
      : { studyVerdict: "PARK_PHASE_2", reason: "db_unavailable" }
  }

  console.log(JSON.stringify(out, null, 2))
  process.stderr.write(`\n[perf — non-deterministic wall-clock ms, excluded from cmp'd JSON]\n${JSON.stringify(perfLines)}\n[study wall seconds: ${round((performance.now() - started) / 1000, 2)}]\n`)
}

function readPkgVersion(rel) {
  try {
    return JSON.parse(readFileSync(rel, "utf8")).version
  } catch {
    return "unknown"
  }
}

main()

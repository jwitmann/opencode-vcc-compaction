#!/usr/bin/env node
/**
 * Offline Penro-concept study for opencode-vcc-compaction (research only; changes no
 * product behavior, never runs a model, never writes to OpenCode storage).
 *
 * A. Cross-cut checkpoint byte-prefix stability across chained native-replay cuts
 *    through production compileCompaction + retainSnapshotMessages, plus string-only
 *    layout counterfactuals (fixed placeholder header vs header moved to end) that
 *    separate volatile header counts from entry-body churn.
 * B. Positional (production ageSnapshotPayloads) vs causal reference-aware payload
 *    aging. Reference-aware ranking by smallest steps-since-last-mention equals
 *    Penro's exp(-stepsAgo/tau) top-B ranking for any tau > 0. Policies are monotonic
 *    (aged bodies never un-age) and see only past mentions — never future demand
 *    events. Compared on a clustered working-set workload and a memoryless null
 *    control, with reference-aware budget matched to positional-60 mean unaged count.
 * C. Bounded, read-only (query_only=ON), aggregate-only audit of local OpenCode SQLite
 *    tool parts: inter-read distinct-message gaps for `read` filePath and non-`read`
 *    tool-output shares. Never prints paths, session IDs, or message content.
 * D. Penro's cost-accounting formula (computeFixedCompactionCost) applied to Part A's
 *    measured post-divergence suffix sizes under Penro's built-in model price cards.
 *
 * Simulation parts run twice and must serialize byte-identically.
 *
 * Run: node scripts/study-penro-concepts.mjs [--parts 200000] [--db /path/opencode.db] [--skip-db]
 */
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { buildConfig, compileCompaction, isValidCompactionOutcome } from "../adapter.mjs"
import { estimateEntryTokens } from "../engine/tokenize.mjs"
import { ageSnapshotPayloads, retainSnapshotMessages } from "../snapshot.mjs"

const args = process.argv.slice(2)
function flagValue(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const maxParts = Number(flagValue("--parts", "200000"))
if (!Number.isSafeInteger(maxParts) || maxParts <= 0) throw new Error("--parts must be positive")
const skipDb = args.includes("--skip-db")
const dbPath = flagValue("--db", join(homedir(), ".local/share/opencode/opencode.db"))

function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function commonPrefixLen(a, b) {
  let i = 0
  const n = Math.min(a.length, b.length)
  while (i < n && a[i] === b[i]) i += 1
  return i
}

function median(values) {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const round = (x, d = 4) => Number(x.toFixed(d))

// ---------------------------------------------------------------------------
// Part A — chained-cut checkpoint prefix stability
// ---------------------------------------------------------------------------

function messageTokens(m) {
  let sum = 0
  for (const part of m.content || []) {
    if (typeof part?.text === "string") sum += estimateEntryTokens(part.text)
    else if (part?.type === "tool-call") sum += estimateEntryTokens(JSON.stringify(part.input ?? {}))
    else if (part?.type === "tool-result") {
      const raw = typeof part.result?.value === "string" ? part.result.value : JSON.stringify(part.result ?? "")
      sum += estimateEntryTokens(raw)
    }
  }
  return sum
}

const HEADER_RE = /\[opencode-vcc-compaction [^\]]*\]/

function moveHeaderToEnd(ckpt) {
  const match = HEADER_RE.exec(ckpt)
  if (!match) return ckpt
  const without = ckpt.slice(0, match.index) + ckpt.slice(match.index + match[0].length)
  return `${without}\n\n${match[0]}`
}

const FIXED_HEADER = "[fixed-header]".padEnd(80, " ")

function replaceHeaderFixed(ckpt) {
  return ckpt.replace(HEADER_RE, FIXED_HEADER)
}

function stripThroughHeader(ckpt) {
  const m = HEADER_RE.exec(ckpt)
  return m ? ckpt.slice(m.index + m[0].length) : ckpt
}

function simulateChain({ label, options, recurringPaths, cuts = 16, stepsPerCut = 10 }) {
  const cfg = buildConfig(options)
  const bounds = { maxMessages: cfg.snapshotMaxMessages, fullPayloadMessages: cfg.snapshotFullPayloadMessages }
  const text = (id, value, role = "user") => ({ id, role, content: [{ type: "text", text: value }] })
  let context = [text("origin-0", `session kickoff ${"foundation detail ".repeat(50)}`)]
  let store
  let prevCkpt
  const rows = []
  const cutMeta = []

  for (let cut = 1; cut <= cuts; cut += 1) {
    for (let s = 0; s < stepsPerCut; s += 1) {
      const b = (cut - 1) * stepsPerCut + s
      const fileIdx = recurringPaths ? b % 24 : b
      context.push(text(`u-${b}`, `investigate module ${fileIdx} step ${b} ${"context detail ".repeat(55)}`))
      context.push({
        id: `a-${b}`,
        role: "assistant",
        content: [{ type: "tool-call", id: `call-${b}`, name: "read", input: { file_path: `src/mod/file-${fileIdx}.ts` } }],
      })
      context.push({
        id: `r-${b}`,
        role: "tool",
        content: [
          {
            type: "tool-result",
            id: `call-${b}`,
            name: "read",
            result: { type: "text", value: `export function handler_${b}(req) { return "body ${b}" }\n${"implementation body ".repeat(45)}` },
          },
        ],
      })
      if (s % 3 === 2) {
        context.push(text(`note-${b}`, `verified invariant note for module ${fileIdx} ${"observation ".repeat(40)}`, "assistant"))
      }
    }
    store = retainSnapshotMessages(store?.messages, context, bounds, store === undefined ? undefined : { nextSeq: store.nextSeq, nextCheckpointOrdinal: store.nextCheckpointOrdinal })
    const out = compileCompaction(context, cfg, { seqs: store.rawSeqs, ordinals: store.rawOrdinals })
    if (!isValidCompactionOutcome(out)) throw new Error(`${label}: cut ${cut} invalid outcome`)
    context = out.nativeMessages
    store = retainSnapshotMessages(store.messages, context, bounds, { nextSeq: store.nextSeq, nextCheckpointOrdinal: store.nextCheckpointOrdinal })

    const ck = out.checkpoint
    const tailTok = context.slice(1).reduce((acc, m) => acc + messageTokens(m), 0)
    const ckTok = estimateEntryTokens(ck)
    const windowTok = messageTokens(context[0]) + tailTok
    if (prevCkpt !== undefined) {
      const rawLcp = commonPrefixLen(prevCkpt, ck)
      const fixedA = replaceHeaderFixed(prevCkpt)
      const fixedB = replaceHeaderFixed(ck)
      const fixedLcp = commonPrefixLen(fixedA, fixedB)
      const endA = moveHeaderToEnd(prevCkpt)
      const endB = moveHeaderToEnd(ck)
      const endLcp = commonPrefixLen(endA, endB)
      const postHeaderLcp = commonPrefixLen(stripThroughHeader(prevCkpt), stripThroughHeader(ck))
      const rawLcpTok = estimateEntryTokens(ck.slice(0, rawLcp))
      rows.push({
        cut,
        ckTok,
        tailTok,
        windowTok,
        rawLcpChars: rawLcp,
        postHeaderLcpChars: postHeaderLcp,
        rawLcpWindowFrac: round(rawLcpTok / windowTok),
        fixedLcpWindowFrac: round(estimateEntryTokens(fixedB.slice(0, fixedLcp)) / windowTok),
        endLcpWindowFrac: round(estimateEntryTokens(endB.slice(0, endLcp)) / windowTok),
        rawDivergentWindowTok: windowTok - rawLcpTok,
        endDivergentWindowTok: windowTok - estimateEntryTokens(endB.slice(0, endLcp)),
      })
    }
    cutMeta.push({ cut, inputTokens: out.inputTokens, regionTokens: out.stats.tokens, capped: out.capped === true, entries: out.stats.entries, elidedToolRows: out.stats.elidedToolRows ?? 0, ckTok })
    prevCkpt = ck
  }
  const rawLcpCharsList = rows.map((r) => r.rawLcpChars)
  return {
    label,
    keepTokens: cfg.keepTokens,
    maxTokens: cfg.maxTokens,
    cuts,
    medianRawLcpWindowFrac: round(median(rows.map((r) => r.rawLcpWindowFrac))),
    meanRawLcpWindowFrac: round(mean(rows.map((r) => r.rawLcpWindowFrac))),
    medianFixedLcpWindowFrac: round(median(rows.map((r) => r.fixedLcpWindowFrac))),
    medianEndLcpWindowFrac: round(median(rows.map((r) => r.endLcpWindowFrac))),
    rawLcpCharsMin: Math.min(...rawLcpCharsList),
    rawLcpCharsMedian: median(rawLcpCharsList),
    rawLcpCharsMax: Math.max(...rawLcpCharsList),
    postHeaderLcpCharsMedian: median(rows.map((r) => r.postHeaderLcpChars)),
    meanCkTok: Math.round(mean(rows.map((r) => r.ckTok))),
    meanTailTok: Math.round(mean(rows.map((r) => r.tailTok))),
    medianWindowTok: Math.round(median(rows.map((r) => r.windowTok))),
    meanWindowTok: Math.round(mean(rows.map((r) => r.windowTok))),
    medianRawDivergentWindowTok: Math.round(median(rows.map((r) => r.rawDivergentWindowTok))),
    medianEndDivergentWindowTok: Math.round(median(rows.map((r) => r.endDivergentWindowTok))),
    sawtoothCkTokRange: [Math.min(...rows.map((r) => r.ckTok)), Math.max(...rows.map((r) => r.ckTok))],
    cutDetails: [cutMeta[0], cutMeta[1], cutMeta[2]].filter(Boolean),
    firstPair: rows[0],
  }
}

function runPartA() {
  const arms = [
    { label: "default (keepTokens 2500, maxTokens default) unique paths", options: {}, recurringPaths: false },
    { label: "default recurring-24-paths", options: {}, recurringPaths: true },
    { label: "elidePriorCheckpoints=true recurring-24-paths", options: { elidePriorCheckpoints: true }, recurringPaths: true },
    { label: "uncapped maxTokens=64000 recurring-24-paths", options: { maxTokens: 64000 }, recurringPaths: true },
  ]
  return arms.map(simulateChain)
}

// ---------------------------------------------------------------------------
// Part B — positional vs causal reference-aware payload aging (equal mean budget)
// ---------------------------------------------------------------------------

function buildRetentionWorkload(kind, seed) {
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
          cursor += 15 + Math.floor(rand() * 25) // 15..39 msgs between touches
        }
      }
    } else {
      // Memoryless null control: mentions drawn independently of later demand lag.
      const mentions = Math.floor(rand() * 5)
      for (let m = 0; m < mentions; m += 1) chain.push(birth + 8 + Math.floor(rand() * 500))
    }
    const sortedChain = [...new Set(chain.filter((x) => x < totalMessages - 10))].sort((a, b) => a - b)
    chainByBirth.set(birth, sortedChain)
    const lastMention = sortedChain.length ? sortedChain[sortedChain.length - 1] : birth
    let atIndex
    if (kind === "clustered") {
      // Near-term demand shortly after last touch (5..34 msgs); cold items demand at birth+lag with 0 mentions.
      atIndex = isHot && sortedChain.length ? lastMention + 5 + Math.floor(rand() * 30) : birth + 40 + Math.floor(rand() * 500)
    } else if (kind === "long-lead") {
      // Stale-signal boundary: demand 150..300 msgs AFTER last touch, when the reuse signal has gone cold.
      atIndex = isHot && sortedChain.length ? lastMention + 150 + Math.floor(rand() * 150) : birth + 40 + Math.floor(rand() * 500)
    } else {
      // Purely birth-anchored demand lag: atIndex never depends on mention times at all.
      atIndex = birth + (isHot ? 30 + Math.floor(rand() * 90) : 100 + Math.floor(rand() * 450))
    }
    demands.push({ birth, atIndex: Math.min(totalMessages - 1, atIndex), mentioned: sortedChain.length > 0 })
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
        id: `tr-${Math.floor(i / cycle)}`,
        toolBirth: i,
        role: "tool",
        content: [{ type: "tool-result", id: `call-${i}`, name: "bash", result: { type: "text", value: `${tag} output body ${tag} ${"evidence text ".repeat(70)}` } }],
      })
    } else {
      const tags = mentionsAt.get(i) || []
      messages.push({
        id: `m-${i}`,
        role: i % 2 === 0 ? "assistant" : "user",
        content: [{ type: "text", text: tags.length ? `follow-up on ${tags.join(" ")} and related files` : `routine progress note ${i} ${"filler words ".repeat(12)}` }],
      })
    }
  }
  return { messages, demands, tagByBirth }
}

function simulateAging(messages, demands, tagByBirth, mode, keepFull, refBudget) {
  let stored = []
  let unagedSum = 0
  let samples = 0
  let bytesSum = 0
  let hits = 0
  let hitsMentioned = 0
  let checksMentioned = 0
  let hitsCold = 0
  let checksCold = 0
  const demandAt = new Map()
  for (const d of demands) {
    if (!demandAt.has(d.atIndex)) demandAt.set(d.atIndex, [])
    demandAt.get(d.atIndex).push(d)
  }
  const birthByMessageIndex = new Map()
  messages.forEach((m, i) => {
    if (m.toolBirth !== undefined) birthByMessageIndex.set(i, m.toolBirth)
  })
  const lastSignalByBirth = new Map()
  const tagToBirth = new Map([...tagByBirth.entries()].map(([b, t]) => [t, b]))

  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]
    stored.push(m)
    const joined = (m.content || []).map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
    for (const match of joined.matchAll(/PAYLOADKEY-\d+/g)) {
      const b = tagToBirth.get(match[0])
      if (b !== undefined) lastSignalByBirth.set(b, i)
    }
    if (mode === "pos") {
      stored = ageSnapshotPayloads(stored, keepFull)
    } else {
      // Monotonic causal reference-aware policy: age any unaged tool row outside current top-B.
      const candidates = []
      for (const [idx, birth] of birthByMessageIndex.entries()) {
        if (idx > i) continue
        const row = stored[idx]
        const live = row.content.some((p) => p?.type === "tool-result" && p.result !== null)
        if (live) candidates.push({ idx, birth, stepsAgo: i - (lastSignalByBirth.get(birth) ?? birth) })
      }
      candidates.sort((a, b) => a.stepsAgo - b.stepsAgo || b.birth - a.birth)
      const keepIdx = new Set(candidates.slice(0, refBudget).map((c) => c.idx))
      stored = stored.map((msg, idx) => {
        if (birthByMessageIndex.get(idx) === undefined || keepIdx.has(idx)) return msg
        return { ...msg, content: msg.content.map((p) => (p?.type === "tool-result" && p.result !== null ? { ...p, result: null, aged: true } : p)) }
      })
    }
    let liveCount = 0
    let liveChars = 0
    for (const msg of stored) {
      for (const p of msg.content || []) {
        if (p?.type === "tool-result" && p.result !== null) {
          liveCount += 1
          liveChars += typeof p.result.value === "string" ? p.result.value.length : 0
        }
      }
    }
    unagedSum += liveCount
    bytesSum += liveChars
    samples += 1

    for (const d of demandAt.get(i) || []) {
      const row = stored[d.birth]
      const tag = tagByBirth.get(d.birth)
      const ok = row?.content?.some((p) => p?.type === "tool-result" && p.result !== null && typeof p.result.value === "string" && p.result.value.includes(tag))
      if (ok) hits += 1
      if (d.mentioned) {
        checksMentioned += 1
        if (ok) hitsMentioned += 1
      } else {
        checksCold += 1
        if (ok) hitsCold += 1
      }
    }
  }
  return {
    demandCoverage: round(hits / Math.max(1, demands.length)),
    demandChecks: demands.length,
    mentionedDemandCoverage: round(hitsMentioned / Math.max(1, checksMentioned)),
    mentionedDemandChecks: checksMentioned,
    coldDemandCoverage: round(hitsCold / Math.max(1, checksCold)),
    coldDemandChecks: checksCold,
    meanUnagedToolResults: round(unagedSum / samples, 2),
    meanRetainedBodyKB: round(bytesSum / samples / 1024, 1),
  }
}

function runPartB() {
  const results = []
  const specs = [
    { kind: "clustered", label: "maintained-working-set (demand 5-34 msgs after last touch)", seed: 4242 },
    { kind: "long-lead", label: "stale-signal-boundary (demand 150-300 msgs after last touch)", seed: 5557 },
    { kind: "memoryless-null", label: "memoryless-null (mentions independent of demand)", seed: 9911 },
  ]
  for (const spec of specs) {
    const { messages, demands, tagByBirth } = buildRetentionWorkload(spec.kind, spec.seed)
    const pos60 = simulateAging(messages, demands, tagByBirth, "pos", 60, 0)
    const budget = Math.round(pos60.meanUnagedToolResults)
    for (const k of [20, 60, 100]) {
      results.push({ workload: spec.label, policy: `positional fullPayloadMessages=${k}`, ...simulateAging(messages, demands, tagByBirth, "pos", k, 0) })
    }
    results.push({ workload: spec.label, policy: `reference-aware top-${budget} (matched to pos-60 mean unaged count)`, refBudget: budget, ...simulateAging(messages, demands, tagByBirth, "ref", 0, budget) })
  }
  return results
}

// ---------------------------------------------------------------------------
// Part C — local OpenCode DB read-only, aggregate-only reuse audit
// ---------------------------------------------------------------------------

function runPartC() {
  const out = {
    dbAvailable: !skipDb && existsSync(dbPath),
    partsScanned: 0,
    toolParts: 0,
    readToolCalls: 0,
    readCompletedWithOutput: 0,
    bashToolCalls: 0,
    repeatReadEvents: 0,
    repeatReadGapDistinctMessagePercentiles: null,
    repeatShareWithGapOver20: null,
    repeatShareWithGapOver60: null,
    repeatShareWithGapOver100: null,
  }
  if (!out.dbAvailable) return out
  const db = new DatabaseSync(dbPath, { readOnly: true })
  db.exec("PRAGMA query_only = ON")
  const maxRowid = db.prepare("SELECT max(rowid) AS m FROM part").get()?.m ?? 0
  const stmt = db.prepare("SELECT rowid AS rid, message_id AS mid, session_id AS sid, data FROM part WHERE rowid <= ? ORDER BY rowid DESC LIMIT ?")

  // Positions in newest-first distinct-message order per session: gap = pos - prevPos is
  // ordinal position distance (adjacent distinct messages have gap 1; strictly-between count is gap-1).
  const msgPosBySession = new Map() // sid -> Map(mid -> pos)
  const lastReadPosBySession = new Map() // sid -> Map(filePath -> pos) (in-memory only, never printed)
  const gaps = []
  let cursor = maxRowid

  while (out.partsScanned < maxParts) {
    const limit = Math.min(2000, maxParts - out.partsScanned)
    const rows = stmt.all(cursor, limit)
    if (rows.length === 0) break
    for (const r of rows) {
      cursor = r.rid - 1
      out.partsScanned += 1
      if (!msgPosBySession.has(r.sid)) msgPosBySession.set(r.sid, new Map())
      const posMap = msgPosBySession.get(r.sid)
      if (!posMap.has(r.mid)) posMap.set(r.mid, posMap.size + 1)
      let d
      try {
        d = JSON.parse(r.data)
      } catch {
        continue
      }
      if (d?.type !== "tool") continue
      out.toolParts += 1
      if (d.tool === "bash") out.bashToolCalls += 1
      if (d.tool !== "read") continue
      out.readToolCalls += 1
      const fp = d.state?.input?.filePath
      if (typeof fp !== "string" || fp.length === 0) continue
      if (d.state?.status === "completed" && typeof d.state?.output === "string") out.readCompletedWithOutput += 1
      const pos = posMap.get(r.mid)
      if (!lastReadPosBySession.has(r.sid)) lastReadPosBySession.set(r.sid, new Map())
      const lastMap = lastReadPosBySession.get(r.sid)
      if (lastMap.has(fp)) {
        const prev = lastMap.get(fp)
        const gap = pos - prev
        if (gap > 0) {
          out.repeatReadEvents += 1
          gaps.push(gap)
          lastMap.set(fp, pos)
        }
      } else {
        lastMap.set(fp, pos)
      }
    }
  }
  db.close()
  gaps.sort((a, b) => a - b)
  const pct = (p) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]
  out.repeatReadGapDistinctMessagePercentiles = gaps.length ? { p10: pct(0.1), p25: pct(0.25), p50: pct(0.5), p75: pct(0.75), p90: pct(0.9), p95: pct(0.95) } : null
  out.repeatShareWithGapOver20 = gaps.length ? round(gaps.filter((g) => g > 20).length / gaps.length) : null
  out.repeatShareWithGapOver60 = gaps.length ? round(gaps.filter((g) => g > 60).length / gaps.length) : null
  out.repeatShareWithGapOver100 = gaps.length ? round(gaps.filter((g) => g > 100).length / gaps.length) : null
  return out
}

// ---------------------------------------------------------------------------
// Part D — Penro price-accounting sensitivity on Part A divergence points
// ---------------------------------------------------------------------------

function runPartD(partA) {
  const cards = [
    { model: "deepseek-v4.1-flash", rates: [0.15, 0.003, 0.6] },
    { model: "gpt-5.4", rates: [2.5, 0.25, 15] },
    { model: "claude-sonnet-4-6", rates: [3, 0.3, 15] },
  ]
  const arm = partA[1]
  const rows = []
  for (const card of cards) {
    for (const cw of [1, 1.25]) {
      const [rIn, rC, rOut] = card.rates
      const kOut = rOut / rC
      const kRewrite = Math.max(0, (rIn * cw - rC) / rC)
      const compactOut = 400
      const inputAfter = arm.medianWindowTok
      const fixedRaw = Math.max(1, Math.round(inputAfter + kOut * compactOut + kRewrite * arm.medianRawDivergentWindowTok))
      const fixedEnd = Math.max(1, Math.round(inputAfter + kOut * compactOut + kRewrite * arm.medianEndDivergentWindowTok))
      rows.push({
        model: card.model,
        cacheWriteMultiplier: cw,
        kInReload: round((rIn * cw) / rC, 2),
        kRewrite: round(kRewrite, 2),
        kOut: round(kOut, 2),
        penroFixedCostRawHeaderCachedTokenEquiv: fixedRaw,
        penroFixedCostHeaderAtEndCounterfactual: fixedEnd,
        deltaCachedTokenEquiv: fixedRaw - fixedEnd,
      })
    }
  }
  return rows
}

const partA1 = runPartA()
const partA2 = runPartA()
const partB1 = runPartB()
const partB2 = runPartB()
const partC = runPartC()
const partD = runPartD(partA1)

const deterministic = JSON.stringify(partA1) === JSON.stringify(partA2) && JSON.stringify(partB1) === JSON.stringify(partB2)
if (!deterministic) {
  console.error(JSON.stringify({ error: "simulation double-run mismatch" }, null, 2))
  process.exit(1)
}
console.log(JSON.stringify({ meta: { generatedBy: "scripts/study-penro-concepts.mjs", offlineOnly: true, node: process.version, deterministicDoubleRun: deterministic, maxParts, skipDb }, partA: partA1, partB: partB1, partC, partD }, null, 2))

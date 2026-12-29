#!/usr/bin/env node
/**
 * EXPLORATORY (post-hoc, context-only) equal-live-body-byte check for the
 * pre-registered `densityBudgetExtend` study.
 *
 * This script CANNOT change the frozen `GO` verdict recorded in
 * `docs/research/density-budget-extension-verdict.md` (pre-reg `4c87e6b`). It answers
 * one descriptive question the pre-reg envelope gates did not answer: how does
 * `densityBudgetExtend` compare against production positional `ageSnapshotPayloads`
 * when positional retention is matched on **mean live unaged tool-body chars**
 * (rather than serialized envelope chars), both by one global integer K_eq and by
 * per-session K_eq_s.
 *
 * Determinism: fixed DB high-waters from spec JSON, frozen `FROZEN_SELECTED_HASH16`
 * session list (re-derived by identical hash sort), verbatim candidate `policyJs`
 * from spec JSON. Asserts candidate pooled hits/checks equal the exact frozen run
 * counts (22,922/28,800 allTarget; 11,670/14,400 userTurnTarget; 11,252/14,400
 * lagCohortTarget; 6,193/9,600 readControl) before emitting output. No timing in
 * canonical stdout JSON.
 */

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { ageSnapshotPayloads, cleanMessage, snapshotWriteBytes } from "../snapshot.mjs"

const SPEC_RAW = readFileSync(new URL("../docs/research/blind-prereg-density-budget-extension.json", import.meta.url), "utf8")
const SPEC = JSON.parse(SPEC_RAW)
const selectStored = new Function(`${SPEC.policyJs}\nreturn selectStored;`)()
const PARAMS = Object.freeze({ ...SPEC.params, toolWeights: Object.freeze({ ...SPEC.params.toolWeights }) })

const FROZEN_HASH16 = [
  "144799a049c5574c", "aeab8750c1e858e0", "e01dcf8f2b589ba3", "4d6378aa36a1deeb", "abebb717ec3041ea", "232fc67b892ddbd9",
  "5b81d3fc683d257c", "10cb43bc5e1ec459", "6d720f3f36c83fbe", "e5f9393f47191249", "b9cadd192c22f407", "2a1ad3749f0d16be",
  "243735c74ede5f1f", "e4f264cca00e050c", "1d34c21e8272c3b5", "1af79936d4efda45", "bca69e9b0b76c941", "d73a80c7020fb860",
  "34df565c0c9c25ac", "f3dfdff8e99ee63c", "796667fb18ea2e8d", "a58e11de1de2121b", "7c41f33dbbaec450", "2c03217e698b170c",
]
const REF_EXPECTED = { allTarget: [22922, 28800], userTurnTarget: [11670, 14400], lagCohortTarget: [11252, 14400], readControl: [6193, 9600] }
const MAX_MESSAGES = 500
const DB_PATH = `${process.env.HOME}/.local/share/opencode/opencode.db`

function sha256Hex(s) {
  return createHash("sha256").update(s, "utf8").digest("hex")
}
function hash16(sid) {
  return sha256Hex(sid).slice(0, 16)
}
function round(x, d = 4) {
  const f = 10 ** d
  return Math.round(x * f) / f
}
function makeLcg(seedU32) {
  let state = seedU32 >>> 0
  return {
    nextU() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 4294967296
    },
  }
}
function seedForTag(sessionId, tag) {
  return parseInt(sha256Hex(`${sessionId}|${tag}`).slice(0, 8), 16) >>> 0
}

// --- Selection & replay helpers copied verbatim from frozen pre-reg harness ---
function selectSessions(db) {
  const { partHighWater, scanPartRows, nSessions, selectionSalt, excludedSha256Prefixes } = SPEC.selection
  const exSet = new Set(excludedSha256Prefixes)
  const anchorRow = db.prepare("SELECT rowid FROM part WHERE rowid <= ? ORDER BY rowid DESC LIMIT 1 OFFSET ?").get(partHighWater, scanPartRows - 1)
  const scanLo = anchorRow ? Number(anchorRow.rowid) : 0
  const sessionIds = new Set()
  let lo = scanLo
  while (lo <= partHighWater) {
    const hi = lo + 99999
    const rows = db.prepare("SELECT DISTINCT session_id AS sid FROM part WHERE rowid >= ? AND rowid <= ? AND rowid <= ?").all(lo, hi, partHighWater)
    for (const r of rows) sessionIds.add(String(r.sid))
    lo = hi + 1
  }
  const countStmt = db.prepare("SELECT COUNT(*) AS c FROM part WHERE session_id = ? AND rowid <= ? AND json_extract(data, '$.type') = 'tool'")
  const eligible = []
  for (const sid of [...sessionIds].sort()) {
    const h16 = hash16(sid)
    if (exSet.has(h16)) continue
    const totalToolParts = Number(countStmt.get(sid, partHighWater).c)
    if (totalToolParts < 200) continue
    eligible.push({ sessionId: sid, totalToolParts, sortHex: sha256Hex(`${sid}|${selectionSalt}`) })
  }
  eligible.sort((a, b) => (a.sortHex !== b.sortHex ? (a.sortHex < b.sortHex ? -1 : 1) : a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
  return eligible.slice(0, Math.min(nSessions, eligible.length))
}

function buildCleanedSession(sessionId, db) {
  const { partHighWater, msgHighWater } = SPEC.selection
  const msgRows = db.prepare("SELECT rowid AS mrid, id AS mid, time_created AS tc, data FROM message WHERE session_id = ? AND rowid <= ? ORDER BY time_created ASC, rowid ASC").all(sessionId, msgHighWater)
  const partRows = db.prepare("SELECT rowid AS prid, message_id AS mid, data FROM part WHERE session_id = ? AND rowid <= ? ORDER BY rowid ASC").all(sessionId, partHighWater)
  const partsByMsg = new Map()
  for (const p of partRows) {
    if (!partsByMsg.has(p.mid)) partsByMsg.set(p.mid, [])
    partsByMsg.get(p.mid).push(p)
  }
  const rawMessages = []
  for (const mr of msgRows) {
    let m
    try { m = JSON.parse(mr.data) } catch { continue }
    const role = m.role === "user" ? "user" : "assistant"
    const content = []
    for (const pr of partsByMsg.get(mr.mid) || []) {
      let d
      try { d = JSON.parse(pr.data) } catch { continue }
      if (d?.type === "text" && typeof d.text === "string") content.push({ type: "text", text: d.text })
      else if (d?.type === "reasoning" && typeof d.text === "string") content.push({ type: "reasoning", text: d.text })
      else if (d?.type === "tool" && d.state?.status === "completed" && typeof d.state.output === "string") {
        content.push({ type: "tool-call", id: `c-${pr.prid}`, name: d.tool || "unknown", input: d.state.input })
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
  cleaned.forEach((m, i) => { m.id = `m-${i + 1}`; m.vccSeq = i + 1 })
  return cleaned
}

function partLive(p) {
  return p !== null && p !== undefined && p.type === "tool-result" && p.aged !== true && p.result !== null && typeof p.result.value === "string"
}
function targetPartEligible(part, readOnly) {
  if (!partLive(part) || part.result.value.length <= 0) return false
  if (readOnly && part.name !== "read") return false
  return true
}
function samplePool(pool, cap, lcg) {
  const n = pool.length
  const m = Math.min(cap, n)
  for (let k = 0; k < m; k += 1) {
    const u = lcg.nextU()
    let j = k + Math.floor(u * (n - k))
    if (j >= n) j = n - 1
    const tmp = pool[k]; pool[k] = pool[j]; pool[j] = tmp
  }
  const out = pool.slice(0, m)
  out.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  return out
}

// Identical demand construction to frozen harness (constants from same spec fields).
function buildDemands(messages, sessionId) {
  const g = SPEC.demandSpec.groups
  const N = messages.length
  const demands = []
  const utPool = []
  for (let u = 0; u < N; u += 1) {
    const m = messages[u]
    if (m.role !== "user") continue
    if (!m.content.some((p) => p && p.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)) continue
    for (let t = Math.max(0, u - 360); t <= u - 20; t += 1) {
      const content = messages[t].content
      for (let pi = 0; pi < content.length; pi += 1) {
        const part = content[pi]
        if (!targetPartEligible(part, false)) continue
        utPool.push({ group: "userTurnTarget", atIndex: u, vccSeq: messages[t].vccSeq, partIndex: pi, expectedBody: part.result.value, targetTool: String(part.name), lag: u - t, band: null })
      }
    }
  }
  demands.push(...samplePool(utPool, g.userTurnTarget.cap, makeLcg(seedForTag(sessionId, g.userTurnTarget.groupTag))))
  const lagAll = []
  for (const band of g.lagCohortTarget.bandSpecs) {
    const pool = []
    for (let i = 0; i < N; i += 1) {
      for (let L = band.loInclusive; L <= band.hiInclusive; L += 1) {
        const t = i - L
        if (t < 0) continue
        const content = messages[t].content
        for (let pi = 0; pi < content.length; pi += 1) {
          const part = content[pi]
          if (!targetPartEligible(part, false)) continue
          pool.push({ group: "lagCohortTarget", atIndex: i, vccSeq: messages[t].vccSeq, partIndex: pi, expectedBody: part.result.value, targetTool: String(part.name), lag: L, band: band.bandName })
        }
      }
    }
    lagAll.push(...samplePool(pool, band.maxChecks, makeLcg(seedForTag(sessionId, band.groupTagForSeed))))
  }
  lagAll.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  demands.push(...lagAll)
  const rdPool = []
  for (let i = 0; i < N; i += 1) {
    for (let t = Math.max(0, i - 300); t <= i - 20; t += 1) {
      const content = messages[t].content
      for (let pi = 0; pi < content.length; pi += 1) {
        const part = content[pi]
        if (!targetPartEligible(part, true)) continue
        rdPool.push({ group: "readControl", atIndex: i, vccSeq: messages[t].vccSeq, partIndex: pi, expectedBody: part.result.value, targetTool: String(part.name), lag: i - t, band: null })
      }
    }
  }
  demands.push(...samplePool(rdPool, g.readControl.cap, makeLcg(seedForTag(sessionId, g.readControl.groupTag))))
  const demandAt = Array.from({ length: N }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  return { demands, demandAt }
}

function findRowBySeq(sortedStored, vccSeq) {
  let lo = 0, hi = sortedStored.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const v = sortedStored[mid].vccSeq
    if (v === vccSeq) return sortedStored[mid]
    if (v < vccSeq) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

// Compact per-run key counters (allTarget, userTurnTarget, lagCohortTarget, bands, readControl).
const COUNTER_KEYS = ["allTarget", "userTurnTarget", "lagCohortTarget", "band:60-119", "band:120-239", "band:240-420", "readControl"]
function keysFor(d) {
  if (d.group === "userTurnTarget") return ["allTarget", "userTurnTarget"]
  if (d.group === "lagCohortTarget") return ["allTarget", "lagCohortTarget", `band:${d.band}`]
  return ["readControl"]
}
function makeCounter() {
  return Object.fromEntries(COUNTER_KEYS.map((k) => [k, { hits: 0, checks: 0 }]))
}

function scoreStep(stored, list, counter) {
  for (const d of list) {
    const row = findRowBySeq(stored, d.vccSeq)
    const p = row ? row.content[d.partIndex] : undefined
    const ok = partLive(p) && p.result.value === d.expectedBody
    for (const k of keysFor(d)) {
      counter[k].checks += 1
      if (ok) counter[k].hits += 1
    }
  }
}

// Exact mean live tool-body char curve for integer K in [0..500] via slot-age intervals.
function computeLiveBodyCharCurve(messages) {
  const N = messages.length
  const intervals = []
  for (let t = 0; t < N; t += 1) {
    for (const p of messages[t].content) {
      if (p.type === "tool-result" && typeof p.result?.value === "string") intervals.push({ birth: t, b: p.result.value.length })
    }
  }
  const curve = new Float64Array(MAX_MESSAGES + 1)
  for (let K = 0; K <= MAX_MESSAGES; K += 1) {
    if (K === 0) { curve[K] = 0; continue }
    const diff = new Float64Array(N + 1)
    for (const it of intervals) {
      const hi = Math.min(N - 1, it.birth + K - 1)
      if (hi >= it.birth) { diff[it.birth] += it.b; diff[hi + 1] -= it.b }
    }
    let run = 0, sum = 0
    for (let i = 0; i < N; i += 1) { run += diff[i]; sum += run }
    curve[K] = sum / N
  }
  return curve
}

function findClosestK(curve, targetMean) {
  let bestK = 0, bestDiff = Infinity
  for (let K = 0; K <= MAX_MESSAGES; K += 1) {
    const d = Math.abs(curve[K] - targetMean)
    if (d < bestDiff - 1e-9) { bestDiff = d; bestK = K }
  }
  return { K: bestK, absMeanLiveBodyCharDiff: round(bestDiff, 2), curveMean: round(curve[bestK], 2) }
}

function computeEnvCharsCached(stored, cache) {
  // Exact prefix '{"version":2,"messages":[' (25 chars) + suffix ']}' (2 chars)
  let total = '{"version":2,"messages":['.length + 2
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

function runPosArm(messages, demandAt, K) {
  const counter = makeCounter()
  let liveBodySum = 0, envSum = 0, trips = 0
  const cache = new Map()
  for (let i = 0; i < messages.length; i += 1) {
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const stored = ageSnapshotPayloads(baseList, K)
    scoreStep(stored, demandAt[i], counter)
    for (const m of stored) for (const p of m.content) if (partLive(p)) liveBodySum += p.result.value.length
    const e = computeEnvCharsCached(stored, cache)
    if (i % 211 === 0 && e !== snapshotWriteBytes({ version: 2, messages: stored })) {
      throw new Error("cached envelope char calculation mismatched snapshotWriteBytes")
    }
    envSum += e
    if (e > 1000000) trips += 1
  }
  const N = messages.length
  return { counter, meanLiveBodyChars: liveBodySum / N, meanEnvChars: envSum / N, envSum, trips }
}

function runCandidateArm(messages, demandAt) {
  const counter = makeCounter()
  const everAged = new Set()
  let liveBodySum = 0, envSum = 0, trips = 0
  for (let i = 0; i < messages.length; i += 1) {
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    const pos60Stored = ageSnapshotPayloads(baseList, 60)
    let out = selectStored({ stepIndex: i, totalMessages: messages.length, baseList, pos60Stored, everAged, params: PARAMS })
    if (!Array.isArray(out) || out.length !== baseList.length) out = pos60Stored
    // Same harness monotonic post-pass as pre-reg run (candidate obeys natively).
    const finalStored = baseList.map((brow, r) => {
      const srcRow = out[r] && typeof out[r] === "object" ? out[r] : pos60Stored[r]
      const content = brow.content.map((bp, pi) => {
        if (bp.type !== "tool-result") return srcRow.content[pi]
        const key = `${brow.vccSeq}:${pi}`
        const rq = srcRow.content[pi]
        if (everAged.has(key) || !rq || rq.type !== "tool-result") return { type: "tool-result", id: bp.id, name: bp.name, aged: true, result: null }
        return rq
      })
      return { ...srcRow, content }
    })
    scoreStep(finalStored, demandAt[i], counter)
    for (let r = 0; r < finalStored.length; r += 1) {
      for (let pi = 0; pi < finalStored[r].content.length; pi += 1) {
        const bp = baseList[r].content[pi]
        if (bp.type === "tool-result" && !partLive(finalStored[r].content[pi])) everAged.add(`${browVcc(baseList, r)}:${pi}`)
      }
    }
    for (const m of finalStored) for (const p of m.content) if (partLive(p)) liveBodySum += p.result.value.length
    const e = snapshotWriteBytes({ version: 2, messages: finalStored })
    envSum += e
    if (e > 1000000) trips += 1
  }
  const N = messages.length
  return { counter, meanLiveBodyChars: liveBodySum / N, meanEnvChars: envSum / N, envSum, trips }
}
function browVcc(baseList, r) {
  return baseList[r].vccSeq
}

function sumCounters(list) {
  const out = makeCounter()
  for (const c of list) for (const k of COUNTER_KEYS) { out[k].hits += c[k].hits; out[k].checks += c[k].checks }
  return out
}

function cell(c, k) {
  const x = c[k]
  return { hits: x.hits, checks: x.checks, pct: x.checks ? round((x.hits / x.checks) * 100, 2) : null }
}

function deltaView(a, b) {
  const o = {}
  for (const k of COUNTER_KEYS) o[k] = a[k].checks ? round((a[k].hits - b[k].hits) / a[k].checks * 100, 4) : null
  return o
}

function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true })
  db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY;")
  try {
    const selected = selectSessions(db)
    const got = selected.map((s) => hash16(s.sessionId))
    if (JSON.stringify(got) !== JSON.stringify(FROZEN_HASH16)) throw new Error("selected session hashes mismatch frozen list")

    const per = []
    for (const s of selected) {
      const messages = buildCleanedSession(s.sessionId, db)
      const { demandAt } = buildDemands(messages, s.sessionId)
      const cand = runCandidateArm(messages, demandAt)
      const pos60 = runPosArm(messages, demandAt, 60)
      const curve = computeLiveBodyCharCurve(messages)
      // Verify curve exactness against production ageSnapshotPayloads on K=60 and K=20
      const pos20 = runPosArm(messages, demandAt, 20)
      const curveErr = Math.max(Math.abs(curve[60] - pos60.meanLiveBodyChars), Math.abs(curve[20] - pos20.meanLiveBodyChars))
      per.push({ messages, demandAt, cand, pos60, pos20, curve, curveErr })
    }

    // Parity check against frozen pre-registered run's exact candidate counts
    const pooledCand = sumCounters(per.map((x) => x.cand.counter))
    for (const [k, [eh, ec]] of Object.entries(REF_EXPECTED)) {
      if (pooledCand[k].hits !== eh || pooledCand[k].checks !== ec) {
        throw new Error(`candidate parity check failed for ${k}: got ${pooledCand[k].hits}/${pooledCand[k].checks} expected ${eh}/${ec}`)
      }
    }
    const maxCurveErr = Math.max(...per.map((x) => x.curveErr))

    // Global K_eq minimizing pooled mean live body chars difference
    const totalSteps = per.reduce((a, x) => a + x.messages.length, 0)
    const candPooledLive = per.reduce((a, x) => a + x.cand.meanLiveBodyChars * x.messages.length, 0) / totalSteps
    const pooledCurve = new Float64Array(MAX_MESSAGES + 1)
    for (let K = 0; K <= MAX_MESSAGES; K += 1) {
      pooledCurve[K] = per.reduce((a, x) => a + x.curve[K] * x.messages.length, 0) / totalSteps
    }
    const gEq = findClosestK(pooledCurve, candPooledLive)

    // Run global pos-K_eq, its +/-2 sensitivity neighbors, pos-100, and per-session pos-K_eq_s
    const sharedKs = [20, 60, 100, Math.max(0, gEq.K - 2), gEq.K, Math.min(MAX_MESSAGES, gEq.K + 2)]
    const perSessionKs = per.map((x) => findClosestK(x.curve, x.cand.meanLiveBodyChars).K)
    const posCache = per.map(() => new Map())
    per.forEach((x, si) => {
      const localSet = new Set([...sharedKs, perSessionKs[si]])
      for (const K of localSet) posCache[si].set(K, runPosArm(x.messages, x.demandAt, K))
    })

    const perSessionEqRows = per.map((x, si) => {
      const f = findClosestK(x.curve, x.cand.meanLiveBodyChars)
      const run = posCache[si].get(f.K)
      return { K: f.K, absMeanDiff: f.absMeanLiveBodyCharDiff, run, cand: x.cand, pos60: x.pos60 }
    })

    const summarizeArm = (runs) => {
      const c = sumCounters(runs.map((r) => r.counter))
      const steps = runs.reduce((a, _r, idx) => a + per[idx].messages.length, 0)
      const wLive = runs.reduce((a, r, idx) => a + r.meanLiveBodyChars * per[idx].messages.length, 0) / steps
      const wEnv = runs.reduce((a, r) => a + r.envSum, 0) / steps
      const pos60EnvSum = per.reduce((a, x) => a + x.pos60.envSum, 0)
      const envSum = runs.reduce((a, r) => a + r.envSum, 0)
      return {
        meanLiveBodyChars: round(wLive, 1),
        liveBodyRatioVsPos60: round(wLive / (per.reduce((a, x) => a + x.pos60.meanLiveBodyChars * x.messages.length, 0) / steps), 4),
        meanEnvChars: round(wEnv, 1),
        envRatioVsPos60: round(envSum / pos60EnvSum, 4),
        tripSteps: runs.reduce((a, r) => a + r.trips, 0),
        coverage: Object.fromEntries(COUNTER_KEYS.map((k) => [k, cell(c, k)])),
      }
    }

    const candSummary = summarizeArm(per.map((x) => x.cand))
    const arms = {
      candidate: candSummary,
      "pos-20": summarizeArm(per.map((_, i) => posCache[i].get(20))),
      "pos-60": summarizeArm(per.map((_, i) => posCache[i].get(60))),
      "pos-100": summarizeArm(per.map((_, i) => posCache[i].get(100))),
      [`pos-global-eq-K${gEq.K}`]: summarizeArm(per.map((_, i) => posCache[i].get(gEq.K))),
      [`pos-global-eq-minus2-K${Math.max(0, gEq.K - 2)}`]: summarizeArm(per.map((_, i) => posCache[i].get(Math.max(0, gEq.K - 2)))),
      [`pos-global-eq-plus2-K${Math.min(MAX_MESSAGES, gEq.K + 2)}`]: summarizeArm(per.map((_, i) => posCache[i].get(Math.min(MAX_MESSAGES, gEq.K + 2)))),
      "pos-per-session-equal-live-body-K_s": summarizeArm(perSessionEqRows.map((r) => r.run)),
    }

    // Compute exact counter deltas vs candidate directly per arm key
    const candC = sumCounters(per.map((x) => x.cand.counter))
    const deltasVsCandidate = {}
    const counterByArmLabel = {}
    const addCtr = (runs) => sumCounters(runs.map((r) => r.counter))
    counterByArmLabel.candidate = candC
    counterByArmLabel["pos-20"] = addCtr(per.map((_, i) => posCache[i].get(20)))
    counterByArmLabel["pos-60"] = addCtr(per.map((_, i) => posCache[i].get(60)))
    counterByArmLabel["pos-100"] = addCtr(per.map((_, i) => posCache[i].get(100)))
    counterByArmLabel[`pos-global-eq-K${gEq.K}`] = addCtr(per.map((_, i) => posCache[i].get(gEq.K)))
    counterByArmLabel[`pos-global-eq-minus2-K${Math.max(0, gEq.K - 2)}`] = addCtr(per.map((_, i) => posCache[i].get(Math.max(0, gEq.K - 2))))
    counterByArmLabel[`pos-global-eq-plus2-K${Math.min(MAX_MESSAGES, gEq.K + 2)}`] = addCtr(per.map((_, i) => posCache[i].get(Math.min(MAX_MESSAGES, gEq.K + 2))))
    counterByArmLabel["pos-per-session-equal-live-body-K_s"] = addCtr(perSessionEqRows.map((r) => r.run))
    for (const [name, ctr] of Object.entries(counterByArmLabel)) {
      deltasVsCandidate[name] = { candidateMinusArmPp: deltaView(candC, ctr), armMinusCandidatePp: deltaView(ctr, candC) }
    }

    const ksArr = perSessionEqRows.map((r) => r.K).sort((a, b) => a - b)
    const perSessionVsPerSessionEq = perSessionEqRows.map((r, i) => ({
      index: i,
      kEqS: r.K,
      candLiveMean: round(r.cand.meanLiveBodyChars, 1),
      eqPosLiveMean: round(r.run.meanLiveBodyChars, 1),
      candAllTargetPct: cell(r.cand.counter, "allTarget").pct,
      eqPosAllTargetPct: cell(r.run.counter, "allTarget").pct,
      candMinusEqPosAllTargetPp: cell(r.cand.counter, "allTarget").checks ? round((r.cand.counter.allTarget.hits - r.run.counter.allTarget.hits) / r.cand.counter.allTarget.checks * 100, 2) : null,
    }))

    console.log(
      JSON.stringify(
        {
          label: "EXPLORATORY CONTEXT ONLY — cannot alter pre-registered GO verdict (4c87e6b)",
          parityVerifiedAgainstFrozenCandidateCounts: true,
          maxCurveVsDirectSimErrorChars: round(maxCurveErr, 6),
          candidateMeanLiveBodyCharsPooled: round(candPooledLive, 1),
          globalEqualK: { K: gEq.K, targetPooledLiveBodyChars: round(candPooledLive, 2), matchedCurveLiveBodyChars: gEq.curveMean, absDiffChars: gEq.absMeanLiveBodyCharDiff },
          perSessionKS: { min: ksArr[0], p50: ksArr[Math.floor(ksArr.length / 2)], max: ksArr[ksArr.length - 1], all: ksArr },
          pos60TotalTripSteps: per.reduce((a, x) => a + x.pos60.trips, 0),
          totalSteps,
          arms,
          deltasVsCandidate,
          perSessionVsPerSessionEq,
        },
        null,
        2,
      ),
    )
  } finally {
    db.close()
  }
}

main()

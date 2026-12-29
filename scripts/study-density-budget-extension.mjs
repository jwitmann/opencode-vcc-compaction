#!/usr/bin/env node
/**
 * Mechanical harness for the BLIND pre-registered offline snapshot payload
 * retention study (`densityBudgetExtend`).
 *
 * Blindness & anti-gate-fitting provenance:
 * - Policy (`policyJs`), `params`, selection constants, thresholds, and bootstrap
 *   parameters live ONLY in `docs/research/blind-prereg-density-budget-extension.json`,
 *   produced by fresh isolated subagent `blind-prereg` which had no access to prior
 *   Phase 2 results, verdict docs, study scripts, git history, or the SQLite DB.
 * - This script loads `policyJs` from that JSON (`new Function`) and reads all
 *   gate/selection/bootstrap constants from the same object — zero duplicate
 *   policy copy and zero threshold transcription drift.
 * - `--select-only` runs ONLY DB session selection/eligibility (zero message replay,
 *   demand generation, or policy calls). Full simulation REFUSES to run while
 *   `FROZEN_SELECTED_HASH16` is null. Exact selected hashes + pre-reg commit must be
 *   committed before any full simulation.
 * - Local DB strictly read-only (`readOnly`, `query_only = ON`, `temp_store = MEMORY`).
 *   Canonical stdout JSON contains aggregate counts, opaque session hash16 prefixes
 *   (never raw session IDs or message text), and policy CPU timing goes to stderr ONLY
 *   so repeated runs `cmp` byte-identically.
 */

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { ageSnapshotPayloads, cleanMessage, snapshotWriteBytes } from "../snapshot.mjs"

const SPEC_PATH_URL = new URL("../docs/research/blind-prereg-density-budget-extension.json", import.meta.url)
const SPEC_RAW = readFileSync(SPEC_PATH_URL, "utf8")
const SPEC = JSON.parse(SPEC_RAW)
const SPEC_SHA256 = createHash("sha256").update(SPEC_RAW).digest("hex")

// Executed directly from blind spec JSON — verbatim source, single source of truth.
const selectStored = new Function(`${SPEC.policyJs}\nreturn selectStored;`)()
const PARAMS = Object.freeze({ ...SPEC.params, toolWeights: Object.freeze({ ...SPEC.params.toolWeights }) })

// Populated from `--select-only` BEFORE the pre-reg commit; full mode refuses to run while null.
const FROZEN_SELECTED_HASH16 = [
  "144799a049c5574c",
  "aeab8750c1e858e0",
  "e01dcf8f2b589ba3",
  "4d6378aa36a1deeb",
  "abebb717ec3041ea",
  "232fc67b892ddbd9",
  "5b81d3fc683d257c",
  "10cb43bc5e1ec459",
  "6d720f3f36c83fbe",
  "e5f9393f47191249",
  "b9cadd192c22f407",
  "2a1ad3749f0d16be",
  "243735c74ede5f1f",
  "e4f264cca00e050c",
  "1d34c21e8272c3b5",
  "1af79936d4efda45",
  "bca69e9b0b76c941",
  "d73a80c7020fb860",
  "34df565c0c9c25ac",
  "f3dfdff8e99ee63c",
  "796667fb18ea2e8d",
  "a58e11de1de2121b",
  "7c41f33dbbaec450",
  "2c03217e698b170c",
]

const DB_PATH = `${process.env.HOME}/.local/share/opencode/opencode.db`
const MAX_MESSAGES = 500
const TRIPWIRE_CHARS = SPEC.params.tripwireEnvelopeChars
const KNOWN_TOOL_SPLIT = ["bash", "read", "grep", "edit", "write", "glob"]

if (TRIPWIRE_CHARS !== 1000000) throw new Error("spec tripwireEnvelopeChars must be 1000000")

function sha256Hex(s) {
  return createHash("sha256").update(s, "utf8").digest("hex")
}

function hash16(sessionId) {
  return sha256Hex(sessionId).slice(0, 16)
}

function round(x, digits = 4) {
  const f = 10 ** digits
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

function openReadOnlyDb() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true })
  db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY;")
  return db
}

// Selection only: no message text loaded, no demand or policy code touched.
function selectSessions(db) {
  const { partHighWater, scanPartRows, nSessions, selectionSalt, excludedSha256Prefixes } = SPEC.selection
  const exSet = new Set(excludedSha256Prefixes)
  const anchorRow = db
    .prepare("SELECT rowid FROM part WHERE rowid <= ? ORDER BY rowid DESC LIMIT 1 OFFSET ?")
    .get(partHighWater, scanPartRows - 1)
  const scanLo = anchorRow ? Number(anchorRow.rowid) : 0

  const sessionIds = new Set()
  let lo = scanLo
  while (lo <= partHighWater) {
    const hi = lo + 99999
    const rows = db
      .prepare("SELECT DISTINCT session_id AS sid FROM part WHERE rowid >= ? AND rowid <= ? AND rowid <= ?")
      .all(lo, hi, partHighWater)
    for (const r of rows) sessionIds.add(String(r.sid))
    lo = hi + 1
  }

  const countStmt = db.prepare(
    "SELECT COUNT(*) AS c FROM part WHERE session_id = ? AND rowid <= ? AND json_extract(data, '$.type') = 'tool'",
  )
  const eligible = []
  let inScan = 0
  for (const sid of [...sessionIds].sort()) {
    inScan += 1
    const h16 = hash16(sid)
    if (exSet.has(h16)) continue
    const totalToolParts = Number(countStmt.get(sid, partHighWater).c)
    if (totalToolParts < 200) continue
    if (SPEC.selection.minBashToolParts > 0) {
      const bashParts = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM part WHERE session_id = ? AND rowid <= ? AND json_extract(data, '$.type') = 'tool' AND json_extract(data, '$.tool') = 'bash'",
          )
          .get(sid, partHighWater).c,
      )
      if (bashParts < SPEC.selection.minBashToolParts) continue
    }
    eligible.push({ sessionId: sid, totalToolParts, sortHex: sha256Hex(`${sid}|${selectionSalt}`) })
  }
  eligible.sort((a, b) => {
    if (a.sortHex !== b.sortHex) return a.sortHex < b.sortHex ? -1 : 1
    return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0
  })
  const selected = eligible.slice(0, Math.min(nSessions, eligible.length))
  return {
    scanLo,
    scanHighWater: partHighWater,
    candidateSessionsInScan: inScan,
    eligibleSessions: eligible.length,
    selectedCount: selected.length,
    selected,
  }
}

function buildCleanedSession(sessionId, db) {
  const { partHighWater, msgHighWater } = SPEC.selection
  const msgRows = db
    .prepare(
      "SELECT rowid AS mrid, id AS mid, time_created AS tc, data FROM message WHERE session_id = ? AND rowid <= ? ORDER BY time_created ASC, rowid ASC",
    )
    .all(sessionId, msgHighWater)
  const partRows = db
    .prepare("SELECT rowid AS prid, message_id AS mid, data FROM part WHERE session_id = ? AND rowid <= ? ORDER BY rowid ASC")
    .all(sessionId, partHighWater)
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
    const role = m.role === "user" ? "user" : "assistant"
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
        content.push({
          type: "tool-call",
          id: `c-${pr.prid}`,
          name: d.tool || "unknown",
          input: d.state.input,
        })
        content.push({
          type: "tool-result",
          id: d.callID || `t-${pr.prid}`,
          name: d.tool || "unknown",
          result: { type: "text", value: d.state.output },
        })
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
  return cleaned
}

function partLive(p) {
  return (
    p !== null &&
    p !== undefined &&
    p.type === "tool-result" &&
    p.aged !== true &&
    p.result !== null &&
    typeof p.result.value === "string"
  )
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
    const tmp = pool[k]
    pool[k] = pool[j]
    pool[j] = tmp
  }
  const out = pool.slice(0, m)
  out.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  return out
}

function buildDemands(messages, sessionId) {
  const g = SPEC.demandSpec.groups
  const N = messages.length
  const demands = []

  // 1. userTurnTarget
  const utPool = []
  for (let u = 0; u < N; u += 1) {
    const m = messages[u]
    if (m.role !== "user") continue
    const isAnchor = m.content.some((p) => p && p.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)
    if (!isAnchor) continue
    for (let t = Math.max(0, u - 360); t <= u - 20; t += 1) {
      const content = messages[t].content
      for (let pi = 0; pi < content.length; pi += 1) {
        const part = content[pi]
        if (!targetPartEligible(part, false)) continue
        utPool.push({
          group: "userTurnTarget",
          atIndex: u,
          vccSeq: messages[t].vccSeq,
          partIndex: pi,
          expectedBody: part.result.value,
          targetTool: String(part.name),
          lag: u - t,
          band: null,
        })
      }
    }
  }
  demands.push(...samplePool(utPool, g.userTurnTarget.cap, makeLcg(seedForTag(sessionId, g.userTurnTarget.groupTag))))

  // 2. lagCohortTarget (3 independent bands, no cross-band reallocation)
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
          pool.push({
            group: "lagCohortTarget",
            atIndex: i,
            vccSeq: messages[t].vccSeq,
            partIndex: pi,
            expectedBody: part.result.value,
            targetTool: String(part.name),
            lag: L,
            band: band.bandName,
          })
        }
      }
    }
    lagAll.push(...samplePool(pool, band.maxChecks, makeLcg(seedForTag(sessionId, band.groupTagForSeed))))
  }
  lagAll.sort((a, b) => a.atIndex - b.atIndex || a.vccSeq - b.vccSeq || a.partIndex - b.partIndex)
  demands.push(...lagAll)

  // 3. readControl
  const rdPool = []
  for (let i = 0; i < N; i += 1) {
    for (let t = Math.max(0, i - 300); t <= i - 20; t += 1) {
      const content = messages[t].content
      for (let pi = 0; pi < content.length; pi += 1) {
        const part = content[pi]
        if (!targetPartEligible(part, true)) continue
        rdPool.push({
          group: "readControl",
          atIndex: i,
          vccSeq: messages[t].vccSeq,
          partIndex: pi,
          expectedBody: part.result.value,
          targetTool: String(part.name),
          lag: i - t,
          band: null,
        })
      }
    }
  }
  demands.push(...samplePool(rdPool, g.readControl.cap, makeLcg(seedForTag(sessionId, g.readControl.groupTag))))

  const demandAt = Array.from({ length: N }, () => [])
  for (const d of demands) demandAt[d.atIndex].push(d)
  return { demands, demandAt }
}

function groupKeysForDemand(d) {
  const keys = []
  if (d.group === "userTurnTarget") {
    keys.push("userTurnTarget", "allTarget")
  } else if (d.group === "lagCohortTarget") {
    keys.push("lagCohortTarget", `band:${d.band}`, "allTarget")
  } else if (d.group === "readControl") {
    keys.push("readControl")
  }
  if (d.group === "userTurnTarget" || d.group === "lagCohortTarget") {
    const t = KNOWN_TOOL_SPLIT.includes(d.targetTool) ? d.targetTool : "other"
    keys.push(`allTool:${t}`)
  }
  return keys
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

function scoreDemandsAtStep(stored, listAtI, hitsMap) {
  for (const d of listAtI) {
    const row = findRowBySeq(stored, d.vccSeq)
    const p = row ? row.content[d.partIndex] : undefined
    const ok = partLive(p) && p.result.value === d.expectedBody
    if (ok) {
      for (const k of groupKeysForDemand(d)) hitsMap.set(k, (hitsMap.get(k) ?? 0) + 1)
    }
  }
}

function cellStats(hits, checks) {
  return { hits, checks, pct: checks > 0 ? round((hits / checks) * 100, 2) : null }
}

function addHitCounts(targetMap, d) {
  for (const k of groupKeysForDemand(d)) targetMap.set(k, (targetMap.get(k) ?? 0) + 1)
}

function runSessionSimulation(messages, demands, demandAt, sessionLabel, firstViolations) {
  const N = messages.length
  const checksMap = new Map()
  for (const d of demands) addHitCounts(checksMap, d)
  const hitsCand = new Map()
  const hitsPos60 = new Map()
  const hitsPos100 = new Map()

  const everAged = new Set()
  let seCand = 0
  let sePos60 = 0
  let sePos100 = 0
  let tripCand = 0
  let tripPos60 = 0
  let tripPos100 = 0
  let liveBodySumCand = 0
  let liveBodySumPos60 = 0
  let invariantViolations = 0
  const policyMs = []

  const bump = (code) => {
    invariantViolations += 1
    if (firstViolations.length < 50) firstViolations.push(`${sessionLabel} ${code}`)
  }

  const checkOut = (out, label, isFinal) => {
    if (!Array.isArray(out) || out.length !== currentBaseList.length) {
      bump(`${label}:shapeLength`)
    }
    for (let r = 0; r < currentBaseList.length; r += 1) {
      const brow = currentBaseList[r]
      const row = Array.isArray(out) ? out[r] : undefined
      const rowOk =
        row !== null &&
        typeof row === "object" &&
        row.vccSeq === brow.vccSeq &&
        row.id === brow.id &&
        row.role === brow.role &&
        Array.isArray(row.content) &&
        row.content.length === brow.content.length
      if (!rowOk) {
        bump(`${label}:rowIdentity@${r}`)
        continue
      }
      for (let pi = 0; pi < brow.content.length; pi += 1) {
        const bp = brow.content[pi]
        const q = row.content[pi]
        if (bp.type !== "tool-result") {
          if (!q || q.type !== bp.type || JSON.stringify(q) !== JSON.stringify(bp)) bump(`${label}:nonTool@${r}.${pi}`)
        } else {
          const qOkShape = q && q.type === "tool-result" && q.id === bp.id && q.name === bp.name
          const qOkState =
            qOkShape &&
            ((partLive(q) && JSON.stringify(q.result) === JSON.stringify(bp.result)) || (q.aged === true && q.result === null))
          if (!qOkState) bump(`${label}:toolPart@${r}.${pi}`)
          const key = `${brow.vccSeq}:${pi}`
          if (everAged.has(key) && (partLive(q) || !q || q.result !== null)) bump(`${label}:monotonic@${r}.${pi}`)
          if (
            isFinal &&
            partLive(currentPos60[r]?.content?.[pi]) &&
            !(partLive(q) && q.result.value === bp.result.value)
          ) {
            bump(`${label}:pos60Superset@${r}.${pi}`)
          }
        }
      }
    }
  }

  // Helpers assigned per step so checkOut closure references exact current step's baseList/pos60.
  let currentBaseList = []
  let currentPos60 = []

  for (let i = 0; i < N; i += 1) {
    const baseList = messages.slice(Math.max(0, i + 1 - MAX_MESSAGES), i + 1)
    currentBaseList = baseList
    const pos60Stored = ageSnapshotPayloads(baseList, 60)
    currentPos60 = pos60Stored
    const pos100Stored = ageSnapshotPayloads(baseList, 100)

    const t0 = performance.now()
    const rawCandidate = selectStored({
      stepIndex: i,
      totalMessages: N,
      baseList,
      pos60Stored,
      everAged,
      params: PARAMS,
    })
    policyMs.push(performance.now() - t0)

    checkOut(rawCandidate, "raw", false)

    // Harness monotonicity post-pass (immutable; never mutates rawCandidate or pos60Stored).
    const rawArr = Array.isArray(rawCandidate) ? rawCandidate : []
    const finalStored = baseList.map((brow, r) => {
      const rawRow = rawArr[r]
      const srcRow = rawRow !== null && typeof rawRow === "object" ? rawRow : pos60Stored[r]
      const srcContent = Array.isArray(srcRow.content) ? srcRow.content : []
      const content = brow.content.map((bp, pi) => {
        if (bp.type !== "tool-result") return srcContent[pi]
        const key = `${brow.vccSeq}:${pi}`
        const rawQ = srcContent[pi]
        if (everAged.has(key) || !rawQ || rawQ.type !== "tool-result") {
          return { type: "tool-result", id: bp.id, name: bp.name, aged: true, result: null }
        }
        return rawQ
      })
      return { ...srcRow, content }
    })

    checkOut(finalStored, "final", true)

    scoreDemandsAtStep(finalStored, demandAt[i], hitsCand)
    scoreDemandsAtStep(pos60Stored, demandAt[i], hitsPos60)
    scoreDemandsAtStep(pos100Stored, demandAt[i], hitsPos100)

    const eC = snapshotWriteBytes({ version: 2, messages: finalStored })
    const e60 = snapshotWriteBytes({ version: 2, messages: pos60Stored })
    const e100 = snapshotWriteBytes({ version: 2, messages: pos100Stored })
    seCand += eC
    sePos60 += e60
    sePos100 += e100
    if (eC > TRIPWIRE_CHARS) tripCand += 1
    if (e60 > TRIPWIRE_CHARS) tripPos60 += 1
    if (e100 > TRIPWIRE_CHARS) tripPos100 += 1

    for (let r = 0; r < finalStored.length; r += 1) {
      const brow = baseList[r]
      const frow = finalStored[r]
      for (let pi = 0; pi < brow.content.length; pi += 1) {
        const bp = brow.content[pi]
        if (bp.type !== "tool-result") continue
        const fp = Array.isArray(frow.content) ? frow.content[pi] : undefined
        if (!partLive(fp)) everAged.add(`${brow.vccSeq}:${pi}`)
      }
    }
    for (const m of finalStored) for (const p of m.content) if (partLive(p)) liveBodySumCand += p.result.value.length
    for (const m of pos60Stored) for (const p of m.content) if (partLive(p)) liveBodySumPos60 += p.result.value.length
  }

  const hCand = (k) => hitsCand.get(k) ?? 0
  const h60 = (k) => hitsPos60.get(k) ?? 0
  const h100 = (k) => hitsPos100.get(k) ?? 0
  const ck = (k) => checksMap.get(k) ?? 0

  const packArm = (h) => ({
    userTurnTarget: cellStats(h("userTurnTarget"), ck("userTurnTarget")),
    lagCohortTarget: cellStats(h("lagCohortTarget"), ck("lagCohortTarget")),
    bands: {
      "60-119": cellStats(h("band:60-119"), ck("band:60-119")),
      "120-239": cellStats(h("band:120-239"), ck("band:120-239")),
      "240-420": cellStats(h("band:240-420"), ck("band:240-420")),
    },
    allTarget: cellStats(h("allTarget"), ck("allTarget")),
    readControl: cellStats(h("readControl"), ck("readControl")),
    allTargetByTool: Object.fromEntries(KNOWN_TOOL_SPLIT.map((t) => [t, cellStats(h(`allTool:${t}`), ck(`allTool:${t}`))]).concat([["other", cellStats(h("allTool:other"), ck("allTool:other"))]])),
  })

  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0)
  const timing = { meanMs: round(mean(policyMs), 4), maxMs: round(Math.max(0, ...policyMs), 4) }

  return {
    nSteps: N,
    seCand,
    sePos60,
    sePos100,
    tripCand,
    tripPos60,
    tripPos100,
    liveMeanCand: N > 0 ? round(liveBodySumCand / N, 1) : 0,
    liveMeanPos60: N > 0 ? round(liveBodySumPos60 / N, 1) : 0,
    hitsCand: Object.fromEntries(hitsCand),
    hitsPos60: Object.fromEntries(hitsPos60),
    hitsPos100: Object.fromEntries(hitsPos100),
    checksMap: Object.fromEntries(checksMap),
    summary: {
      candidate: packArm(hCand),
      pos60: packArm(h60),
      pos100: packArm(h100),
    },
    invariantViolations,
    _timing: timing,
  }
}

function runBootstrap(allTargetDeltas) {
  const b = SPEC.bootstrap
  const d = allTargetDeltas.filter((x) => x.checks > 0).map((x) => 100 * (x.hitsCand - x.hitsPos60) / x.checks)
  const M = d.length
  if (M === 0) return { M, omitted: allTargetDeltas.length - M, lowerBoundPp: null, pass: false }
  const { iterations, seed } = b
  let bstate = seed >>> 0
  const means = []
  for (let it = 0; it < iterations; it += 1) {
    let sum = 0
    for (let k = 0; k < M; k += 1) {
      bstate = (Math.imul(bstate, 1664525) + 1013904223) >>> 0
      const u = bstate / 4294967296
      let j = Math.floor(u * M)
      if (j >= M) j = M - 1
      sum += d[j]
    }
    means.push(sum / M)
  }
  means.sort((a, b2) => a - b2)
  const lowerBound = means[Math.floor(0.025 * iterations)]
  return {
    M,
    omitted: allTargetDeltas.length - M,
    lowerBoundPp: round(lowerBound, 6),
    iterations,
    seed,
    index: Math.floor(0.025 * iterations),
    pass: lowerBound > SPEC.passGates.bootstrapThresholdExclusivePp,
  }
}

function evaluatePooled(sessionsSim) {
  const pg = SPEC.passGates
  const groupSpecs = [
    ["userTurnTarget", (s, arm) => s.summary[arm].userTurnTarget],
    ["lagCohortTarget", (s, arm) => s.summary[arm].lagCohortTarget],
    ["band:60-119", (s, arm) => s.summary[arm].bands["60-119"]],
    ["band:120-239", (s, arm) => s.summary[arm].bands["120-239"]],
    ["band:240-420", (s, arm) => s.summary[arm].bands["240-420"]],
    ["allTarget", (s, arm) => s.summary[arm].allTarget],
    ["readControl", (s, arm) => s.summary[arm].readControl],
  ]
  const pooled = {}
  for (const [gname, get] of groupSpecs) {
    let hC = 0
    let h60 = 0
    let h100 = 0
    let c = 0
    let nullCovSessions = 0
    for (const s of sessionsSim) {
      hC += get(s, "candidate").hits
      h60 += get(s, "pos60").hits
      h100 += get(s, "pos100").hits
      c += get(s, "candidate").checks
      if (get(s, "candidate").checks === 0) nullCovSessions += 1
    }
    const deltaC60 = c > 0 ? (hC - h60) / c * 100 : null
    pooled[gname] = {
      candidate: cellStats(hC, c),
      pos60: cellStats(h60, c),
      pos100: cellStats(h100, c),
      deltaCandVsPos60Pp: deltaC60 === null ? null : round(deltaC60, 4),
      deltaPos100VsPos60Pp: c > 0 ? round((h100 - h60) / c * 100, 4) : null,
      nullCoverageSessionCount: nullCovSessions,
    }
  }
  // Informational targetTool split within allTarget (pooled)
  const byToolPooled = {}
  for (const t of [...KNOWN_TOOL_SPLIT, "other"]) {
    const k = `allTool:${t}`
    let hC = 0
    let h60 = 0
    let c = 0
    for (const s of sessionsSim) {
      hC += s.hitsCand[k] ?? 0
      h60 += s.hitsPos60[k] ?? 0
      c += s.checksMap[k] ?? 0
    }
    byToolPooled[t] = { candidate: cellStats(hC, c), pos60: cellStats(h60, c), deltaCandVsPos60Pp: c ? round((hC - h60) / c * 100, 4) : null }
  }

  // Exact integer gates
  const allC = pooled.allTarget.candidate.hits
  const all60 = pooled.allTarget.pos60.hits
  const allChecks = pooled.allTarget.candidate.checks
  const targetPass = allChecks > 0 && 100 * (allC - all60) >= pg.targetThresholdPp * allChecks

  const boot = runBootstrap(sessionsSim.map((s) => ({ checks: s.summary.candidate.allTarget.checks, hitsCand: s.summary.candidate.allTarget.hits, hitsPos60: s.summary.pos60.allTarget.hits })))

  const rdC = pooled.readControl.candidate.hits
  const rd60 = pooled.readControl.pos60.hits
  const rdChecks = pooled.readControl.candidate.checks
  const readPass = rdChecks > 0 && rdC >= rd60

  let ratioOk = true
  let extraCharsOk = true
  let tripExcessOk = true
  const ratioViolations = []
  for (let i = 0; i < sessionsSim.length; i += 1) {
    const s = sessionsSim[i]
    if (!(s.sePos60 > 0 && s.seCand * 5 <= s.sePos60 * 6)) {
      ratioOk = false
      ratioViolations.push(i)
    }
    if (!(s.seCand - s.sePos60 <= pg.maxPerSessionMeanExtraEnvelopeChars * s.nSteps)) extraCharsOk = false
    if (!(s.tripCand <= s.tripPos60)) tripExcessOk = false
  }
  const totalInvariantViolations = sessionsSim.reduce((a, s) => a + s.invariantViolations, 0)
  const invPass = totalInvariantViolations === pg.maxInvariantViolations
  const countPass = sessionsSim.length >= pg.minSessionCount

  const gates = {
    targetCoverageGate: { pass: targetPass, deltaPpExactScaled: 100 * (allC - all60), minScaled: pg.targetThresholdPp * allChecks, checks: allChecks, pctCand: pooled.allTarget.candidate.pct, pctPos60: pooled.allTarget.pos60.pct, deltaPp: round(allChecks ? (allC - all60) / allChecks * 100 : 0, 4) },
    bootstrapGate: { ...boot, pass: boot.pass },
    readControlNonRegressionGate: { pass: readPass, hitsCand: rdC, hitsPos60: rd60, checks: rdChecks },
    envelopeRatioGate: { pass: ratioOk, failingSessionIndices: ratioViolations, maxRatioPerSession: 1.2 },
    envelopeExtraCharsGate: { pass: extraCharsOk, maxPerSessionMeanExtraEnvelopeChars: pg.maxPerSessionMeanExtraEnvelopeChars },
    envelopeTripwireExcessGate: { pass: tripExcessOk },
    invariantGate: { pass: invPass, totalViolations: totalInvariantViolations },
    sessionCountGate: { pass: countPass, sessionCount: sessionsSim.length, minRequired: pg.minSessionCount },
  }
  const overallPass = Object.values(gates).every((g) => g.pass === true)

  return {
    pooled,
    allTargetByTool: byToolPooled,
    gates,
    overallVerdict: overallPass ? "GO" : "NO_GO",
    failedGates: Object.entries(gates).filter(([, g]) => !g.pass).map(([k]) => k),
  }
}

function main() {
  const args = process.argv.slice(2)
  const selectOnly = args.includes("--select-only")
  const started = performance.now()
  const db = openReadOnlyDb()
  try {
    const sel = selectSessions(db)
    if (selectOnly) {
      console.log(
        JSON.stringify(
          {
            mode: "select-only",
            specSha256: SPEC_SHA256,
            selection: {
              partHighWater: SPEC.selection.partHighWater,
              msgHighWater: SPEC.selection.msgHighWater,
              scanPartRows: SPEC.selection.scanPartRows,
              nSessions: SPEC.selection.nSessions,
              selectionSalt: SPEC.selection.selectionSalt,
            },
            scanLo: sel.scanLo,
            candidateSessionsInScan: sel.candidateSessionsInScan,
            eligibleSessions: sel.eligibleSessions,
            selectedCount: sel.selectedCount,
            selectedHash16: sel.selected.map((s) => hash16(s.sessionId)),
            selectedDetail: sel.selected.map((s, i) => ({ order: i, hash16: hash16(s.sessionId), sortHexPrefix: s.sortHex.slice(0, 12), totalToolParts: s.totalToolParts })),
          },
          null,
          2,
        ),
      )
      return
    }

    if (!Array.isArray(FROZEN_SELECTED_HASH16) || FROZEN_SELECTED_HASH16.length === 0) {
      throw new Error("FROZEN_SELECTED_HASH16 is not populated — refusing full simulation before pre-registration freeze")
    }
    const gotHashes = sel.selected.map((s) => hash16(s.sessionId))
    if (JSON.stringify(gotHashes) !== JSON.stringify(FROZEN_SELECTED_HASH16)) {
      throw new Error("Selected session hash16 list differs from frozen pre-registered FROZEN_SELECTED_HASH16")
    }

    const firstViolations = []
    const sessionsSim = []
    const sessionMeta = []
    sel.selected.forEach((s, idx) => {
      const label = `S${String(idx).padStart(2, "0")}`
      const cleaned = buildCleanedSession(s.sessionId, db)
      const { demands, demandAt } = buildDemands(cleaned, s.sessionId)
      const sim = runSessionSimulation(cleaned, demands, demandAt, label, firstViolations)
      sessionsSim.push(sim)
      sessionMeta.push({ label, hash16: hash16(s.sessionId), totalToolParts: s.totalToolParts, nMessages: cleaned.length, demandEvents: demands.length })
    })

    const pooledResult = evaluatePooled(sessionsSim)
    const out = {
      study: SPEC.studyTitle,
      policyName: SPEC.policyName,
      specSha256: SPEC_SHA256,
      specFile: "docs/research/blind-prereg-density-budget-extension.json",
      frozenSelectedHash16: FROZEN_SELECTED_HASH16,
      corpusSelection: {
        partHighWater: SPEC.selection.partHighWater,
        msgHighWater: SPEC.selection.msgHighWater,
        scanPartRows: SPEC.selection.scanPartRows,
        scanLo: sel.scanLo,
        candidateSessionsInScan: sel.candidateSessionsInScan,
        eligibleSessions: sel.eligibleSessions,
        selectedCount: sel.selectedCount,
        selectionSalt: SPEC.selection.selectionSalt,
        excludedPriorSessionCount: SPEC.selection.excludedSha256Prefixes.length,
      },
      firstInvariantViolationsMax50: firstViolations,
      sessionMeta,
      perSession: sessionsSim.map((s, i) => ({
        label: sessionMeta[i].label,
        hash16: sessionMeta[i].hash16,
        nMessages: s.nSteps,
        summary: s.summary,
        envelope: {
          sumCand: s.seCand,
          sumPos60: s.sePos60,
          sumPos100: s.sePos100,
          meanCand: round(s.seCand / s.nSteps, 1),
          meanPos60: round(s.sePos60 / s.nSteps, 1),
          meanRatioVsPos60: round(s.seCand / s.sePos60, 6),
          meanExtraCharsVsPos60: round((s.seCand - s.sePos60) / s.nSteps, 1),
          tripStepsCand: s.tripCand,
          tripStepsPos60: s.tripPos60,
          tripStepsPos100: s.tripPos100,
          meanLiveBodyCharsCand: s.liveMeanCand,
          meanLiveBodyCharsPos60: s.liveMeanPos60,
        },
        allTargetPairedDeltaPp:
          s.summary.candidate.allTarget.checks > 0
            ? round(100 * (s.summary.candidate.allTarget.hits - s.summary.pos60.allTarget.hits) / s.summary.candidate.allTarget.checks, 4)
            : null,
        invariantViolations: s.invariantViolations,
      })),
      ...pooledResult,
    }

    console.log(JSON.stringify(out, null, 2))
    const overallMeanPolicyMs = sessionsSim.reduce((a, s) => a + s._timing.meanMs, 0) / Math.max(1, sessionsSim.length)
    const maxPolicyMs = Math.max(0, ...sessionsSim.map((s) => s._timing.maxMs))
    process.stderr.write(
      `[policy timing — non-deterministic stderr only] per-session mean avg: ${overallMeanPolicyMs.toFixed(4)} ms, worst per-session max: ${maxPolicyMs.toFixed(4)} ms; sessions: ${sessionsSim.map((s) => s._timing.meanMs).join(",")}\n[wall seconds: ${((performance.now() - started) / 1000).toFixed(2)}]\n`,
    )
  } finally {
    db.close()
  }
}

main()

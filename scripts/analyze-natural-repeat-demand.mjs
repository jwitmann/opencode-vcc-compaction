#!/usr/bin/env node
/**
 * Exploratory natural-repeat-demand replay over real local OpenCode sessions
 * (READ-ONLY DB, aggregate-only output — never prints message text or file paths).
 *
 * Oracle: whenever the real trajectory invokes a tool with an EXACT prior
 * `(tool, input)` signature 20..360 message rows earlier, ask whether the PRIOR
 * tool-result body is still live/byte-equal in the snapshot at the repeat step.
 * Evaluates production `pos-60` (and context `pos-100`) vs the verbatim blind
 * `densityBudgetExtend` policy loaded directly from the committed spec JSON.
 *
 * No model calls, no network, no config changes. Output deterministic JSON.
 */
import { DatabaseSync } from "node:sqlite"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { ageSnapshotPayloads, snapshotWriteBytes } from "../snapshot.mjs"

const MAX_MESSAGES = 500
const DB_PATH = "/home/jerome/.local/share/opencode/opencode.db"
const SEED_TAG = "natural-repeat-demand-v1"
const N_SESSIONS = Number(process.env.N_SESSIONS || 40)

const spec = JSON.parse(readFileSync(new URL("../docs/research/blind-prereg-density-budget-extension.json", import.meta.url), "utf8"))
const selectStored = new Function(`return (${spec.policyJs})`)()
const params = spec.params
const partLive = (p) => Boolean(p && p.type === "tool-result" && p.aged !== true && p.result !== null && typeof p.result.value === "string")

const sha = (s) => createHash("sha256").update(String(s)).digest("hex")
const db = new DatabaseSync(DB_PATH, { readOnly: true })
db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY;")
const maxR = db.prepare("SELECT max(rowid) AS m FROM part").get().m
const lo = Math.max(1, maxR - 500000)
const cnt = new Map()
for (const r of db.prepare("SELECT session_id AS sid, json_extract(data,'$.type') AS ty FROM part WHERE rowid >= ?").iterate(lo)) {
  if (r.ty === "tool") cnt.set(r.sid, (cnt.get(r.sid) || 0) + 1)
}
const sessions = [...cnt.entries()]
  .filter(([, n]) => n >= 150)
  .map(([sid]) => sid)
  .sort((a, b) => sha(`${a}|${SEED_TAG}`).localeCompare(sha(`${b}|${SEED_TAG}`)))
  .slice(0, N_SESSIONS)

const partStmt = db.prepare("SELECT p.rowid AS rid, p.message_id AS mid, json_extract(p.data,'$.type') AS ty, json_extract(p.data,'$.tool') AS tool, json_extract(p.data,'$.state.status') AS st, json_extract(p.data,'$.state.output') AS outp, json_extract(p.data,'$.state.input') AS inp FROM part p WHERE p.session_id = ? ORDER BY p.rowid")
const msgStmt = db.prepare("SELECT id FROM message WHERE session_id = ? ORDER BY time_created, id")

const GROUPS = ["allRepeat", "bash", "read", "grep", "other", "lag:20-59", "lag:60-119", "lag:120-239", "lag:240-360"]
const ARMS = ["pos60", "cand", "pos100"]
const ctr = Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(GROUPS.map((g) => [g, [0, 0]]))]))
const add = (arm, g, ok) => { const e = ctr[arm][g]; e[1] += 1; if (ok) e[0] += 1 }

let crossCand = 0, crossPos60 = 0, parityChecks = 0, parityMismatches = 0
let sumEnvRatio = 0, sumExtraCharsMean = 0, sumUnagedCharsRatio = 0
let demandEventsTotal = 0, demandSessionsCovered = 0

for (const sid of sessions) {
  const msgs = msgStmt.all(sid)
  const msgIdxById = new Map(msgs.map((m, i) => [m.id, i]))
  const N = msgs.length
  const rows = msgs.map((m, i) => ({ id: m.id, role: "assistant", vccSeq: i + 1, content: [], _raw: [] }))
  for (const p of partStmt.all(sid)) {
    if (p.ty !== "tool" || p.st !== "completed" || !p.tool || typeof p.outp !== "string") continue
    const mi = msgIdxById.get(p.mid)
    if (mi === undefined || !rows[mi]) continue
    const pi = rows[mi].content.length
    rows[mi].content.push({ type: "tool-result", id: `${p.rid}-${pi}`, name: p.tool, result: { type: "text", value: p.outp } })
    rows[mi]._raw.push({ pi, tool: p.tool, inp: p.inp || "" })
  }

  const demandsAt = new Map()
  const seenSig = new Map()
  for (let mi = 0; mi < N; mi += 1) {
    for (const it of rows[mi]._raw) {
      const sig = `${it.tool}|${it.inp}`
      const prev = seenSig.get(sig)
      if (prev !== undefined) {
        const lag = mi - prev.mi
        if (lag >= 20 && lag <= 360) {
          const d = { prevIdx: prev.g, pi: prev.pi, tool: it.tool, lag }
          if (!demandsAt.has(mi)) demandsAt.set(mi, [])
          demandsAt.get(mi).push(d)
        }
      }
      seenSig.set(sig, { mi, g: mi, pi: it.pi })
    }
    rows[mi].role = rows[mi].content.length > 0 ? "tool" : "assistant"
    delete rows[mi]._raw
  }

  // Precompute fully-aged row variant once per row (exact per ageSnapshotPayloads semantics)
  const agedVariant = rows.map((r) => ageSnapshotPayloads([r], 0)[0])
  const makeWindowAged = (endIdx, keep) => {
    const off = Math.max(0, endIdx + 1 - MAX_MESSAGES)
    const out = new Array(endIdx + 1 - off)
    for (let j = 0; j < out.length; j += 1) {
      const g = off + j
      out[j] = iInHorizon(g, endIdx, keep) ? rows[g] : agedVariant[g]
    }
    return out
  }
  const iInHorizon = (g, endIdx, keep) => endIdx - g < keep

  const everAged = new Set()
  const liveKeysByG = rows.map((r) => new Set(r.content.map((_, pi) => `${r.vccSeq}:${pi}`)))

  let sumE60 = 0, sumEC = 0, sumLive60 = 0, sumLiveC = 0, sampleCount = 0

  for (let i = 0; i < N; i += 1) {
    const off = Math.max(0, i + 1 - MAX_MESSAGES)
    const pos60 = makeWindowAged(i, 60)
    const pos100 = makeWindowAged(i, 100)
    const baseList = rows.slice(off, i + 1)
    if (i % 97 === 0) {
      parityChecks += 1
      const real60 = ageSnapshotPayloads(baseList, 60)
      if (JSON.stringify(real60) !== JSON.stringify(pos60)) parityMismatches += 1
    }

    const rawCand = selectStored({ stepIndex: i, totalMessages: N, baseList, pos60Stored: pos60, everAged, params })
    const cand = new Array(baseList.length)
    for (let r = 0; r < baseList.length; r += 1) {
      const g = off + r
      const brow = rows[g]
      const prevLive = liveKeysByG[g]
      const nextLive = new Set()
      const rawRow = Array.isArray(rawCand) && Array.isArray(rawCand[r]?.content) ? rawCand[r].content : pos60[r].content
      const content = new Array(brow.content.length)
      for (let pi = 0; pi < brow.content.length; pi += 1) {
        const bp = brow.content[pi]
        const key = `${brow.vccSeq}:${pi}`
        const q = rawRow[pi]
        const keep = !everAged.has(key) && partLive(q) && q.result.value === bp.result?.value
        if (keep) nextLive.add(key)
        content[pi] = keep ? bp : agedVariant[g].content[pi]
      }
      cand[r] = { ...pos60[r], content }
      liveKeysByG[g] = nextLive
      // Update global everAged only for keys that transitioned out of live
      for (const key of prevLive) if (!nextLive.has(key)) everAged.add(key)
    }

    // Demand scoring by direct array index (no Maps)
    const ds = demandsAt.get(i)
    if (ds) {
      for (const d of ds) {
        const rIdx = d.prevIdx - off
        const rowOk = rIdx >= 0 && rIdx < cand.length
        const bp = rows[d.prevIdx].content[d.pi]
        const okAt = (arr) => {
          if (!rowOk) return false
          const p = arr[rIdx]?.content?.[d.pi]
          return partLive(p) && p.result.value === bp.result.value
        }
        const hc = okAt(cand), h60 = okAt(pos60), h100 = okAt(pos100)
        const tag = d.tool === "bash" ? "bash" : d.tool === "read" ? "read" : d.tool === "grep" ? "grep" : "other"
        const lagTag = d.lag < 60 ? "lag:20-59" : d.lag < 120 ? "lag:60-119" : d.lag < 240 ? "lag:120-239" : "lag:240-360"
        demandEventsTotal += 1
        for (const g of ["allRepeat", tag, lagTag]) {
          add("cand", g, hc)
          add("pos60", g, h60)
          add("pos100", g, h100)
        }
      }
    }

    if (i % 10 === 0) {
      sampleCount += 1
      const e60 = snapshotWriteBytes({ version: 2, messages: pos60 })
      const ec = snapshotWriteBytes({ version: 2, messages: cand })
      sumE60 += e60; sumEC += ec
      if (e60 > 1000000) crossPos60 += 1
      if (ec > 1000000) crossCand += 1
      let l60 = 0, lc = 0
      for (let r = 0; r < cand.length; r += 1) {
        for (const p of cand[r].content) if (partLive(p)) lc += p.result.value.length
        for (const p of pos60[r].content) if (partLive(p)) l60 += p.result.value.length
      }
      sumLive60 += l60; sumLiveC += lc
    }
  }
  if (sampleCount > 0 && sumE60 > 0) {
    sumEnvRatio += sumEC / sumE60
    sumExtraCharsMean += (sumEC - sumE60) / sampleCount
    sumUnagedCharsRatio += sumLiveC / Math.max(1, sumLive60)
  }
  demandSessionsCovered += 1
}

db.close()
const fmt = (e) => `${(100 * e[0] / Math.max(1, e[1])).toFixed(2)}% (${e[0]}/${e[1]})`
console.log(JSON.stringify({
  parityChecks,
  parityMismatches,
  meanPerSessionEnvelopeRatioVsPos60: Number((sumEnvRatio / demandSessionsCovered).toFixed(4)),
  meanExtraEnvelopeCharsPerStep: Math.round(sumExtraCharsMean / demandSessionsCovered),
  meanLiveToolBodyCharsRatioVsPos60: Number((sumUnagedCharsRatio / demandSessionsCovered).toFixed(4)),
  demandEventsTotal,
  demandSessionsCovered,
  crossPos60Sampled: crossPos60,
  crossCandSampled: crossCand,
  arms: Object.fromEntries(ARMS.map((a) => [a, Object.fromEntries(GROUPS.map((g) => [g, fmt(ctr[a][g])]))])),
}, null, 2))

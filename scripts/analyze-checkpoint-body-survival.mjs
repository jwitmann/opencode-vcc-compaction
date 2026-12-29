#!/usr/bin/env node
/**
 * Offline read-only investigation: checkpoint budget/elision body survival by
 * checkpoint-cohort age (cuts since a tool body first entered a compiled prefix
 * rather than keep tail). Replays 24 hash-selected real sessions through the
 * exact production chain:
 *   retainSnapshotMessages -> compileCompaction(default cfg) -> nativeMessages
 * At each cut every tracked tool body (value length >= 24 chars) that has already
 * entered a compiled prefix (firstPrefixCut !== null, age = cut - firstPrefixCut)
 * is classified into disjoint full-body buckets:
 *   A_fullInline: full verbatim body string present in resident native window,
 *   B_snapshotOnly: not full inline, but unaged full body present in snapshot
 *                   (reachable via vcc_recall; spot-verified against recallFromSnapshot),
 *   C_unreachable: neither full inline nor unaged in snapshot.
 * Extra non-exclusive fields on C:
 *   headStillInCheckpoint (first 120 chars still present in checkpoint text),
 *   specificResultHandle (checkpoint contains `result <vccSeq>` reference),
 *   insideCapRangeSpan (vccSeq inside an explicit `[N tool/result entries elided: seqs A-B]` span).
 * Aggregate-only JSON stdout. Run: node scripts/analyze-checkpoint-body-survival.mjs
 */
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { buildConfig, compileCompaction } from "../adapter.mjs"
import { cleanMessage, recallFromSnapshot, retainSnapshotMessages } from "../snapshot.mjs"

const DB_PATH = process.env.OPENCODE_DB || `${process.env.HOME}/.local/share/opencode/opencode.db`
const PART_HW = 751382
const MSG_HW = 193723
const SESSIONS_TARGET = 24
const SALT = "checkpoint-body-survival-v1-2026-12-29"
const ROWS_PER_CUT = 40
const sha16 = (s) => createHash("sha256").update(String(s), "utf8").digest("hex").slice(0, 16)

const db = new DatabaseSync(DB_PATH, { readOnly: true })
db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY;")
const sessRows = db.prepare("SELECT id FROM session ORDER BY rowid DESC LIMIT 3000").all().map((r) => r.id)
const hashSorted = sessRows.map((id) => ({ id, h: sha16(`${id}|${SALT}`) })).sort((a, b) => a.h.localeCompare(b.h))

function loadRawMessages(sessionId) {
  const msgRows = db.prepare("SELECT id, data FROM message WHERE session_id = ? AND rowid <= ? ORDER BY time_created ASC, rowid ASC").all(sessionId, MSG_HW)
  const parts = db.prepare("SELECT message_id, rowid, data FROM part WHERE session_id = ? AND rowid <= ? ORDER BY rowid ASC").all(sessionId, PART_HW)
  const byMsg = new Map()
  for (const p of parts) {
    if (!byMsg.has(p.message_id)) byMsg.set(p.message_id, [])
    try { byMsg.get(p.message_id).push(JSON.parse(p.data)) } catch { /* skip malformed */ }
  }
  const out = []
  for (const mr of msgRows) {
    let d
    try { d = JSON.parse(mr.data) } catch { continue }
    if (d.role === "system") continue
    const pl = byMsg.get(mr.id) || []
    if (d.role === "user") {
      const texts = pl.filter((p) => p?.type === "text" && typeof p.text === "string" && p.text.length > 0).map((p) => ({ type: "text", text: p.text }))
      if (texts.length > 0) out.push({ id: mr.id, role: "user", content: texts })
    } else if (d.role === "assistant") {
      const toolCalls = [], results = [], other = []
      for (const p of pl) {
        if (p?.type === "tool" && typeof p.tool === "string") {
          const callID = typeof p.callID === "string" && p.callID ? p.callID : `${mr.id}-${toolCalls.length}`
          toolCalls.push({ type: "tool-call", id: callID, name: p.tool, ...(p.state?.input !== undefined ? { input: p.state.input } : {}) })
          if (p.state?.status === "completed" && typeof p.state.output === "string") {
            results.push({ id: `${mr.id}-res-${callID}`, role: "tool", content: [{ type: "tool-result", id: callID, name: p.tool, result: { type: "text", value: p.state.output } }] })
          }
        } else if (p?.type === "text" && typeof p.text === "string" && p.text.length > 0) {
          other.push({ type: "text", text: p.text })
        }
      }
      if (toolCalls.length > 0 || other.length > 0) out.push({ id: mr.id, role: "assistant", content: [...toolCalls, ...other] })
      for (const r of results) out.push(r)
    }
  }
  return out
}

if (!cleanMessage({ id: "s", role: "tool", content: [{ type: "tool-result", id: "c1", name: "bash", result: { type: "text", value: "hello" } }] })) {
  throw new Error("tool-result cleanPart shape mismatch")
}

const round = (v) => Math.round(v * 100) / 100
const pct = (num, den) => (den > 0 ? round((100 * num) / den) : 0)
const cliMaxTok = (() => { const i = process.argv.indexOf("--max-tokens"); return i >= 0 ? Number(process.argv[i + 1]) : 8192 })()
const cliExcTok = (() => { const i = process.argv.indexOf("--excerpt-tokens"); return i >= 0 ? Number(process.argv[i + 1]) : 256 })()
const cfg = buildConfig({ maxTokens: cliMaxTok, toolResultExcerptTokens: cliExcTok, toolErrorExcerptTokens: cliExcTok })
const bounds = { maxMessages: cfg.snapshotMaxMessages, fullPayloadMessages: cfg.snapshotFullPayloadMessages }
const metaOf = (s) => ({ nextSeq: s.nextSeq, nextCheckpointOrdinal: s.nextCheckpointOrdinal, lineage: s.lineage })

const cohorts = ["0", "1", "2", "3", "4-5", "6-11", "12+"]
const cohortOf = (age) => (age <= 3 ? String(age) : age <= 5 ? "4-5" : age <= 11 ? "6-11" : "12+")
const emptyCell = () => ({ n: 0, A: 0, B: 0, C: 0, C_headInCkpt: 0, C_specificHandle: 0, C_rangeSpan: 0, C_onUncappedCut: 0, uncappedTotal: 0 })
const cells = Object.fromEntries(cohorts.map((k) => [k, emptyCell()]))
let recallChecksOnC = 0, recallReturnedBodyOnC = 0, recallChecksOnB = 0, recallMissingBodyOnB = 0
const perSession = []

const selected = []
for (const { id } of hashSorted) {
  if (selected.length >= SESSIONS_TARGET) break
  const raw = loadRawMessages(id)
  if (raw.length >= 300) selected.push({ hash: sha16(id), raw })
}

for (const { hash, raw } of selected) {
  let context = [], store, meta
  let cursor = 0, cutNumber = 0
  const bodies = new Map() // callID -> { value, vccSeq, firstPrefixCut }
  let cutsCapped = 0, sumElidedTool = 0, sumElidedRows = 0, sumToolResultsPrefix = 0, sumCkptTokens = 0
  let sN = 0, sA = 0, sB = 0, sC = 0

  while (cursor < raw.length) {
    const next = raw.slice(cursor, cursor + ROWS_PER_CUT)
    context = [...context, ...next]
    cursor += next.length

    store = retainSnapshotMessages(store?.messages, context, bounds, meta)
    meta = metaOf(store)

    // Map callID -> durable vccSeq from pre-cut store and persist onto bodies at first sight
    const seqByCall = new Map()
    for (const m of store.messages) for (const p of m.content || []) if (p?.type === "tool-result") seqByCall.set(p.id, m.vccSeq)

    const out = compileCompaction(context, cfg, { seqs: store.rawSeqs, ordinals: store.rawOrdinals })
    if (!out) continue
    cutNumber += 1
    cutsCapped += out.capped === true ? 1 : 0
    sumElidedTool += out.stats?.elidedToolRows || 0
    sumElidedRows += out.stats?.elidedRows || 0
    sumToolResultsPrefix += out.stats?.toolResults || 0
    sumCkptTokens += out.stats?.tokens || 0

    const keepIdx = context.findIndex((m) => m.id === out.keepID)
    const prefixMsgs = keepIdx >= 0 ? context.slice(0, keepIdx) : context
    const prefixCallIds = new Set()
    for (const m of prefixMsgs) for (const p of m.content || []) if (p?.type === "tool-result") prefixCallIds.add(p.id)

    // Register newly observed bodies (persist vccSeq whenever known; never overwrite firstPrefixCut once set)
    for (const m of raw.slice(0, cursor)) {
      for (const p of m.content || []) {
        if (p?.type === "tool-result" && p.result && typeof p.result.value === "string") {
          const existing = bodies.get(p.id)
          const vseq = seqByCall.get(p.id)
          if (!existing) bodies.set(p.id, { value: p.result.value, vccSeq: vseq, firstPrefixCut: prefixCallIds.has(p.id) ? cutNumber : null })
          else {
            if (existing.vccSeq === undefined && vseq !== undefined) existing.vccSeq = vseq
            if (existing.firstPrefixCut === null && prefixCallIds.has(p.id)) existing.firstPrefixCut = cutNumber
          }
        }
      }
    }

    context = out.nativeMessages
    store = retainSnapshotMessages(store.messages, context, bounds, metaOf(store))
    meta = metaOf(store)

    const residentText = out.nativeMessages.map((m) => (m.content || []).map((p) => p.text || p.result?.value || "").join("\n")).join("\n")
    const ckpt = out.checkpoint
    const liveByCall = new Map()
    for (const m of store.messages) for (const p of m.content || []) if (p?.type === "tool-result" && p.aged !== true && p.result && typeof p.result.value === "string") {
      liveByCall.set(p.id, p.result.value)
    }
    const spans = []
    for (const mm of ckpt.matchAll(/\[\d+ tool\/result entries elided: seq(?:s)? (\d+)(?:-(\d+))?\]/g)) {
      spans.push([Number(mm[1]), Number(mm[2] || mm[1])])
    }

    let oracleLeft = 4
    for (const [callID, info] of bodies) {
      if (info.value.length < 24 || info.firstPrefixCut === null) continue
      const age = cutNumber - info.firstPrefixCut
      const c = cells[cohortOf(age)]
      const vseq = info.vccSeq
      const inResident = residentText.includes(info.value)
      const snapLive = liveByCall.get(callID) === info.value
      c.n += 1; sN += 1
      if (!out.capped) c.uncappedTotal += 1
      if (inResident) {
        c.A += 1; sA += 1
      } else if (snapLive) {
        c.B += 1; sB += 1
        if (vseq !== undefined && oracleLeft > 0) {
          oracleLeft -= 1; recallChecksOnB += 1
          const r = recallFromSnapshot(store.messages, [{ start: vseq, end: vseq }], undefined, meta)
          if (!r.text.includes(info.value)) recallMissingBodyOnB += 1
        }
      } else {
        c.C += 1; sC += 1
        const headInCkpt = ckpt.includes(info.value.slice(0, 120))
        if (headInCkpt) c.C_headInCkpt += 1
        const specHit = vseq !== undefined && (ckpt.includes(`(result ${vseq})`) || ckpt.includes(`result ${vseq}`) || ckpt.includes(`(elided from result ${vseq})`))
        if (specHit) c.C_specificHandle += 1
        const spanHit = vseq !== undefined && spans.some(([lo, hi]) => lo <= vseq && vseq <= hi)
        if (spanHit) c.C_rangeSpan += 1
        if (!out.capped) c.C_onUncappedCut += 1
        if (vseq !== undefined && oracleLeft > 0) {
          oracleLeft -= 1; recallChecksOnC += 1
          const r = recallFromSnapshot(store.messages, [{ start: vseq, end: vseq }], undefined, meta)
          if (r.text.includes(info.value)) recallReturnedBodyOnC += 1
        }
      }
    }
    if (cursor >= raw.length) break
  }

  perSession.push({
    hash,
    rawRows: raw.length,
    cuts: cutNumber,
    cappedCuts: cutsCapped,
    cappedCutPct: pct(cutsCapped, cutNumber),
    meanPrefixToolResultsPerCut: round(sumToolResultsPrefix / cutNumber),
    meanCheckpointTokensPerCut: round(sumCkptTokens / cutNumber),
    meanCapElidedToolRowsPerCut: round(sumElidedTool / cutNumber),
    meanCapElidedOtherRowsPerCut: round(sumElidedRows / cutNumber),
    _obs: { n: sN, a: sA, b: sB, c: sC },
  })
}
db.close()

function packCell(c) {
  return {
    observations: c.n,
    A_inlineFullBodyPct: pct(c.A, c.n),
    B_snapshotOnlyRecallablePct: pct(c.B, c.n),
    C_unreachableFullBodyPct: pct(c.C, c.n),
    amongC_headStillInCheckpointPct: pct(c.C_headInCkpt, c.C),
    amongC_specificResultHandleInCkptPct: pct(c.C_specificHandle, c.C),
    amongC_insideCapRangeSpanPct: pct(c.C_rangeSpan, c.C),
    onUncappedCuts_only: {
      uncappedObservations: c.uncappedTotal,
      uncappedC_pctOfUncappedTotal: pct(c.C_onUncappedCut, c.uncappedTotal),
      uncappedC_shareOfAllC_pct: pct(c.C_onUncappedCut, c.C),
    },
  }
}
const sumObs = (k) => perSession.reduce((s, x) => s + x._obs[k], 0)
const N = sumObs("n")
console.log(JSON.stringify({
  study: "offline checkpoint-budget body survival by cohort age since entering compiled prefix",
  fixedHighWaters: { partHighWater: PART_HW, msgHighWater: MSG_HW },
  config: { maxTokens: cfg.maxTokens, keepTokens: cfg.keepTokens, toolResultExcerptTokens: cfg.toolResultExcerptTokens, snapshotFullPayloadMessages: cfg.snapshotFullPayloadMessages, snapshotMaxMessages: cfg.snapshotMaxMessages, elidePriorCheckpoints: cfg.elidePriorCheckpoints },
  recallOracleAudit: { sampledOnC: recallChecksOnC, fullBodyReturnedOnCUnexpectedly: recallReturnedBodyOnC, sampledOnB: recallChecksOnB, bodyMissingOnBUnexpectedly: recallMissingBodyOnB },
  byCohortAgeInCuts: Object.fromEntries(cohorts.map((k) => [k, packCell(cells[k])])),
  pooledAcrossAllCohorts: { observations: N, A_inlineFullBodyPct: pct(sumObs("a"), N), B_snapshotOnlyPct: pct(sumObs("b"), N), C_unreachablePct: pct(sumObs("c"), N) },
  perSession: perSession.map(({ _obs, ...r }) => r),
}, null, 2))

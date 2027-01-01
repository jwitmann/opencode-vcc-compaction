#!/usr/bin/env node
/**
 * Deterministic offline benchmark for `vcc_search` `allOf` cross-line conjunction.
 * Pure snapshot/search/recall calls — no model, no network, no host sessions.
 * Compares raw retrieval payload volume and exact-set completeness for finding
 * job_ids of logs containing token A on one line AND token B on another line.
 * Double-run deterministic (prints canonical SHA-256 of stats JSON).
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  ageSnapshotPayloads,
  buildSnapshot,
  recallFromSnapshot,
  searchSnapshot,
  snapshotMessageToRecall,
} from "../snapshot.mjs"
import { projectMessageText } from "../engine/recall.mjs"

const TOK_A = "CONECT_ALPHA_77"
const TOK_B = "CONECT_BETA_91"
const TOK_C = "CONECT_NEVER_55"
const SEARCH_CFG = { maxSearchHits: 500, maxRecallTokens: 2000000 }
// Production vcc_search passes {} -> engine defaults (50 hits, 16000 tokens); also reported below.
const PROD_SEARCH_CFG = {}

function walkProdSearchPages(messages, pattern, options) {
  const seqs = []
  let chars = 0
  let cursor = undefined
  for (let pageNum = 0; pageNum < 20; pageNum += 1) {
    const page = searchSnapshot(messages, pattern, PROD_SEARCH_CFG, { ...(options ?? {}), ...(cursor !== undefined ? { afterSeq: cursor } : {}) })
    seqs.push(...page.hits.map((h) => h.seq))
    chars += page.text.length
    if (page.omitted === 0) return { seqs, chars, pages: pageNum + 1 }
    assert.ok(page.omitted > 0 && /afterSeq=(\d+)/u.test(page.text), "non-terminal prod page advertises numeric cursor")
    cursor = Number(/afterSeq=(\d+)/u.exec(page.text)[1])
  }
  throw new Error("production search walk did not terminate within 20 pages")
}

function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function makeLogBody(jobId, hasA, hasB, hasC, salt) {
  const lines = []
  for (let n = 1; n <= 120; n += 1) {
    const lat = Math.floor(salt * 97 + n * 13) % 90 + 5
    lines.push(`line=${n} status=OK cache=miss worker=${(n + salt) % 16} lat=${lat} tag=${(n * 2654435761) >>> 0}`)
  }
  // Separate A and B onto distant lines (>3000 chars apart in projected body).
  if (hasA) lines[5] = `event hook ${TOK_A} seen worker=${salt % 7}`
  if (hasB) lines[95] = `downstream confirm ${TOK_B} payload=ok`
  if (hasC) lines[110] = `negative control ${TOK_C} present`
  const header = `BENCHLOG job_id=${jobId} source=bench`
  return [header, ...lines].join("\n")
}

function runOnce() {
  const rand = lcg(20270101)
  const raw = []
  // 440 benign earlier rows to give realistic durable seq offsets (target logs land within final 60 rows).
  for (let i = 0; i < 220; i += 1) {
    raw.push({ id: `u${i}`, role: "user", content: [{ type: "text", text: `turn ${i} progress note` }] })
    raw.push({
      id: `ta${i}`,
      role: "assistant",
      content: [{ type: "text", text: `acknowledged step ${i}` }],
    })
  }
  const targetExpect = []
  const toolNames = []
  for (let i = 0; i < 60; i += 1) {
    const toolName = i < 30 ? "shell" : "read"
    toolNames.push(toolName)
    const hasA = i < 44 ? true : i % 4 !== 0
    const hasB = hasA && (toolName === "shell" ? i === 4 || i === 18 || i === 24 : i === 33 || i === 37 || i === 39 || i === 41 || i === 42)
    const hasC = false
    const jobId = `j${(0x100000 + Math.floor(rand() * 0xefffff)).toString(16)}`
    const body = makeLogBody(jobId, hasA, hasB, hasC, Math.floor(rand() * 1000))
    targetExpect.push({ jobId, hasA, hasB })
    raw.push({
      id: `log${i}`,
      role: "tool",
      content: [{ type: "tool-result", id: `call${i}`, name: toolName, result: { type: "text", value: body } }],
    })
  }

  const messages = ageSnapshotPayloads(buildSnapshot(raw).messages, 500)
  const logRows = messages.filter((m) => Array.isArray(m.content) && m.content.some((p) => p?.type === "tool-result" && String(p?.result?.value ?? "").includes("BENCHLOG job_id=")))
  assert.equal(logRows.length, 60, "all 60 target log tool-result rows present in snapshot")

  // Independent ground truth from raw generation flags + cross-checked against projected snapshot bodies.
  const oracleSeqs = []
  const oracleJobIds = []
  for (let i = 0; i < logRows.length; i += 1) {
    const proj = projectMessageText(snapshotMessageToRecall(logRows[i])).toLowerCase()
    const projA = proj.includes(TOK_A.toLowerCase())
    const projB = proj.includes(TOK_B.toLowerCase())
    assert.equal(projA, targetExpect[i].hasA, "projected body token A agrees with generation flags")
    assert.equal(projB, targetExpect[i].hasB, "projected body token B agrees with generation flags")
    if (targetExpect[i].hasA && targetExpect[i].hasB) {
      oracleSeqs.push(logRows[i].vccSeq)
      oracleJobIds.push(targetExpect[i].jobId)
    }
  }
  assert.equal(oracleSeqs.length, 8, "fixture has exact 8 joint targets")
  assert.ok(toolNames.every((n) => n === "shell" || n === "read"))

  // Strategy 1: stock search on A alone (cannot express cross-line AND in one pattern) -> seq candidates.
  const searchA = searchSnapshot(messages, TOK_A, SEARCH_CFG)
  const candSeqs = searchA.hits.map((h) => h.seq)
  assert.ok(candSeqs.length > oracleSeqs.length, "token A alone yields false-positive candidates")
  assert.equal(candSeqs.length, 56, "fixture has exact 56 token-A candidates")

  // 1a. Per-candidate full recall verification (each call full default budget; sum of tool strings produced).
  let perSeqRecallChars = 0
  let perSeqRecallText = ""
  for (const s of candSeqs) {
    const r = recallFromSnapshot(messages, [{ start: s, end: s }]).text
    perSeqRecallChars += r.length
    perSeqRecallText += `\n${r}`
  }
  const perSeqFullJobCoverage = oracleJobIds.filter((id) => perSeqRecallText.includes(id)).length

  // 1b. One batched full recall over all candidates (subject to single default recall budget).
  const candSelections = candSeqs.map((s) => ({ start: s, end: s }))
  const batchFull = recallFromSnapshot(messages, candSelections)
  const batchFullJobCoverage = oracleJobIds.filter((id) => batchFull.text.includes(id)).length

  // 1c. Batched recall with main's tight `contextChars` query seek (already on main, no allOf needed).
  const batchCtxRecall = recallFromSnapshot(messages, candSelections, undefined, undefined, { query: TOK_B, contextChars: 40 })
  const ctxWindowSeqs = [...batchCtxRecall.text.matchAll(/\[window: seq (\d+) chars \d+-\d+ of/g)].map((m) => Number(m[1]))
  const ctxJobExtract = recallFromSnapshot(messages, ctxWindowSeqs.map((s) => ({ start: s, end: s })), undefined, undefined, { query: "job_id=", contextChars: 36 })
  const ctxPipelineJobCoverage = oracleJobIds.filter((id) => ctxJobExtract.text.includes(id)).length
  assert.equal(perSeqFullJobCoverage, oracleJobIds.length, "strategy A complete job_id coverage")
  assert.equal(ctxWindowSeqs.length, oracleSeqs.length, "strategy C contextChars verify identifies exact target seq count")
  assert.deepEqual([...ctxWindowSeqs].sort((a, b) => a - b), [...oracleSeqs].sort((a, b) => a - b), "strategy C contextChars verify identifies exact target seqs")
  assert.equal(ctxPipelineJobCoverage, oracleJobIds.length, "strategy C complete job_id coverage")

  // 2. `allOf` one-call cross-line conjunction search.
  const allOfSearch = searchSnapshot(messages, TOK_A, SEARCH_CFG, { allOf: [TOK_B] })
  const allOfSeqs = allOfSearch.hits.map((h) => h.seq)
  assert.equal(allOfSearch.totalMatches, oracleSeqs.length, "allOf totalMatches equals exact joint count")
  assert.deepEqual(allOfSeqs, oracleSeqs, "allOf hit seqs match exact independent oracle in order")
  const allOfHitRows = allOfSearch.hits.map((h) => ({ start: h.seq, end: h.seq }))
  const allOfExtract = recallFromSnapshot(messages, allOfHitRows, undefined, undefined, { query: "job_id=", contextChars: 36 })
  const allOfExtractCoverage = oracleJobIds.filter((id) => allOfExtract.text.includes(id)).length
  assert.equal(allOfExtractCoverage, oracleJobIds.length, "strategy D complete job_id coverage")

  // 2b. One-call allOf shape: put the ID label in `pattern` so search renders IDs directly (0 recalls).
  const oneCallAllOf = searchSnapshot(messages, "job_id=", PROD_SEARCH_CFG, { allOf: [TOK_A, TOK_B] })
  const oneCallJobIds = [...new Set([...oneCallAllOf.text.matchAll(/job_id=(j[0-9a-f]+)/gu)].map((m) => m[1]))].sort()
  assert.deepEqual(oneCallJobIds, [...oracleJobIds].sort(), "strategy E 1-call allOf returns exact job_id set in search text with 0 recalls")

  // Production `{}` search caps (50 hits / 16k tokens) paged comparator baseline for searchA-based pipelines.
  const prodWalkA = walkProdSearchPages(messages, TOK_A)
  assert.equal(prodWalkA.seqs.length, candSeqs.length)
  assert.deepEqual([...prodWalkA.seqs].sort((a, b) => a - b), [...candSeqs].sort((a, b) => a - b), "prod-caps paged searchA enumerates exact 56 candidates")

  // Negative control: A + never-present C must return zero events (exact [] ground truth).
  const negAllOf = searchSnapshot(messages, TOK_A, SEARCH_CFG, { allOf: [TOK_C] })
  assert.equal(negAllOf.totalMatches, 0, "impossible conjunction returns zero hits (no false positives)")

  // Idealized Code Mode minimal-print floor: a script extracts job_ids inside JS and returns only JSON IDs.
  const codeModeMinimalPrintChars = JSON.stringify({ q1: oracleJobIds }).length

  const stats = {
    fixture: { logCount: logRows.length, tokenACandidateLogs: candSeqs.length, jointTrueLogs: oracleSeqs.length, negativeControlExpected: 0 },
    exactness: {
      allOfSeqSetMatchesOracle: JSON.stringify(allOfSeqs) === JSON.stringify(oracleSeqs),
      allOfSearchesNeeded: 1,
      allOfOnlySearchToolChars: allOfSearch.text.length,
      allOfJobIdsExtractedViaTightRecall: allOfExtractCoverage,
      allOfExtractJobIdsComplete: allOfExtractCoverage === oracleJobIds.length,
      perSeqFullRecallJobIdsCovered: `${perSeqFullJobCoverage}/${oracleJobIds.length}`,
      naiveBatchFullRecallJobIdsCovered: `${batchFullJobCoverage}/${oracleJobIds.length}`,
      batchedContextCharsVerifyPipelineJobIdsCovered: `${ctxPipelineJobCoverage}/${oracleJobIds.length}`,
      oneCallAllOfJobIdsReturnedDirectlyInSearchText: `${oneCallJobIds.length}/${oracleJobIds.length}`,
      negativeControlAllOfMatches: negAllOf.totalMatches,
    },
    rawToolStringBytesProduced: {
      strategyA_searchPlusPerSeqFullRecalls: searchA.text.length + perSeqRecallChars,
      strategyB_searchPlusOneBatchedFullRecall: searchA.text.length + batchFull.text.length,
      strategyC_mainOnlyContextCharsVerifyPipeline: searchA.text.length + batchCtxRecall.text.length + ctxJobExtract.text.length,
      strategyD_allOfSearchPlusTightJobIdRecall: allOfSearch.text.length + allOfExtract.text.length,
      strategyE_oneCallAllOfPatternJobIdPlusAllOfTokens: oneCallAllOf.text.length,
      productionDefaultCapsComparators: {
        prodSearchA_pagedWalkChars: prodWalkA.chars,
        prodSearchA_pages: prodWalkA.pages,
        prodStrategyC_searchPlusContextCharsPipelineChars: prodWalkA.chars + batchCtxRecall.text.length + ctxJobExtract.text.length,
      },
      components: {
        searchAChars: searchA.text.length,
        perSeqRecallChars,
        batchFullRecallChars: batchFull.text.length,
        batchCtxRecallChars: batchCtxRecall.text.length,
        ctxJobExtractChars: ctxJobExtract.text.length,
        allOfSearchChars: allOfSearch.text.length,
        allOfJobIdExtractChars: allOfExtract.text.length,
        oneCallAllOfSearchChars: oneCallAllOf.text.length,
      },
    },
    derivedRatiosVsCompletePipelines: (() => {
      const d = allOfSearch.text.length + allOfExtract.text.length
      const a = searchA.text.length + perSeqRecallChars
      const c = searchA.text.length + batchCtxRecall.text.length + ctxJobExtract.text.length
      const e = oneCallAllOf.text.length
      const prodC = prodWalkA.chars + batchCtxRecall.text.length + ctxJobExtract.text.length
      return {
        reductionVsPerSeqFullRecallPct: Number(((1 - d / a) * 100).toFixed(2)),
        reductionVsMainContextCharsPipelinePct: Number(((1 - d / c) * 100).toFixed(2)),
        allOfSearchTextReductionVsTokenAOnlySearchPct: Number(((1 - allOfSearch.text.length / searchA.text.length) * 100).toFixed(2)),
        strategyE_oneCallAllOfReductionVsMainContextCharsPipelinePct: Number(((1 - e / c) * 100).toFixed(2)),
        strategyE_oneCallAllOfReductionVsStrategyDPct: Number(((1 - e / d) * 100).toFixed(2)),
        strategyE_vsProdDefaultCapsContextCharsPipelineReductionPct: Number(((1 - e / prodC) * 100).toFixed(2)),
      }
    })(),
    searchConfigScope: {
      uncappedOfflineConfig: SEARCH_CFG,
      productionToolConfigNote: "Shipped vcc_search always calls searchSnapshot with {} (engine defaults maxSearchHits=50, maxRecallTokens=16000); strategy E uses production defaults directly and prod-caps paged searchA is reported alongside uncapped searchA.",
    },
    codeModeCaveat: {
      note: "Inside Code Mode execute(), a script can keep intermediate search/recall strings out of model context and print ONLY the final job_ids JSON. Printed context bytes can therefore be tiny for every strategy once candidates are fetched; the differences above measure raw tool payload strings produced inside the environment and single-call completeness (coverage/truncation), NOT guaranteed live model-context byte ratios.",
      minimalJobIdsJsonCharsForAllStrategies: codeModeMinimalPrintChars,
    },
  }

  const json = JSON.stringify(stats)
  return { sha256: createHash("sha256").update(json).digest("hex"), stats }
}

const a = runOnce()
const b = runOnce()
assert.equal(a.sha256, b.sha256, "benchmark output is byte-identical across two runs")
console.log("allOf offline conjunction benchmark (deterministic, no model)")
console.log(JSON.stringify({ sha256: a.sha256, ...a.stats }, null, 2))

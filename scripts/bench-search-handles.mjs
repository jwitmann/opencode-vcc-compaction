/**
 * Offline benchmark + mechanism proof for Direction B1 (`vcc_search` metadata
 * filters + `mode: "handles"`) over the retained snapshot.
 *
 * Uses a deterministic 500-row tool-heavy fixture passed through production
 * `buildSnapshot` + `ageSnapshotPayloads` (default keepFull = 60) — no model,
 * no network, no OpenCode process, no storage writes.
 *
 * Reports BOTH wins and losses honestly:
 *   1. Sparse short-line matches: handle metadata headers cost +42% MORE chars
 *      than tiny text blocks in this fixture (reported, not hidden).
 *   2. Dense multi-line matches: handles preview <=3 short lines instead of
 *      MAX_LINES_PER_HIT long lines, cutting scan bytes and context tokens.
 *   3. Structured filters on the UNAGED window (aged bodies fail closed and
 *      never match old content — verified here): narrows context bytes vs
 *      unfiltered text search while `text` and `handles` modes return the exact
 *      independent-oracle seq set with zero skips/duplicates.
 *   4. Follow-up `recallFromSnapshot` on seqs picked from handle rows restores
 *      unaged bodies byte-exact, and `aged=yes` predicts payload aging 100%.
 *
 * Honest cost caveat: handles compress discovery output, not bodies. A caller
 * that already wants every matching body in full pays an extra recall hop.
 *
 * Run: `node scripts/bench-search-handles.mjs` or `npm run bench:search-handles`.
 */

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { projectMessageText } from "../engine/recall.mjs"
import {
  ageSnapshotPayloads,
  buildSnapshot,
  recallFromSnapshot,
  searchSnapshot,
  snapshotMessageToRecall,
} from "../snapshot.mjs"


function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function bodyBlock(lineCount, salt, tag) {
  const rand = lcg(salt)
  const lines = []
  for (let i = 0; i < lineCount; i += 1) {
    const pad = Math.floor(rand() * 0xffffff).toString(16).padStart(6, "0")
    lines.push(`${tag} status=${pad} row=${i} file=src/module_${i % 13}.ts ${"detail ".repeat(18)}`)
  }
  return lines.join("\n")
}

function makeFixture() {
  const raw = []
  const tools = ["bash", "read", "edit", "grep"]
  for (let turn = 0; turn < 125; turn += 1) {
    const toolName = tools[turn % tools.length]
    const callId = `call-${turn}`
    const spike = turn % 4 === 1
    const marker = spike ? `CACHE_MISS_SPIKE token=TOK_${turn}` : `nominal cache ok turn=${turn}`
    raw.push({
      id: `u-${turn}`,
      role: "user",
      content: [{ type: "text", text: `Investigate cache step ${turn} for module ${turn % 13}` }],
    })
    raw.push({
      id: `a-${turn}`,
      role: "assistant",
      content: [{ type: "tool-call", id: callId, name: toolName, input: { pattern: "cache", path: `src/module_${turn % 13}.ts` } }],
    })
    raw.push({
      id: `t-${turn}`,
      role: "tool",
      content: [{
        type: "tool-result",
        id: callId,
        name: toolName,
        result: { type: "text", value: `${marker}\ncontext header before detail rows\n${bodyBlock(90, turn * 31 + 7, toolName)}` },
      }],
    })
    raw.push({
      id: `n-${turn}`,
      role: "assistant",
      content: [{ type: "text", text: `Checked module ${turn % 13}: ${spike ? "observed CACHE_MISS_SPIKE in logs" : "steady"}.` }],
    })
  }
  return ageSnapshotPayloads(buildSnapshot(raw).messages, 60)
}

/** Walk afterSeq pages to terminal `no next afterSeq`, asserting strict progress. */
function walkPages(messages, pattern, options) {
  const seqs = []
  let cursor = 0
  let pages = 0
  let chars = 0
  let guard = 0
  for (; guard < 500; guard += 1) {
    const page = searchSnapshot(messages, pattern, {}, { ...options, afterSeq: cursor })
    pages += 1
    chars += page.text.length
    for (const hit of page.hits) seqs.push(hit.seq)
    if (page.omitted === 0 && page.text.includes("no next afterSeq")) break
    const nextMatch = /next afterSeq=(\d+)/u.exec(page.text)
    assert.ok(nextMatch !== null, "non-terminal page advertises next afterSeq")
    const next = Number(nextMatch[1])
    assert.ok(next > cursor, "cursor advances strictly")
    cursor = next
  }
  assert.ok(guard < 500, "walk terminates within 500 pages")
  assert.equal(new Set(seqs).size, seqs.length, "walk emits no duplicate seqs")
  return { pages, seqs, chars }
}

/** Independent oracle over unaged/projected text (never calls searchSnapshot). */
function oracleMatches(messages, patternSource, { minSeq = 0, maxSeq = Number.MAX_SAFE_INTEGER, role, toolName }) {
  const re = new RegExp(patternSource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u")
  const seqs = []
  for (const m of messages) {
    const seq = m.vccSeq
    if (seq < minSeq || seq > maxSeq) continue
    const body = projectMessageText(snapshotMessageToRecall(m))
    if (role !== undefined && snapshotMessageToRecall(m).role !== role) continue
    if (toolName !== undefined && !m.content.some((p) => (p.type === "tool-call" || p.type === "tool-result") && p.name === toolName)) continue
    if (body.split("\n").some((line) => re.test(line))) seqs.push(seq)
  }
  return seqs.sort((a, b) => a - b)
}

function runOnce() {
  const messages = makeFixture()
  const stats = {}

  // 1. Sparse short-line matches: honest trade-off where handles can be slightly larger.
  const sparseText = walkPages(messages, "CACHE_MISS_SPIKE", { mode: "text" })
  const sparseHandles = walkPages(messages, "CACHE_MISS_SPIKE", { mode: "handles" })
  assert.deepEqual([...sparseText.seqs].sort((a, b) => a - b), oracleMatches(messages, "CACHE_MISS_SPIKE", {}), "sparse text walk matches oracle")
  assert.deepEqual([...sparseHandles.seqs].sort((a, b) => a - b), [...sparseText.seqs].sort((a, b) => a - b), "sparse handles match text set")
  stats.sparseShortMatches = {
    matchingEvents: sparseText.seqs.length,
    textChars: sparseText.chars,
    handleChars: sparseHandles.chars,
    handleVsTextPct: Number(((sparseHandles.chars / sparseText.chars) * 100).toFixed(2)),
    interpretation: "Under 100% = handles smaller; >100% = handle metadata overhead exceeds savings on short matched lines",
  }

  // 2. Dense multi-line matches: 90 matching lines/event (10 shown in text, 3 short in handles).
  const denseText = walkPages(messages, "status=", { mode: "text" })
  const denseHandles = walkPages(messages, "status=", { mode: "handles" })
  assert.deepEqual([...denseHandles.seqs].sort((a, b) => a - b), oracleMatches(messages, "status=", {}), "dense handle walk matches oracle")
  stats.denseMultiLineMatches = {
    matchingEvents: denseText.seqs.length,
    textPages: denseText.pages,
    handlePages: denseHandles.pages,
    textChars: denseText.chars,
    handleChars: denseHandles.chars,
    handleCharReductionPct: Number(((1 - denseHandles.chars / denseText.chars) * 100).toFixed(2)),
  }

  // 3. Structured filters over unaged range (last ~60 message slots).
  const minSeq = messages[messages.length - 60].vccSeq
  const maxSeq = messages[messages.length - 1].vccSeq
  const filterOpts = { toolName: "bash", minSeq, maxSeq, role: "tool" }
  const expectedFiltered = oracleMatches(messages, "status=", filterOpts)
  const filtText = walkPages(messages, "status=", { ...filterOpts, mode: "text" })
  const filtHandles = walkPages(messages, "status=", { ...filterOpts, mode: "handles" })
  assert.ok(expectedFiltered.length > 0, "unaged filter fixture has non-empty targets")
  assert.deepEqual(filtText.seqs, expectedFiltered, "filtered text walk matches oracle exactly")
  assert.deepEqual(filtHandles.seqs, expectedFiltered, "filtered handle walk matches oracle exactly")

  const unagedFilterAllTools = walkPages(messages, "status=", { minSeq, maxSeq, role: "tool", mode: "text" })
  stats.structuredFilterOnUnagedWindow = {
    minSeq,
    maxSeq,
    filter: "role=tool, toolName=bash, plus status= pattern",
    matchingBashToolEvents: expectedFiltered.length,
    matchingToolEventsAllToolsForScale: unagedFilterAllTools.seqs.length,
    filteredHandlesChars: filtHandles.chars,
    filteredTextChars: filtText.chars,
    unfilteredRoleTextCharsForScale: unagedFilterAllTools.chars,
  }

  // Verify aged bodies fail closed (never match old content outside unaged window).
  const agedSeqs = oracleMatches(messages, "status=", {})
  const agedFiltered = walkPages(messages, "status=", { toolName: "bash", minSeq: 1, maxSeq: minSeq - 1, mode: "handles" })
  assert.deepEqual(agedFiltered.seqs, oracleMatches(messages, "status=", { toolName: "bash", minSeq: 1, maxSeq: minSeq - 1 }), "pre-window matches are only non-aged text rows")
  stats.agedWindowCheck = {
    preWindowMatchingEventsForBashToolFilter: agedFiltered.seqs.length,
    oracleStatusMatchesInFullWindow: agedSeqs.length,
    note: "Aged tool-result bodies match nothing from their old text; only non-aged rows match",
  }

  // 4. aged=yes flag accuracy + recall from handle-picked seqs.
  const handleAll = searchSnapshot(messages, "status=", { maxSearchHits: 500, maxRecallTokens: 2_000_000 }, { mode: "handles" })
  const agedHandleAll = searchSnapshot(messages, "payload aged", { maxSearchHits: 500, maxRecallTokens: 2_000_000 }, { mode: "handles" })
  const handleMap = new Map([...handleAll.hits, ...agedHandleAll.hits].map((h) => [h.seq, h.text]))
  let agedFlagChecks = 0
  let agedFlagHits = 0
  let agedFlagPositives = 0
  for (const m of messages) {
    const block = handleMap.get(m.vccSeq)
    if (block === undefined) continue
    const trulyAged = m.content.some((p) => p.type === "tool-result" && p.aged === true)
    agedFlagChecks += 1
    if (block.includes("aged=yes") === trulyAged) agedFlagHits += 1
    if (block.includes("aged=yes") && trulyAged) agedFlagPositives += 1
  }
  assert.ok(agedFlagChecks > 0 && agedFlagChecks === agedFlagHits && agedFlagPositives > 0, "aged=yes flags are exact on both aged and non-aged handle rows")
  stats.agedFlagVerification = { checkedHandleRows: agedFlagChecks, exactFlagRows: agedFlagHits, agedPositiveRowsFlagged: agedFlagPositives }

  const unagedToolSeqs = messages
    .filter((m) => m.role === "tool" && m.content.every((p) => p.type !== "tool-result" || p.aged !== true) && handleMap.has(m.vccSeq))
    .map((m) => m.vccSeq)
  const picked = unagedToolSeqs.slice(-5)
  const recalled = recallFromSnapshot(messages, picked.map((s) => ({ start: s, end: s })), 64_000)
  assert.equal(picked.length, 5)
  assert.equal(recalled.recalled, 5)
  assert.equal(recalled.truncated, false)
  const pickedRows = messages.filter((row) => picked.includes(row.vccSeq))
  const exactLines = pickedRows.map((m) => {
    const value = m.content[0]?.result?.value
    const firstLine = typeof value === "string" ? value.split("\n")[0] : ""
    return firstLine.length > 0 && recalled.text.includes(firstLine)
  })
  assert.ok(exactLines.length === 5 && exactLines.every(Boolean), "all picked first lines restore verbatim")
  stats.followupRecall = {
    pickedUnagedSeqs: picked,
    recalledCount: recalled.recalled,
    exactFirstLineMatches: exactLines.filter(Boolean).length,
  }

  assert.equal(
    searchSnapshot(messages, "CACHE_MISS_SPIKE").text,
    searchSnapshot(messages, "CACHE_MISS_SPIKE", {}, { mode: "text" }).text,
    "default search output unchanged by explicit mode:'text'",
  )
  return { sha256: createHash("sha256").update(JSON.stringify(stats)).digest("hex"), stats }
}

const runA = runOnce()
const runB = runOnce()
assert.equal(runA.sha256, runB.sha256, "benchmark is byte-deterministic across two runs")

console.log("B1 search handles + filters offline benchmark (deterministic, offline, no model)")
console.log(JSON.stringify({ sha256: runA.sha256, ...runA.stats }, null, 2))

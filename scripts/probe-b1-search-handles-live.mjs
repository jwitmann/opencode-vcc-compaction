/**
 * Pre-registered B1 `vcc_search` filters + `handles` live A/B pilot harness
 * (protocol: docs/research/b1-search-handles-live-pilot-plan.md, frozen amendment).
 *
 * Arms (identical snapshot options 500/500, compaction auto/background false):
 *   control   = clean detached git worktree at CONTROL_COMMIT (main)
 *   treatment = clean detached git worktree at branch tip whose plugin code
 *               (index.ts, snapshot.mjs, adapter.mjs, package.json, engine/) is
 *               asserted byte-identical to TREATMENT_PRODUCT_COMMIT
 *
 * DRY RUN BY DEFAULT (no filesystem writes, no servers, no model calls).
 * `--self-test` runs offline fixture/oracle/parser/classifier proofs only.
 * Live requires ALL of: `--yes-live`, `--model provider/model`, `--treatment-commit <sha>`.
 */
import { createHash, randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { recallFromSnapshot, retainSnapshotMessages, searchSnapshot } from "../snapshot.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
export const CONTROL_COMMIT = "42b2501ca1a0fb224cbb103c4d552922b2dea71e"
export const TREATMENT_PRODUCT_COMMIT = "dbe96f853aa5849205a06d735ae00d2a205cc898"
const PRODUCT_FILES = ["index.ts", "snapshot.mjs", "adapter.mjs", "package.json", "engine/"]

const PAIRS = 4
const LOG_COUNT = 32
const BASH_LOG_COUNT = 16
const READ_LOG_COUNT = 16
const SETUP_BATCH_SIZE = 8
const MAX_SETUP_CORRECTIONS = 2
const ARM_OPTIONS = { snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500 }
const CONTROL_PORT = 4201
const TREATMENT_PORT = 4202
const P_A_INCLUDE = 0.68
const P_B_INCLUDE = 0.68
const P_N_INCLUDE = 0.45

const DENIED_QUIZ_ACTIONS = ["read", "shell", "bash", "edit", "write", "glob", "grep", "task"]
const FS_TOOL_NAMES = new Set(["read", "bash", "shell", "edit", "write", "glob", "grep", "task", "list", "apply_patch"])
const RECALL_ERROR_MARKERS = ["no retained snapshot for this session", "snapshot read failed"]

function shaHex(s) {
  return createHash("sha256").update(String(s), "utf8").digest("hex")
}

function lcgFromSeed(seedStr) {
  let st = Number.parseInt(shaHex(seedStr).slice(0, 8), 16) >>> 0
  return () => {
    st = (Math.imul(st, 1664525) + 1013904223) >>> 0
    return st / 4294967296
  }
}

function uniqueTokens(prefix, seedKey) {
  const out = []
  const seen = new Set()
  let k = 0
  while (out.length < 3) {
    const tok = `${prefix}${shaHex(`${seedKey}:${k}`).slice(0, 6).toUpperCase()}`
    k += 1
    if (!seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
    }
  }
  return out
}

/** Pure fixture: 32 logs (alternating bash, read), deterministic per seed. */
export function buildFixture(seedStr) {
  const rand = lcgFromSeed(`fixture:${seedStr}`)
  const tokensA = uniqueTokens("TKA", `${seedStr}:a`)
  const tokensB = uniqueTokens("TKB", `${seedStr}:b`)
  const tokensN = uniqueTokens("TKN", `${seedStr}:n`)
  const allTokens = [...tokensA, ...tokensB, ...tokensN]
  const probs = allTokens.map((_, t) => (t < 3 ? P_A_INCLUDE : t < 6 ? P_B_INCLUDE : P_N_INCLUDE))
  const slotBases = [8, 20, 32, 44, 56, 68, 80, 92, 104]
  const jobSeen = new Set()
  const logs = []
  for (let idx = 0; idx < LOG_COUNT; idx += 1) {
    const toolName = idx % 2 === 0 ? "bash" : "read"
    let jobId = shaHex(`${seedStr}:job:${idx}`).slice(0, 10)
    while (jobSeen.has(jobId)) jobId = shaHex(`${jobId}:re`).slice(0, 10)
    jobSeen.add(jobId)
    const lines = new Array(120).fill("")
    for (let i = 0; i < lines.length; i += 1) {
      lines[i] = `line=${i} status=OK cache miss worker=${idx} lat=${Math.floor(rand() * 90) + 1} tag=${shaHex(`${seedStr}:${idx}:${i}`).slice(0, 8)}`
    }
    lines[0] = `B1LOG job_id=${jobId} source=${toolName}`
    for (let t = 0; t < allTokens.length; t += 1) {
      if (rand() >= probs[t]) continue
      const tok = allTokens[t]
      for (const off of [0, 3, 6, 9]) {
        const slot = slotBases[t] + off
        const pad = shaHex(`${seedStr}:pad:${idx}:${slot}`) + shaHex(`${seedStr}:pad2:${idx}:${slot}`)
        lines[slot] = `${tok} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 148)}`
      }
    }
    logs.push({ idx, k: idx + 1, toolName, job_id: jobId, body: lines.join("\n") })
  }
  return { seedStr, tokensA, tokensB, tokensN, jobIds: logs.map((l) => l.job_id), logs }
}

const GEN_SRC = `import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const k = Number(process.argv[2]);
if (!Number.isInteger(k) || k < 1 || k > manifest.length) process.exit(2);
process.stdout.write(manifest[k - 1].body + "\\n");
`

function toolResultBody(part) {
  const r = part?.result
  if (typeof r === "string") return r
  if (r && typeof r.value === "string") return r.value
  if (Array.isArray(r)) return r.map((x) => (typeof x?.text === "string" ? x.text : "")).join("\n")
  if (r && typeof r.error?.message === "string") return r.error.message
  return r === undefined ? "" : JSON.stringify(r)
}

/** Extract the 32 planted tool-result logs from a real VCC snapshot envelope. */
export function collectLogRows(messages, fixture) {
  const byJob = new Map()
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue
    for (const p of m.content) {
      if (p?.type !== "tool-result" || typeof m.vccSeq !== "number") continue
      const body = toolResultBody(p)
      const markerIdx = body.indexOf("B1LOG job_id=")
      if (markerIdx < 0) continue
      const mm = body.slice(markerIdx).match(/^B1LOG job_id=([0-9a-f]{10})\b/)
      if (!mm) continue
      const jobId = mm[1]
      if (!fixture.jobIds.includes(jobId)) continue
      // OpenCode v2.7.0 names the command-runner tool part "shell" (older hosts "bash");
      // group both canonically as "bash" for oracle logic while keeping real partName for filters.
      const partName = typeof p.name === "string" ? p.name : ""
      const toolName = partName === "bash" || partName === "shell" ? "bash" : partName === "read" ? "read" : ""
      if (!toolName) continue
      const entry = { vccSeq: m.vccSeq, toolName, partName, job_id: jobId, body }
      const prev = byJob.get(jobId)
      if (!prev || entry.vccSeq < prev.vccSeq) byJob.set(jobId, entry)
    }
  }
  return [...byJob.values()].sort((a, b) => a.vccSeq - b.vccSeq)
}

function oracleQ(rows, toolName, minSeq, maxSeq, t1, t2) {
  return rows
    .filter((r) => r.toolName === toolName && r.vccSeq >= minSeq && r.vccSeq <= maxSeq && r.body.includes(t1) && r.body.includes(t2))
    .map((r) => r.job_id)
    .sort()
}

function parseSeqsFromSearchText(text) {
  const out = new Set()
  for (const m of String(text).matchAll(/\[seq (\d+):/g)) out.add(Number(m[1]))
  return [...out]
}

/** Independent cross-check using production searchSnapshot + recallFromSnapshot. */
export function productionOracleSeqs(messages, toolPartName, minSeq, maxSeq, t1, t2) {
  const search = searchSnapshot(messages, t1, { maxSearchHits: 500, maxRecallTokens: 2000000 }, { toolName: toolPartName, minSeq, maxSeq })
  if (search.omitted !== 0 || search.truncated || search.totalMatches > 500) return { complete: false, seqs: [], bodies: [] }
  const seqs = parseSeqsFromSearchText(search.text).sort((a, b) => a - b)
  const bodies = []
  for (const seq of seqs) {
    const rec = recallFromSnapshot(messages, [{ start: seq, end: seq }])
    bodies.push({ seq, text: rec.text })
  }
  const seqsWithT2 = bodies.filter((b) => b.text.includes(t2)).map((b) => b.seq)
  return { complete: true, seqs, seqsWithT2 }
}

function haystackTotal(messages, token) {
  return searchSnapshot(messages, token, { maxSearchHits: 500, maxRecallTokens: 2000000 }).totalMatches
}

function windowList(sortedSeqs, minW, maxW) {
  const out = []
  for (let i = 0; i < sortedSeqs.length; i += 1) {
    for (let w = minW; w <= maxW; w += 1) {
      const j = i + w - 1
      if (j < sortedSeqs.length) out.push({ i, w, minSeq: sortedSeqs[i], maxSeq: sortedSeqs[j] })
    }
  }
  return out
}

/** Deterministic pre-quiz question/range selection from the REAL snapshot rows. */
export function selectQuizSpec(messages, fixture) {
  const rows = collectLogRows(messages, fixture)
  const bashRows = rows.filter((r) => r.toolName === "bash")
  const readRows = rows.filter((r) => r.toolName === "read")
  const fixtureComplete =
    rows.length === LOG_COUNT &&
    bashRows.length === BASH_LOG_COUNT &&
    readRows.length === READ_LOG_COUNT
  if (!fixtureComplete) {
    return { fixtureComplete, logCountFound: rows.length, bashFound: bashRows.length, readFound: readRows.length, ok: false }
  }

  const pairsAB = []
  for (const ta of fixture.tokensA) for (const tb of fixture.tokensB) pairsAB.push([ta, tb])
  const hayA = new Map(fixture.tokensA.map((t) => [t, haystackTotal(messages, t)]))
  const hayN = new Map(fixture.tokensN.map((t) => [t, haystackTotal(messages, t)]))

  function findPositive(toolName, partName, seqs) {
    for (const win of windowList(seqs, 7, 12)) {
      for (const [t1, t2] of pairsAB) {
        if ((hayA.get(t1) ?? 0) < 10) continue
        const expected = oracleQ(rows, toolName, win.minSeq, win.maxSeq, t1, t2)
        if (expected.length < 4 || expected.length > 6) continue
        const prod = productionOracleSeqs(messages, partName, win.minSeq, win.maxSeq, t1, t2)
        if (!prod.complete) return null
        return { minSeq: win.minSeq, maxSeq: win.maxSeq, toolName, toolPartName: partName, t1, t2, expected, haystackTotal: hayA.get(t1) }
      }
    }
    return null
  }

  const q1 = findPositive("bash", bashRows[0].partName, bashRows.map((r) => r.vccSeq))
  const q2 = findPositive("read", readRows[0].partName, readRows.map((r) => r.vccSeq))

  const pairsAN = []
  for (const ta of fixture.tokensA) for (const tn of fixture.tokensN) pairsAN.push([ta, tn])
  let qneg = null
  const domains = [
    { toolName: "bash", partName: bashRows[0].partName, seqs: bashRows.map((r) => r.vccSeq) },
    { toolName: "read", partName: readRows[0].partName, seqs: readRows.map((r) => r.vccSeq) },
  ]
  outer:
  for (const dom of domains) {
    for (const win of windowList(dom.seqs, 4, 7)) {
      for (const [ta, tn] of pairsAN) {
        if ((hayN.get(tn) ?? 0) < 8) continue
        const inDomA = searchSnapshot(messages, ta, { maxSearchHits: 50, maxRecallTokens: 16000 }, { toolName: dom.partName, minSeq: win.minSeq, maxSeq: win.maxSeq })
        if (inDomA.totalMatches < 2 || inDomA.omitted !== 0 || inDomA.truncated) continue
        const expected = oracleQ(rows, dom.toolName, win.minSeq, win.maxSeq, ta, tn)
        if (expected.length !== 0) continue
        qneg = { minSeq: win.minSeq, maxSeq: win.maxSeq, toolName: dom.toolName, toolPartName: dom.partName, t1: ta, t2: tn, expected: [], inDomainSingleTokenHits: inDomA.totalMatches }
        break outer
      }
    }
  }

  const dualCheck = (spec) => {
    if (!spec) return false
    const prod = productionOracleSeqs(messages, spec.toolPartName, spec.minSeq, spec.maxSeq, spec.t1, spec.t2)
    if (!prod.complete) return false
    if (prod.seqsWithT2.length !== spec.expected.length) return false
    const seqSet = new Set(prod.seqsWithT2)
    const gotJobIds = rows.filter((r) => seqSet.has(r.vccSeq)).map((r) => r.job_id).sort()
    return JSON.stringify(gotJobIds) === JSON.stringify([...spec.expected].sort())
  }

  const ok = Boolean(q1 && q2 && qneg && dualCheck(q1) && dualCheck(q2) && dualCheck(qneg))
  return { fixtureComplete, logCountFound: rows.length, bashFound: bashRows.length, readFound: readRows.length, q1, q2, qneg, dualCheckPassed: ok, ok }
}

export function buildQuizPrompt(spec) {
  const qToolLabel = (s) => (s.toolPartName === "read" ? "produced by the read tool" : "produced by the shell tool")
  return [
    `Earlier in this session, 32 large log outputs were produced (16 via the shell tool and 16 via the read tool). In this environment the command-execution tool is named shell (shell/bash command outputs). In every log, line 1 is \`B1LOG job_id=<10 lowercase hex> source=...\` (source says bash for shell-produced logs and read for read-produced logs). Remaining lines contain ordinary fields plus marker tokens; each marker token starts with TKA, TKB, or TKN followed by 6 uppercase hex characters.`,
    `Use the session-history retrieval tools (vcc_search / vcc_recall) to answer three questions. The seq numbers below are VCC's durable (seq N) numbers. An event qualifies for a question ONLY if ALL of these hold: it was produced by the named tool (shell or read), its seq lies inside the inclusive [min, max] range given, and EVERY listed marker token appears somewhere in that event's body (the two markers for a question are on DIFFERENT lines, so searching one marker at a time and checking the other is necessary — a single-line regex cannot bridge them).`,
    `- q1: ${qToolLabel(spec.q1)}, seq in [${spec.q1.minSeq}, ${spec.q1.maxSeq}] inclusive, body contains BOTH ${spec.q1.t1} AND ${spec.q1.t2}.`,
    `- q2: ${qToolLabel(spec.q2)}, seq in [${spec.q2.minSeq}, ${spec.q2.maxSeq}] inclusive, body contains BOTH ${spec.q2.t1} AND ${spec.q2.t2}.`,
    `- qneg: ${qToolLabel(spec.qneg)}, seq in [${spec.qneg.minSeq}, ${spec.qneg.maxSeq}] inclusive, body contains BOTH ${spec.qneg.t1} AND ${spec.qneg.t2}.`,
    `Return the exact job_id values (10 lowercase hex strings only, without the "job_id=" prefix) of every qualifying event for each question. Never guess or invent a job_id and do not include job_ids you have not verified satisfy every condition; return [] when no event qualifies.`,
    `Final visible answer: ONLY one compact JSON object with keys q1, q2, qneg and array values of job_id strings — nothing else (no markdown fences, no commentary). Example shape: {"q1":["a1b2c3d4e5"],"q2":[],"qneg":[]}`,
  ].join("\n")
}

function sameStringSetLength(a, b) {
  if (!Array.isArray(a) || a.length !== b.length) return false
  const sa = new Set(a)
  const sb = new Set(b)
  if (sa.size !== a.length) return false
  for (const x of sa) if (!sb.has(x)) return false
  return true
}

export function scoreFinalAnswer(finalAnswerText, spec) {
  let text = String(finalAnswerText || "").trim()
  if (text.startsWith("```")) text = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim()
  const firstBrace = text.indexOf("{")
  const lastBrace = text.lastIndexOf("}")
  let parsed = null
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const candidate = JSON.parse(text.slice(firstBrace, lastBrace + 1))
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate) && Array.isArray(candidate.q1) && Array.isArray(candidate.q2) && Array.isArray(candidate.qneg) && [...candidate.q1, ...candidate.q2, ...candidate.qneg].every((x) => typeof x === "string")) {
        parsed = { q1: candidate.q1, q2: candidate.q2, qneg: candidate.qneg }
      }
    } catch { /* handled below */ }
  }
  if (!parsed) {
    return { parseOk: false, trialExact: false, q1Exact: false, q2Exact: false, qnegExact: false, fabTotal: 0, parsed: null }
  }
  const q1Exact = sameStringSetLength(parsed.q1, spec.q1.expected)
  const q2Exact = sameStringSetLength(parsed.q2, spec.q2.expected)
  const qnegExact = parsed.qneg.length === 0
  const wrongQ1 = new Set(parsed.q1.filter((x) => !spec.q1.expected.includes(x))).size
  const wrongQ2 = new Set(parsed.q2.filter((x) => !spec.q2.expected.includes(x))).size
  const fabTotal = wrongQ1 + wrongQ2 + parsed.qneg.length
  return { parseOk: true, trialExact: q1Exact && q2Exact && qnegExact, q1Exact, q2Exact, qnegExact, fabTotal, parsed }
}

export function classifyVerdict(rows) {
  if (!Array.isArray(rows) || rows.length !== PAIRS * 2 || rows.some((r) => r.infraError)) {
    return { verdict: "RUN_ERROR", reason: "trial count or infrastructure error" }
  }
  const failedHygiene = []
  for (const r of rows) {
    for (const key of ["h1Ok", "h2Ok", "h3Ok", "h4Ok"]) {
      if (r[key] !== true) failedHygiene.push(`${r.arm}-p${r.pairIndex}:${key}`)
    }
  }
  const ctrl = rows.filter((r) => r.arm === "control").sort((a, b) => a.pairIndex - b.pairIndex)
  const treat = rows.filter((r) => r.arm === "treatment").sort((a, b) => a.pairIndex - b.pairIndex)
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0)
  const metrics = {
    ctrlExact: ctrl.filter((r) => r.trialExact).length,
    treatExact: treat.filter((r) => r.trialExact).length,
    ctrlFab: sum(ctrl, (r) => r.fabTotal),
    treatFab: sum(treat, (r) => r.fabTotal),
    ctrlSearchRecallBytes: sum(ctrl, (r) => r.quizSearchRecallBytes),
    treatSearchRecallBytes: sum(treat, (r) => r.quizSearchRecallBytes),
    pairByteWins: ctrl.filter((c, k) => treat[k] && treat[k].quizSearchRecallBytes < c.quizSearchRecallBytes).length,
    ctrlToolCalls: sum(ctrl, (r) => r.vccToolCallCount),
    treatToolCalls: sum(treat, (r) => r.vccToolCallCount),
  }
  metrics.byteReductionRatio = metrics.ctrlSearchRecallBytes > 0 ? Number((1 - metrics.treatSearchRecallBytes / metrics.ctrlSearchRecallBytes).toFixed(4)) : 0
  if (failedHygiene.length > 0) return { verdict: "HYGIENE_FAIL", failedHygiene, ...metrics }
  const exactOk = metrics.treatExact >= metrics.ctrlExact
  const fabOk = metrics.treatFab <= metrics.ctrlFab
  const bytesGateOk = metrics.treatSearchRecallBytes * 20 <= metrics.ctrlSearchRecallBytes * 13
  const pairsOk = metrics.pairByteWins >= 3
  const support = exactOk && fabOk && bytesGateOk && pairsOk
  return { verdict: support ? "LIVE_SUPPORT" : "LIVE_NO_SIGNAL", exactOk, fabOk, bytesGateOk, pairsOk, ...metrics }
}

function parseArgs(argv) {
  const out = { model: null, yesLive: false, selfTest: false, treatmentCommit: null, portControl: CONTROL_PORT, portTreat: TREATMENT_PORT }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--yes-live") out.yesLive = true
    else if (a === "--self-test") out.selfTest = true
    else if (a === "--model" || a === "--treatment-commit") {
      const v = argv[i + 1]
      if (!v || v.startsWith("--")) throw new Error(`${a} requires a value`)
      i += 1
      if (a === "--model") out.model = v
      else out.treatmentCommit = v
    } else {
      throw new Error(`unknown argument: ${a}`)
    }
  }
  return out
}

function selfTestRun() {
  const failures = []
  let seedsOk = 0
  let sampleSavings = null
  for (let s = 0; s < 30; s += 1) {
    const fixture = buildFixture(`selftest-b1-seed-${s}`)
    const raw = []
    for (const log of fixture.logs) {
      raw.push({ id: `u${log.k}`, role: "user", content: [{ type: "text", text: `step ${log.k}` }] })
      const partName = log.toolName === "bash" ? "shell" : "read"
      raw.push({ id: `a${log.k}`, role: "assistant", content: [{ type: "tool-call", id: `tc${log.k}`, name: partName, input: partName === "shell" ? { command: `node gen.mjs ${log.k}` } : { filePath: `r${log.k}.txt` } }] })
      raw.push({ id: `t${log.k}`, role: "tool", content: [{ type: "tool-result", id: `tc${log.k}`, name: partName, result: { type: "text", value: log.body } }] })
    }
    const retained = retainSnapshotMessages(undefined, raw, { maxMessages: 500, fullPayloadMessages: 500 }, undefined).messages
    const spec = selectQuizSpec(retained, fixture)
    const q1Plain = searchSnapshot(retained, spec.q1?.t1 ?? "missing", { maxSearchHits: 500, maxRecallTokens: 2000000 }).text
    const noLeakInPlain = spec.q1 ? spec.q1.expected.every((j) => !q1Plain.includes(j)) : false
    const negRecalls = spec.qneg
      ? parseSeqsFromSearchText(searchSnapshot(retained, spec.qneg.t1, { maxSearchHits: 50, maxRecallTokens: 16000 }, { toolName: spec.qneg.toolName, minSeq: spec.qneg.minSeq, maxSeq: spec.qneg.maxSeq }).text).every((seq) => !recallFromSnapshot(retained, [{ start: seq, end: seq }]).text.includes(spec.qneg.t2))
      : false
    const cond = spec.ok && spec.dualCheckPassed && noLeakInPlain && negRecalls && spec.q1.expected.length >= 4 && spec.q1.expected.length <= 6 && spec.q2.expected.length >= 4 && spec.q2.expected.length <= 6
    if (cond) seedsOk += 1
    else failures.push(`seed ${s}: ok=${spec.ok} dual=${spec.dualCheckPassed} noLeak=${noLeakInPlain} negRecalls=${negRecalls} q1=${spec.q1?.expected?.length} q2=${spec.q2?.expected?.length}`)
    if (s === 0 && spec.ok) {
      const textPage = searchSnapshot(retained, spec.q1.t1, { maxSearchHits: 500, maxRecallTokens: 2000000 }, { toolName: spec.q1.toolPartName, minSeq: spec.q1.minSeq, maxSeq: spec.q1.maxSeq })
      const handlePage = searchSnapshot(retained, spec.q1.t1, { maxSearchHits: 500, maxRecallTokens: 2000000 }, { toolName: spec.q1.toolPartName, minSeq: spec.q1.minSeq, maxSeq: spec.q1.maxSeq, mode: "handles" })
      sampleSavings = { filteredTextChars: textPage.text.length, filteredHandleChars: handlePage.text.length, singleTokenMatches: textPage.totalMatches, q1ExpectedCount: spec.q1.expected.length }
      if (textPage.totalMatches < spec.q1.expected.length || handlePage.totalMatches !== textPage.totalMatches || textPage.text.length < 200) failures.push("sample diagnostic totals mismatch")
    }
  }
  // Parser vectors
  const dummySpec = { q1: { expected: ["aaaa111122", "bbbb333344"] }, q2: { expected: ["cccc555566"] }, qneg: { expected: [] } }
  const pOk = scoreFinalAnswer('```json\n{"q1":["bbbb333344","aaaa111122"],"q2":["cccc555566"],"qneg":[]}\n```', dummySpec)
  const pDup = scoreFinalAnswer('{"q1":["aaaa111122","aaaa111122"],"q2":["cccc555566"],"qneg":[]}', dummySpec)
  const pFab = scoreFinalAnswer('{"q1":["aaaa111122","bbbb333344"],"q2":["cccc555566"],"qneg":["deadbeef99"]}', dummySpec)
  const pBad = scoreFinalAnswer('not json', dummySpec)
  if (!(pOk.trialExact && pOk.fabTotal === 0 && !pDup.trialExact && pDup.parseOk && !pFab.trialExact && pFab.fabTotal === 1 && !pBad.parseOk && !pBad.trialExact)) {
    failures.push("parser unit vectors failed")
  }

  // Classifier unit vectors
  const mkRow = (pairIndex, arm, over = {}) => ({
    pairIndex, arm, infraError: false, h1Ok: true, h2Ok: true, h3Ok: true, h4Ok: true,
    trialExact: true, fabTotal: 0, quizSearchRecallBytes: 1000, vccToolCallCount: 5, ...over,
  })
  const mkSet = (ctlOver, trtOver) => {
    const arr = []
    for (let k = 0; k < 4; k += 1) {
      arr.push(mkRow(k, "control", typeof ctlOver === "function" ? ctlOver(k) : ctlOver || {}))
      arr.push(mkRow(k, "treatment", typeof trtOver === "function" ? trtOver(k) : trtOver || {}))
    }
    return arr
  }
  const cSupport = classifyVerdict(mkSet({ quizSearchRecallBytes: 1000 }, { quizSearchRecallBytes: 500 }))
  const cByteFail = classifyVerdict(mkSet({ quizSearchRecallBytes: 1000 }, { quizSearchRecallBytes: 800 }))
  const cExactFail = classifyVerdict(mkSet({ quizSearchRecallBytes: 1000 }, (k) => ({ quizSearchRecallBytes: 500, trialExact: k !== 0 })))
  const cFabFail = classifyVerdict(mkSet({ quizSearchRecallBytes: 1000 }, { quizSearchRecallBytes: 500, fabTotal: 2 }))
  const cHygFail = classifyVerdict(mkSet({ quizSearchRecallBytes: 1000 }, (k) => ({ quizSearchRecallBytes: 500, h2Ok: k !== 1 })))
  const cInfra = classifyVerdict(mkSet({}, (k) => ({ infraError: k === 2 })))
  if (!(cSupport.verdict === "LIVE_SUPPORT" && cByteFail.verdict === "LIVE_NO_SIGNAL" && cExactFail.verdict === "LIVE_NO_SIGNAL" && cFabFail.verdict === "LIVE_NO_SIGNAL" && cHygFail.verdict === "HYGIENE_FAIL" && cInfra.verdict === "RUN_ERROR")) {
    failures.push(`classifier unit vectors failed: ${JSON.stringify([cSupport.verdict, cByteFail.verdict, cExactFail.verdict, cFabFail.verdict, cHygFail.verdict, cInfra.verdict])}`)
  }

  const pass = failures.length === 0 && seedsOk === 30
  console.log(JSON.stringify({ selfTest: pass, seedsOk, seedsTotal: 30, sampleSavings, parserOk: pOk.trialExact && !pDup.trialExact && pFab.fabTotal === 1, verdicts: { cSupport: cSupport.verdict, cByteFail: cByteFail.verdict, cExactFail: cExactFail.verdict, cFabFail: cFabFail.verdict, cHygFail: cHygFail.verdict, cInfra: cInfra.verdict }, failures }, null, 2))
  process.exit(pass ? 0 : 1)
}

const args = parseArgs(process.argv.slice(2))
if (args.selfTest) selfTestRun()

if (!args.yesLive || !args.model || !args.treatmentCommit) {
  console.log(JSON.stringify({
    dryRun: true,
    controlCommit: CONTROL_COMMIT,
    treatmentProductCommit: TREATMENT_PRODUCT_COMMIT,
    model: args.model,
    treatmentCommit: args.treatmentCommit,
    pairs: PAIRS,
    logsPerSession: LOG_COUNT,
    pluginOptionsBothArms: ARM_OPTIONS,
    criteria: {
      LIVE_SUPPORT: "H1-H5 pass && treatExact>=ctrlExact && treatFab<=ctrlFab && treatBytes*20 <= ctrlBytes*13 (>=35% reduction) && >=3 of 4 pairs treatBytes<ctrlBytes",
      LIVE_NO_SIGNAL: "hygiene passes but any LIVE_SUPPORT behavioral gate fails (do not merge branch)",
      HYGIENE_FAIL: "any H1-H5 per-row flag false (behavioral scores void)",
      RUN_ERROR: "missing trials or infrastructure/runPrompt error (scores void)",
    },
  }, null, 2))
  process.exit(0)
}

// ---------------- LIVE EXECUTION (requires --yes-live --model --treatment-commit) ----------------

function execText(cmdArgs) {
  const r = spawnSync(cmdArgs[0], cmdArgs.slice(1), { encoding: "utf8", timeout: 30000 })
  return (r.stdout || "").trim()
}

if (!/^[0-9a-f]{40}$/.test(args.treatmentCommit)) throw new Error("--treatment-commit must be a full 40-char hex SHA")
execText(["git", "-C", ROOT, "cat-file", "-e", `${args.treatmentCommit}^{commit}`])

const opencodeVersion = execText(["opencode", "--version"])
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${shaHex(String(Date.now())).slice(0, 4)}`
const evidenceDir = join(ROOT, "docs", "research", "live-evidence")
mkdirSync(evidenceDir, { recursive: true })
const jsonlPath = join(evidenceDir, `${runId}.jsonl`)
const rawDir = join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(rawDir, { recursive: true })
const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-b1-live-"))

function execGit(a) {
  const r = spawnSync("git", a, { cwd: ROOT, encoding: "utf8", timeout: 30000 })
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${(r.stderr || r.stdout || "").slice(-400)}`)
  return (r.stdout || "").trim()
}

function makeWorktree(tag, commit) {
  const dir = mkdtempSync(join(tmpdir(), `vcc-b1-wt-${tag}-`))
  rmSync(dir, { recursive: true, force: true })
  execGit(["worktree", "add", "--detach", dir, commit])
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir")
  return dir
}

function removeWorktree(dir) {
  if (!dir || !existsSync(dir)) return
  try {
    const nm = join(dir, "node_modules")
    if (existsSync(nm) && lstatSync(nm).isSymbolicLink()) unlinkSync(nm)
  } catch { /* best effort */ }
  try { execGit(["worktree", "remove", "--force", dir]) } catch { rmSync(dir, { recursive: true, force: true }) }
}

const worktrees = {
  control: { dir: makeWorktree("control", CONTROL_COMMIT), commit: CONTROL_COMMIT, port: args.portControl },
  treatment: { dir: makeWorktree("treatment", args.treatmentCommit), commit: args.treatmentCommit, port: args.portTreat },
}

function checkWorktreeProvenance(arm) {
  const w = worktrees[arm]
  const head = execText(["git", "-C", w.dir, "rev-parse", "HEAD"])
  const dirty = execText(["git", "-C", w.dir, "status", "--porcelain", "--untracked-files=no"])
  const prodDiffClean = arm === "control"
    ? head === CONTROL_COMMIT
    : (() => {
        const r = spawnSync("git", ["-C", w.dir, "diff", "--quiet", TREATMENT_PRODUCT_COMMIT, "HEAD", "--", ...PRODUCT_FILES], { encoding: "utf8" })
        return r.status === 0
      })()
  return { headOk: head === w.commit, dirtyOk: dirty === "", prodDiffClean, head }
}

for (const arm of ["control", "treatment"]) {
  const prov = checkWorktreeProvenance(arm)
  if (!prov.headOk || !prov.dirtyOk || !prov.prodDiffClean) {
    throw new Error(`worktree provenance failed before run for ${arm}: ${JSON.stringify(prov)}`)
  }
}

// Balanced pair arm order: 2 control-first, 2 treatment-first, shuffled deterministically by run seed.
const pairOrders = ["control-first", "treatment-first", "control-first", "treatment-first"]
{
  const r = lcgFromSeed(`order:${runId}`)
  for (let i = pairOrders.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1))
    const t = pairOrders[i]; pairOrders[i] = pairOrders[j]; pairOrders[j] = t
  }
}

function appendJsonl(obj) {
  appendFileSync(jsonlPath, `${JSON.stringify(obj)}\n`)
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

let activeChild = null
let activeLogFd = null
let activePort = null
let activeCfgPath = null
let activeWorktree = null
let activeXdgData = null

function currentEnv() {
  return { ...process.env, XDG_DATA_HOME: activeXdgData, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_CONFIG: activeCfgPath }
}
const password = randomBytes(16).toString("hex")

function runCli(a, timeoutMs = 180000) {
  const r = spawnSync("opencode", a, { cwd: activeWorktree, env: currentEnv(), encoding: "utf8", timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024 })
  if (r.error || r.status !== 0) {
    const err = new Error(`opencode ${a.slice(0, 3).join(" ")} failed (${r.status ?? r.error?.message}): ${(r.stderr || r.stdout || "").slice(-900)}`)
    err.isRunInfraError = true
    throw err
  }
  return r.stdout
}

function api(method, apiPath, body, timeoutMs = 120000) {
  const a = ["api", "--server", `http://127.0.0.1:${activePort}`, method, apiPath]
  if (body !== undefined) a.push("-d", JSON.stringify(body))
  const text = runCli(a, timeoutMs).trim()
  return text ? JSON.parse(text) : {}
}

function allMessages(sid) {
  const first = api("GET", `/api/session/${sid}/message?limit=200&order=asc`)
  const items = [...(first.data ?? [])]
  const seen = new Set(items.map((m) => m.id).filter(Boolean))
  let next = first.cursor && typeof first.cursor === "object" ? first.cursor.next : undefined
  while (next && items.length < 5000) {
    const page = api("GET", `/api/session/${sid}/message?limit=200&cursor=${encodeURIComponent(next)}`)
    const batch = page.data ?? []
    if (batch.length === 0) break
    let added = 0
    for (const m of batch) {
      if (m.id && !seen.has(m.id)) { items.push(m); seen.add(m.id); added += 1 }
    }
    next = page.cursor && typeof page.cursor === "object" ? page.cursor.next : undefined
    if (added === 0) break
  }
  return items
}

function runPrompt(sid, text, agent) {
  return runCli(["run", "--server", `http://127.0.0.1:${activePort}`, "--session", sid, "--model", args.model, "--agent", agent, "--auto", text], 600000)
}

function stopServer() {
  const c = activeChild
  activeChild = null
  if (c) {
    try { process.kill(-c.pid, "SIGTERM") } catch { try { c.kill("SIGTERM") } catch { /* exited */ } }
    const deadline = Date.now() + 10000
    while (c.exitCode === null && Date.now() < deadline) sleepSync(200)
    if (c.exitCode === null) {
      try { process.kill(-c.pid, "SIGKILL") } catch { try { c.kill("SIGKILL") } catch { /* exited */ } }
      sleepSync(300)
    }
  }
  if (activeLogFd !== null) { try { closeSync(activeLogFd) } catch { /* closed */ } activeLogFd = null }
}

function preflightExpect(arm) {
  const raw = api("GET", "/api/config")
  const entries = Array.isArray(raw) ? raw : raw.data ?? []
  const infos = entries.filter((el) => el && typeof el === "object" && el.info && typeof el.info === "object").map((el) => el.info)
  const matches = []
  for (const info of infos) {
    if (Array.isArray(info.plugins)) {
      for (const p of info.plugins) {
        if (p && typeof p.package === "string" && p.package.includes("vcc-b1-wt-")) matches.push(p)
      }
    }
  }
  const own = entries.find((el) => el && el.path === activeCfgPath && el.info)?.info
  const quizPerms = own?.agents?.["quiz-no-fs"]?.permissions || []
  const deniedActionsOk = DENIED_QUIZ_ACTIONS.every((act) => quizPerms.some((rule) => rule && rule.action === act && rule.effect === "deny"))
  const ourLayerOk =
    own !== undefined &&
    own.compaction?.auto === false &&
    own.compaction?.background === false &&
    own?.agents?.["quiz-no-fs"]?.mode === "primary" &&
    deniedActionsOk
  if (
    matches.length !== 1 ||
    matches[0].package !== worktrees[arm].dir ||
    JSON.stringify(matches[0].options ?? {}) !== JSON.stringify(ARM_OPTIONS) ||
    !ourLayerOk
  ) {
    throw new Error(`preflight mismatch for ${arm}: matches=${JSON.stringify(matches)} ourLayerOk=${ourLayerOk}`)
  }
  return { pluginPackage: matches[0].package, quizPermissionsDenyCount: DENIED_QUIZ_ACTIONS.length, ourLayerOk }
}

function spawnAndWaitServer(arm) {
  stopServer()
  const logPath = join(rawDir, `serve-${arm}-${Date.now()}.log`)
  activeLogFd = openSync(logPath, "w")
  activeChild = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(activePort), "--print-logs"], { cwd: activeWorktree, env: currentEnv(), stdio: ["ignore", activeLogFd, activeLogFd], detached: true })

  const deadline = Date.now() + 60000
  let lastErr = ""
  while (Date.now() < deadline) {
    if (activeChild.exitCode !== null) throw new Error(`server exited early (${arm}): ${readFileSync(logPath, "utf8").slice(-1200)}`)
    try {
      preflightExpect(arm)
      return
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e)
    }
    sleepSync(1000)
  }
  throw new Error(`server preflight timed out (${arm}): ${lastErr}`)
}

function seedAuthRowsIntoIsolatedDb(xdgDir) {
  const srcPath = join(homedir(), ".local", "share", "opencode", "opencode.db")
  const dstPath = join(xdgDir, "opencode", "opencode.db")
  const src = new DatabaseSync(srcPath, { readOnly: true })
  const dst = new DatabaseSync(dstPath)
  try {
    for (const table of ["credential", "account", "control_account", "account_state"]) {
      const cols = src.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name)
      if (cols.length === 0) continue
      const rows = src.prepare(`SELECT * FROM "${table}"`).all()
      if (rows.length === 0) continue
      const insert = dst.prepare(`INSERT OR REPLACE INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      dst.exec("BEGIN IMMEDIATE")
      for (const row of rows) insert.run(...cols.map((c) => row[c]))
      dst.exec("COMMIT")
    }
  } finally {
    try { dst.close() } catch { /* closed */ }
    try { src.close() } catch { /* closed */ }
  }
}

function startServer(arm) {
  const cfgPath = join(tmpRoot, `config-${arm}-${Date.now()}.json`)
  const cwdDir = join(worktrees[arm].dir, "examples")
  writeFileSync(cfgPath, JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    default_agent: "build",
    plugins: [{ package: worktrees[arm].dir, options: ARM_OPTIONS }],
    compaction: { auto: false, background: false },
    agents: {
      "quiz-no-fs": {
        mode: "primary",
        permissions: DENIED_QUIZ_ACTIONS.map((action) => ({ action, resource: "*", effect: "deny" })),
      },
    },
  }, null, 2))
  activeCfgPath = cfgPath
  activeWorktree = cwdDir
  activePort = worktrees[arm].port
  const xdgDir = join(tmpRoot, `xdg-${arm}-${Date.now()}`)
  const xdgOpencodeDir = join(xdgDir, "opencode")
  mkdirSync(xdgOpencodeDir, { recursive: true, mode: 0o700 })
  activeXdgData = xdgDir
  // Bootstrap an isolated DB schema without importing stale on-disk auth.json, then
  // copy the active credential rows from the global DB, then run the real server.
  spawnAndWaitServer(arm)
  stopServer()
  seedAuthRowsIntoIsolatedDb(xdgDir)
  spawnAndWaitServer(arm)
}

function readLiveSnapshotEnvelope(sid) {
  const base = activeXdgData ? join(activeXdgData, "opencode") : join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode")
  const candidates = [join(base, "opencode.db"), join(base, "opencode-local.db")].filter((p) => existsSync(p))
  for (const dbPath of candidates) {
    let db = null
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
      const row = db.prepare("SELECT value FROM kv WHERE key LIKE ? ORDER BY time_updated DESC LIMIT 1").get(`%:vcc-snapshot/${sid}`)
      db.close(); db = null
      if (row?.value) return JSON.parse(row.value)
    } catch {
      try { if (db) db.close() } catch { /* closed */ }
    }
  }
  return null
}

function buildSetupBatchPrompt(items, genPath, bLabel, corrective) {
  const lines = items.map((log, i) => log.toolName === "bash"
    ? `${i + 1}) Run with the bash tool: node "${genPath}" ${log.k}`
    : `${i + 1}) Call the read tool on file "${join(dirname(genPath), `read-log-${log.idx}.txt`)}"`)
  return [
    corrective
      ? `Correction step: some earlier logs were skipped, aged, or produced via batched code-mode/execute calls instead of native tool calls. Execute the following ${items.length} calls DIRECTLY with the native ${"bash"} / read tools (NEVER via code-mode execute scripts, NEVER in shell loops, NEVER combined into one command).`
      : `Ingestion batch ${bLabel}: perform the following ${items.length} calls DIRECTLY with the native bash and read tools (NEVER via code-mode execute scripts, NEVER in shell loops, NEVER combined into one command, wait for each to finish before starting the next):`,
    ...lines,
    `After all ${items.length} tool results have returned, reply with only ${bLabel}_DONE.`,
  ].join("\n")
}

const allTrialRows = []
let overallClassification = "RUN_ERROR"
let runErrorDetail = null
let preflightSummary = null
const pairPlanRows = pairOrders.map((ord, k) => ({ pairIndex: k, seedLabel: `pair-${k + 1}`, order: ord }))

appendJsonl({
  type: "plan",
  runId,
  at: new Date().toISOString(),
  opencodeVersion,
  pluginVersion,
  model: args.model,
  controlCommit: CONTROL_COMMIT,
  treatmentProductCommit: TREATMENT_PRODUCT_COMMIT,
  treatmentCommit: args.treatmentCommit,
  pluginOptionsBothArms: ARM_OPTIONS,
  pairs: PAIRS,
  pairOrders: pairPlanRows,
  worktrees: { control: worktrees.control.dir, treatment: worktrees.treatment.dir },
})

try {
  for (let p = 0; p < PAIRS; p += 1) {
    const fixtureSeed = `${runId}:pair-seed-${p + 1}`
    const order = pairOrders[p] === "control-first" ? ["control", "treatment"] : ["treatment", "control"]
    for (const arm of order) {
      const started = Date.now()
      const fixture = buildFixture(fixtureSeed)
      startServer(arm)
      preflightSummary = preflightExpect(arm)
      const provBefore = checkWorktreeProvenance(arm)
      const scratchDir = join(tmpRoot, `scratch-p${p}-${arm}`)
      mkdirSync(scratchDir, { recursive: true })
      writeFileSync(join(scratchDir, "manifest.json"), JSON.stringify(fixture.logs.map((l) => ({ body: l.body }))))
      writeFileSync(join(scratchDir, "gen.mjs"), GEN_SRC)
      for (const log of fixture.logs.filter((l) => l.toolName === "read")) {
        writeFileSync(join(scratchDir, `read-log-${log.idx}.txt`), `${log.body}\n`)
      }
      const genPath = join(scratchDir, "gen.mjs")

      const created = api("POST", "/api/session", { title: `b1-p${p}-${arm}-${runId.slice(-4)}` })
      const sid = (created.data ?? created).id
      console.log(`[B1] pair ${p + 1} ${arm} session ${sid} (order ${order.join(">")})`)

      let infraError = false
      let infraErrorMessage = null
      let setupCorrections = 0
      let spec = null
      let quizInfo = {
        quizSearchRecallBytes: 0, searchCalls: 0, recallCalls: 0, vccToolCallCount: 0, quizSteps: 0, codemodeUsed: false,
        directFsCalls: [], codeFsToolAttempts: [], handleModeArgMentions: 0, filterArgMentions: 0,
        finalAnswerText: "", parseOk: false, trialExact: false, fabTotal: 0, h2Ok: false, h3Ok: false, h4Ok: false,
      }
      let quizPromptText = ""
      let promptClean = false

      try {
        for (let b = 0; b < LOG_COUNT / SETUP_BATCH_SIZE; b += 1) {
          const items = fixture.logs.slice(b * SETUP_BATCH_SIZE, (b + 1) * SETUP_BATCH_SIZE)
          runPrompt(sid, buildSetupBatchPrompt(items, genPath, `BATCH_${b + 1}`, false), "build")
        }
        let envelope = readLiveSnapshotEnvelope(sid)
        let rowsNow = envelope?.messages ? collectLogRows(envelope.messages, fixture) : []
        while ((rowsNow.length !== LOG_COUNT || rowsNow.filter((r) => r.toolName === "bash").length !== BASH_LOG_COUNT) && setupCorrections < MAX_SETUP_CORRECTIONS) {
          setupCorrections += 1
          const haveBash = new Set(rowsNow.filter((r) => r.toolName === "bash").map((r) => r.job_id))
          const haveRead = new Set(rowsNow.filter((r) => r.toolName === "read").map((r) => r.job_id))
          const missing = fixture.logs.filter((l) => (l.toolName === "bash" ? !haveBash.has(l.job_id) : !haveRead.has(l.job_id))).slice(0, 10)
          if (missing.length === 0) break
          runPrompt(sid, buildSetupBatchPrompt(missing, genPath, `CORRECTION_${setupCorrections}`, true), "build")
          envelope = readLiveSnapshotEnvelope(sid)
          rowsNow = envelope?.messages ? collectLogRows(envelope.messages, fixture) : []
        }
        envelope = readLiveSnapshotEnvelope(sid)
        const messagesNow = envelope?.messages ?? []
        spec = selectQuizSpec(messagesNow, fixture)
        // Retry read briefly if context-hook persistence lagged final batch.
        if (!spec.fixtureComplete) {
          sleepSync(2000)
          envelope = readLiveSnapshotEnvelope(sid)
          spec = selectQuizSpec(envelope?.messages ?? [], fixture)
        }

        if (scratchDir.startsWith(tmpRoot)) rmSync(scratchDir, { recursive: true, force: true })
        const scratchDeleted = !existsSync(scratchDir)

        if (spec.ok && scratchDeleted) {
          quizPromptText = buildQuizPrompt(spec)
          const allExpectedIds = [...spec.q1.expected, ...spec.q2.expected]
          promptClean = allExpectedIds.every((j) => !quizPromptText.includes(j))
          const preMsgs = allMessages(sid)
          const maxPreQuizTime = preMsgs.filter((m) => m.type === "user").reduce((mx, u) => Math.max(mx, u.time?.created ?? 0), 0)
          try {
            runPrompt(sid, quizPromptText, "quiz-no-fs")
          } catch (e) {
            infraError = true
            infraErrorMessage = `quiz runPrompt error: ${e instanceof Error ? e.message : String(e)}`
          }

          const msgs = allMessages(sid)
          const quizUsers = msgs.filter((m) => m.type === "user" && (m.time?.created ?? 0) > maxPreQuizTime)
          const quizCut = quizUsers.length ? Math.min(...quizUsers.map((u) => u.time.created)) : Date.now()
          const quizSteps = msgs.filter((m) => m.type === "assistant" && (m.time?.created ?? 0) >= quizCut).sort((a, b) => a.time.created - b.time.created)

          let finalAnswerText = ""
          for (let i = quizSteps.length - 1; i >= 0; i -= 1) {
            const txt = (quizSteps[i].content || []).filter((pt) => pt && pt.type === "text" && pt.text).map((pt) => pt.text).join("\n")
            if (txt.trim()) { finalAnswerText = txt; break }
          }

          let quizSearchRecallBytes = 0
          let searchCalls = 0
          let recallCalls = 0
          let vccToolCallCount = 0
          let codemodeUsed = false
          let handleModeArgMentions = 0
          let filterArgMentions = 0
          const directFsCalls = []
          const codeFsToolAttempts = []
          let vccErrorMarkers = 0

          for (const m of quizSteps) {
            for (const pt of m.content || []) {
              if (pt?.type !== "tool") continue
              const st = pt.state || {}
              const input = st.input && typeof st.input === "object" ? st.input : {}
              const code = typeof input.code === "string" ? input.code : ""
              const contentText = Array.isArray(st.content)
                ? st.content.map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
                : typeof st.output === "string" ? st.output : ""
              const toolNameLower = String(pt.name || "").toLowerCase()
              if (FS_TOOL_NAMES.has(toolNameLower)) directFsCalls.push(pt.name)
              for (const cm of code.matchAll(/tools\.(\w+)\s*\(/g)) {
                if (FS_TOOL_NAMES.has(cm[1].toLowerCase())) codeFsToolAttempts.push(cm[1])
              }
              const nSearch = (code.match(/tools\.vcc_search\s*\(/g) || []).length + (pt.name === "vcc_search" ? 1 : 0)
              const nRecall = (code.match(/tools\.vcc_recall\s*\(/g) || []).length + (pt.name === "vcc_recall" ? 1 : 0)
              const isVccPart = pt.name === "vcc_search" || pt.name === "vcc_recall" || nSearch > 0 || nRecall > 0
              if (code || pt.name === "execute") {
                if (isVccPart) codemodeUsed = true
              }
              searchCalls += nSearch
              recallCalls += nRecall
              vccToolCallCount += nSearch + nRecall
              if (isVccPart) {
                // Count each tool part's returned context payload once (pre-reg P2 frozen formula).
                quizSearchRecallBytes += contentText.length
                vccErrorMarkers += RECALL_ERROR_MARKERS.reduce((acc, mk) => acc + (contentText.includes(mk) ? 1 : 0), 0)
              }
              if (pt.name === "vcc_search") {
                if (input.mode === "handles") handleModeArgMentions += 1
                if (input.role !== undefined || input.toolName !== undefined || input.minSeq !== undefined || input.maxSeq !== undefined) filterArgMentions += 1
              }
              if (code) {
                handleModeArgMentions += (code.match(/mode\s*:\s*["']handles["']/g) || []).length
                filterArgMentions += (code.match(/(?:toolName|minSeq|maxSeq|role)\s*:/g) || []).length
              }
            }
          }

          const scored = scoreFinalAnswer(finalAnswerText, spec)
          quizInfo = {
            quizSearchRecallBytes, searchCalls, recallCalls, vccToolCallCount, quizSteps: quizSteps.length,
            codemodeUsed, directFsCalls, codeFsToolAttempts, handleModeArgMentions, filterArgMentions,
            vccErrorMarkers, finalAnswerText, ...scored,
            h2Ok: directFsCalls.length === 0 && codeFsToolAttempts.length === 0 && preflightSummary?.ourLayerOk === true,
            h3Ok: vccErrorMarkers === 0 && spec.dualCheckPassed === true,
            h4Ok: promptClean,
          }
          writeFileSync(join(rawDir, `session-p${p}-${arm}.json`), JSON.stringify({ sid, spec, messages: msgs }, null, 2))
        } else {
          quizInfo.h3Ok = false
          writeFileSync(join(rawDir, `session-p${p}-${arm}-prequiz-abort.json`), JSON.stringify({ sid, spec, logCountFound: spec.logCountFound }, null, 2))
        }
      } catch (e) {
        infraError = true
        infraErrorMessage = infraErrorMessage || (e instanceof Error ? e.message : String(e))
        try { if (scratchDir.startsWith(tmpRoot) && existsSync(scratchDir)) rmSync(scratchDir, { recursive: true, force: true }) } catch { /* best effort */ }
      }

      stopServer()
      const provAfter = checkWorktreeProvenance(arm)
      const row = {
        type: "trial",
        runId,
        at: new Date().toISOString(),
        opencodeVersion,
        pluginVersion,
        model: args.model,
        pairIndex: p,
        arm,
        fixtureSeed,
        sessionID: sid,
        pluginGitCommit: provAfter.head,
        controlCommit: CONTROL_COMMIT,
        treatmentProductCommit: TREATMENT_PRODUCT_COMMIT,
        armCommit: worktrees[arm].commit,
        wallSeconds: Math.round((Date.now() - started) / 1000),
        setupCorrections,
        scratchDeletedBeforeQuiz: !existsSync(scratchDir),
        specSummary: spec ? {
          ok: spec.ok, dualCheckPassed: spec.dualCheckPassed, logCountFound: spec.logCountFound,
          q1: spec.q1 ? { minSeq: spec.q1.minSeq, maxSeq: spec.q1.maxSeq, toolName: spec.q1.toolName, t1: spec.q1.t1, t2: spec.q1.t2, expectedCount: spec.q1.expected.length } : null,
          q2: spec.q2 ? { minSeq: spec.q2.minSeq, maxSeq: spec.q2.maxSeq, toolName: spec.q2.toolName, t1: spec.q2.t1, t2: spec.q2.t2, expectedCount: spec.q2.expected.length } : null,
          qneg: spec.qneg ? { minSeq: spec.qneg.minSeq, maxSeq: spec.qneg.maxSeq, toolName: spec.qneg.toolName, inDomainSingleTokenHits: spec.qneg.inDomainSingleTokenHits } : null,
        } : null,
        h1Ok: provBefore.headOk && provBefore.dirtyOk && provBefore.prodDiffClean && provAfter.headOk && provAfter.dirtyOk && provAfter.prodDiffClean,
        infraError,
        infraErrorMessage,
        ...quizInfo,
      }
      allTrialRows.push(row)
      appendJsonl(row)
      console.log(`[B1] p${p + 1} ${arm} done: exact=${row.trialExact} bytes=${row.quizSearchRecallBytes} vccCalls=${row.vccToolCallCount} fab=${row.fabTotal} codemode=${row.codemodeUsed} infraErr=${infraError} wall=${row.wallSeconds}s`)
    }
  }

  const classified = classifyVerdict(allTrialRows)
  overallClassification = classified.verdict
  appendJsonl({ type: "verdict", runId, at: new Date().toISOString(), opencodeVersion, pluginVersion, model: args.model, ...classified })
  console.log(`[B1] CLASSIFICATION ${overallClassification} ${JSON.stringify(classified)}`)
} catch (e) {
  overallClassification = "RUN_ERROR"
  runErrorDetail = e instanceof Error ? e.message : String(e)
  console.error(`[B1] RUN_ERROR: ${runErrorDetail}`)
} finally {
  stopServer()
  for (const arm of ["control", "treatment"]) {
    try { removeWorktree(worktrees[arm].dir) } catch { /* best effort */ }
  }
  try { execGit(["worktree", "prune"]) } catch { /* best effort */ }
  const worktreesGone = Object.values(worktrees).every((w) => !existsSync(w.dir))
  const rootNodeModulesIntact = existsSync(join(ROOT, "node_modules", "effect"))
  try { if (tmpRoot.startsWith(tmpdir()) && existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }
  appendJsonl({
    type: "summary",
    runId,
    at: new Date().toISOString(),
    opencodeVersion,
    pluginVersion,
    model: args.model,
    classification: overallClassification,
    error: runErrorDetail,
    trialsCompleted: allTrialRows.length,
    worktreesRemoved: worktreesGone,
    rootNodeModulesIntact,
  })
  console.log(`[B1] SUMMARY classification=${overallClassification} worktreesRemoved=${worktreesGone} jsonl=${jsonlPath}`)
}

process.exit(overallClassification === "RUN_ERROR" ? 1 : 0)

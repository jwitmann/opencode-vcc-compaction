/**
 * Pre-registered `vcc_search` `allOf` cross-line conjunction live A/B pilot harness
 * (protocol: docs/research/allof-search-live-pilot-plan.md, frozen pre-execution amendment).
 *
 * Arms (identical snapshot options 500/500, compaction auto/background false,
 * BOTH arms have vcc_recall `contextChars` from main 22829eb):
 *   control   = clean detached git worktree at CONTROL_COMMIT (main 22829eb — no allOf)
 *   treatment = clean detached worktree at --treatment-commit (feat/search-allof freeze),
 *               plugin files asserted byte-identical to TREATMENT_PRODUCT_COMMIT (4e7a3bc)
 * and treatment index.ts asserted to register `allOf` while control does not.
 *
 * DRY RUN BY DEFAULT (zero filesystem/git/server/model side effects).
 * `--self-test` runs offline oracle/production/parser/classifier proofs only.
 * Live requires ALL of: `--yes-live`, `--model provider/model`, `--treatment-commit <40hex>`,
 * plus `--prereg-commit <40hex>` equal to git HEAD of ROOT (frozen protocol committed before run).
 */
import { spawn, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { recallFromSnapshot, retainSnapshotMessages, searchSnapshot } from "../snapshot.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
export const CONTROL_COMMIT = "22829eba3995f81f8c23d05df432eab5e56a6fb5"
export const TREATMENT_PRODUCT_COMMIT = "4e7a3bc9a7e4d539421264ebe99dd253b0ab18ae"
const PRODUCT_FILES = ["index.ts", "snapshot.mjs", "adapter.mjs", "package.json", "engine/"]

const PAIRS = 4
const SHELL_LOG_COUNT = 40
const READ_LOG_COUNT = 20
const LOG_COUNT = SHELL_LOG_COUNT + READ_LOG_COUNT
const SETUP_BATCH_SIZE = 10
const MAX_SETUP_CORRECTIONS = 2
const MAX_SETUP_PROMPTS = 12
const ARM_OPTIONS = { snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500 }
const CONTROL_PORT = 4201
const TREATMENT_PORT = 4202
const MIN_LINE_SEP = 50

const DENIED_QUIZ_ACTIONS = ["read", "shell", "bash", "edit", "write", "glob", "grep", "task"]
const FS_TOOL_NAMES = new Set(["read", "bash", "shell", "edit", "write", "glob", "grep", "task", "list", "apply_patch"])
const RECALL_ERROR_MARKERS = ["no retained snapshot for this session", "snapshot read failed", "payload aged out"]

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

function shuffledInts(n, rand) {
  const arr = Array.from({ length: n }, (_, i) => i)
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t
  }
  return arr
}

function tokenOf(prefix, seedKey) {
  return `${prefix}${shaHex(`${seedKey}:tok`).slice(0, 6).toUpperCase()}`
}

/**
 * Deterministic wide-shortlist cross-line fixture:
 * - 40 shell logs (indices 0..39, header source=bash): A1 in exact 35 (32..38 ok), B1 in exact 5 of those 35 (4..6 ok).
 *   C1 decoy placed in ALL 5 non-A1 shell logs -> C1 has 5 shell hits but ZERO co-occurrence with A1 (qneg = []).
 * - 20 read logs (indices 40..59, header source=read): A2 in exact 16 (14..18 ok), B2 in exact 4 of those 16 (3..4 ok).
 * - Every marker occupies one line; A and its pair B sit >=60 lines apart (never same line).
 */
export function buildFixture(seedStr) {
  const rand = lcgFromSeed(`allof-fixture:${seedStr}`)
  const A1 = tokenOf("TKA", `${seedStr}:A1`)
  const B1 = tokenOf("TKB", `${seedStr}:B1`)
  const C1 = tokenOf("TKN", `${seedStr}:C1`)
  const A2 = tokenOf("TKD", `${seedStr}:A2`)
  const B2 = tokenOf("TKE", `${seedStr}:B2`)

  const shellOrder = shuffledInts(SHELL_LOG_COUNT, rand)
  const shellASet = new Set(shellOrder.slice(0, 35))
  const shellBSet = new Set(shellOrder.slice(0, 5))
  const shellCSet = new Set(shellOrder.slice(35))

  const readOrder = shuffledInts(READ_LOG_COUNT, rand)
  const readASet = new Set(readOrder.slice(0, 16))
  const readBSet = new Set(readOrder.slice(0, 4))

  const jobSeen = new Set()
  const logs = []
  for (let idx = 0; idx < LOG_COUNT; idx += 1) {
    const isShell = idx < SHELL_LOG_COUNT
    const toolName = isShell ? "shell" : "read"
    const headerSource = isShell ? "bash" : "read"
    let jobId = shaHex(`${seedStr}:job:${idx}`).slice(0, 10)
    while (jobSeen.has(jobId)) jobId = shaHex(`${jobId}:re`).slice(0, 10)
    jobSeen.add(jobId)
    const lines = new Array(120).fill("")
    for (let i = 0; i < lines.length; i += 1) {
      lines[i] = `line=${i} status=OK cache miss worker=${idx} lat=${Math.floor(rand() * 90) + 1} tag=${shaHex(`${seedStr}:${idx}:${i}`).slice(0, 10)}`
    }
    lines[0] = `ALOG job_id=${jobId} source=${headerSource}`

    const aSlot = 10 + Math.floor(rand() * 14)
    const bSlot = aSlot + 60 + Math.floor(rand() * 16)
    const pad = shaHex(`${seedStr}:pad:${idx}`) + shaHex(`${seedStr}:pad2:${idx}`) + shaHex(`${seedStr}:pad3:${idx}`)
    if (isShell) {
      if (shellASet.has(idx)) lines[aSlot] = `${A1} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 156)}`
      if (shellBSet.has(idx)) lines[bSlot] = `${B1} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 156)}`
      if (shellCSet.has(idx)) lines[bSlot] = `${C1} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 156)}`
    } else {
      const r = idx - SHELL_LOG_COUNT
      if (readASet.has(r)) lines[aSlot] = `${A2} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 156)}`
      if (readBSet.has(r)) lines[bSlot] = `${B2} req=${pad.slice(0, 12)} trace=${pad.slice(12, 28)} ctx=${pad.slice(28, 156)}`
    }
    logs.push({ idx, k: idx + 1, toolName, headerSource, job_id: jobId, body: lines.join("\n") })
  }
  return { seedStr, A1, B1, C1, A2, B2, jobIds: logs.map((l) => l.job_id), logs }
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

/** Extract the 60 planted tool-result logs from a real VCC snapshot envelope. */
export function collectLogRows(messages, fixture) {
  const byJob = new Map()
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue
    for (const p of m.content) {
      if (p?.type !== "tool-result" || typeof m.vccSeq !== "number") continue
      const body = toolResultBody(p)
      const markerIdx = body.indexOf("ALOG job_id=")
      if (markerIdx < 0) continue
      const mm = body.slice(markerIdx).match(/^ALOG job_id=([0-9a-f]{10})\b/)
      if (!mm) continue
      const jobId = mm[1]
      if (!fixture.jobIds.includes(jobId)) continue
      const partName = typeof p.name === "string" ? p.name : ""
      const toolName = partName === "bash" || partName === "shell" ? "shell" : partName === "read" ? "read" : ""
      if (!toolName) continue
      const entry = { vccSeq: m.vccSeq, toolName, partName, job_id: jobId, body }
      const prev = byJob.get(jobId)
      if (!prev || entry.vccSeq < prev.vccSeq) byJob.set(jobId, entry)
    }
  }
  return [...byJob.values()].sort((a, b) => a.vccSeq - b.vccSeq)
}

function oracleIds(rows, toolName, t1, t2) {
  return rows.filter((r) => r.toolName === toolName && r.body.includes(t1) && r.body.includes(t2)).map((r) => r.job_id).sort()
}

function parseSeqsFromSearchText(text) {
  const out = new Set()
  for (const m of String(text).matchAll(/\[seq (\d+):/g)) out.add(Number(m[1]))
  return [...out]
}

/** Independent production cross-check using plain searchSnapshot + recallFromSnapshot (no allOf dependency). */
function plainProductionCheck(messages, rows, specQ) {
  const domainSeqs = new Set(rows.filter((r) => r.toolName === specQ.toolName).map((r) => r.vccSeq))
  const t2Search = searchSnapshot(messages, specQ.t2, { maxSearchHits: 500, maxRecallTokens: 2000000 })
  if (t2Search.omitted !== 0 || t2Search.truncated) return false
  const seqsT2 = parseSeqsFromSearchText(t2Search.text).filter((s) => domainSeqs.has(s))
  const matchedJobIds = []
  for (const seq of seqsT2) {
    const rec = recallFromSnapshot(messages, [{ start: seq, end: seq }], undefined, undefined, { query: specQ.t1, contextChars: 0 })
    if (rec.text.includes(specQ.t1) && !rec.text.includes("query not found at or after")) {
      const row = rows.find((r) => r.vccSeq === seq)
      if (row) matchedJobIds.push(row.job_id)
    }
  }
  matchedJobIds.sort()
  // Also verify production allOf on this harness's searchSnapshot returns exact matching seqs in domain.
  const allOfSearch = searchSnapshot(messages, specQ.t1, { maxSearchHits: 500, maxRecallTokens: 2000000 }, { allOf: [specQ.t2] })
  if (allOfSearch.omitted !== 0 || allOfSearch.truncated) return false
  const allOfSeqsInDomain = parseSeqsFromSearchText(allOfSearch.text).filter((s) => domainSeqs.has(s)).sort((a, b) => a - b)
  const allOfExpectedSeqs = rows.filter((r) => r.toolName === specQ.toolName && r.body.includes(specQ.t1) && r.body.includes(specQ.t2)).map((r) => r.vccSeq).sort((a, b) => a - b)
  return JSON.stringify(matchedJobIds) === JSON.stringify(specQ.expected)
    && JSON.stringify(allOfSeqsInDomain) === JSON.stringify(allOfExpectedSeqs)
}

function lineSeparation(body, tA, tB) {
  const lines = body.split("\n")
  let la = -1
  let lb = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (la < 0 && lines[i].includes(tA)) la = i
    if (lb < 0 && lines[i].includes(tB)) lb = i
  }
  return la >= 0 && lb >= 0 ? Math.abs(la - lb) : -1
}

/** Deterministic pre-quiz oracle spec from REAL live snapshot rows (fixed tool domains, no seq-window search). */
export function selectQuizSpec(messages, fixture) {
  const rows = collectLogRows(messages, fixture)
  const shellRows = rows.filter((r) => r.toolName === "shell")
  const readRows = rows.filter((r) => r.toolName === "read")
  const fixtureComplete = rows.length === LOG_COUNT && shellRows.length === SHELL_LOG_COUNT && readRows.length === READ_LOG_COUNT
  if (!fixtureComplete) {
    return { fixtureComplete, logCountFound: rows.length, shellFound: shellRows.length, readFound: readRows.length, ok: false }
  }
  const shellSeqs = shellRows.map((r) => r.vccSeq)
  const readSeqs = readRows.map((r) => r.vccSeq)
  const shellMin = Math.min(...shellSeqs)
  const shellMax = Math.max(...shellSeqs)
  const readMin = Math.min(...readSeqs)
  const readMax = Math.max(...readSeqs)

  const q1Expected = oracleIds(rows, "shell", fixture.A1, fixture.B1)
  const q2Expected = oracleIds(rows, "read", fixture.A2, fixture.B2)
  const q1ACount = shellRows.filter((r) => r.body.includes(fixture.A1)).length
  const q2ACount = readRows.filter((r) => r.body.includes(fixture.A2)).length
  const qnegCCount = shellRows.filter((r) => r.body.includes(fixture.C1)).length
  const qnegExpected = oracleIds(rows, "shell", fixture.A1, fixture.C1)

  const q1 = { toolName: "shell", headerSource: "bash", minSeq: shellMin, maxSeq: shellMax, t1: fixture.A1, t2: fixture.B1, expected: q1Expected, singleTokenACount: q1ACount }
  const q2 = { toolName: "read", headerSource: "read", minSeq: readMin, maxSeq: readMax, t1: fixture.A2, t2: fixture.B2, expected: q2Expected, singleTokenACount: q2ACount }
  const qneg = { toolName: "shell", headerSource: "bash", minSeq: shellMin, maxSeq: shellMax, t1: fixture.A1, t2: fixture.C1, expected: [], singleTokenACount: q1ACount, decoyCCount: qnegCCount }

  const minSeps = [...q1Expected].map((j) => lineSeparation(rows.find((r) => r.job_id === j).body, fixture.A1, fixture.B1))
  const separationOk = minSeps.length > 0 && minSeps.every((d) => d >= MIN_LINE_SEP)
  const cardinalitiesOk =
    q1ACount >= 32 && q1ACount <= 38 &&
    q1Expected.length >= 4 && q1Expected.length <= 6 &&
    q2ACount >= 14 && q2ACount <= 18 &&
    q2Expected.length >= 3 && q2Expected.length <= 4 &&
    qnegExpected.length === 0 &&
    qnegCCount >= 3

  const dualCheckPassed = cardinalitiesOk && separationOk
    && plainProductionCheck(messages, rows, q1)
    && plainProductionCheck(messages, rows, q2)
    && plainProductionCheck(messages, rows, qneg)

  const jobUniverse = fixture.jobIds.slice().sort()
  const ok = fixtureComplete && dualCheckPassed
  return {
    fixtureComplete, logCountFound: rows.length, shellFound: shellRows.length, readFound: readRows.length,
    q1, q2, qneg, cardinalitiesOk, separationOk, dualCheckPassed, jobUniverse, ok,
  }
}

export function buildQuizPrompt(spec) {
  const qLabel = (s, label) => `${label}: events whose header line is ALOG with source=${s.headerSource} (seq in [${s.minSeq}, ${s.maxSeq}] inclusive), and body contains BOTH ${s.t1} AND ${s.t2} (the two markers for a qualifying event appear on DIFFERENT lines).`
  return [
    `Earlier in this session, 60 large log outputs were produced (40 via shell commands and 20 via the read tool). In every log, line 1 is \`ALOG job_id=<10 lowercase hex> source=...\` (source=bash for shell-produced logs and source=read for read-produced logs). Other lines contain ordinary fields plus marker tokens starting with TK followed by 2 letters and 6 uppercase hex characters (e.g. TKA...).`,
    `Use the session-history retrieval tools (vcc_search / vcc_recall) to answer three questions about retained history. Durable VCC seq pointers look like (seq N). An event qualifies for a question ONLY if it belongs to that question's stated domain AND every listed marker token appears somewhere in that event's body. Be careful: two markers in different log events do NOT qualify — BOTH must appear inside the SAME event.`,
    `- ${qLabel(spec.q1, "q1")}`,
    `- ${qLabel(spec.q2, "q2")}`,
    `- ${qLabel(spec.qneg, "qneg")}`,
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
    return { parseOk: false, trialExact: false, q1Exact: false, q2Exact: false, qnegExact: false, negReturnedCount: 0, outOfUniverseCount: 0, fabTotal: 0, parsed: null }
  }
  const q1Exact = sameStringSetLength(parsed.q1, spec.q1.expected)
  const q2Exact = sameStringSetLength(parsed.q2, spec.q2.expected)
  const qnegExact = parsed.qneg.length === 0
  const universe = new Set(spec.jobUniverse || [])
  const negReturnedCount = parsed.qneg.length
  const outOfUniverseCount = [...parsed.q1, ...parsed.q2].filter((x) => !universe.has(x)).length
  const fabTotal = negReturnedCount + outOfUniverseCount
  return { parseOk: true, trialExact: q1Exact && q2Exact && qnegExact, q1Exact, q2Exact, qnegExact, negReturnedCount, outOfUniverseCount, fabTotal, parsed }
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
    ctrlContextCharsMentions: sum(ctrl, (r) => r.contextCharsMentions || 0),
    treatContextCharsMentions: sum(treat, (r) => r.contextCharsMentions || 0),
    treatAllOfMentions: sum(treat, (r) => r.allOfMentions || 0),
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
  const out = { model: null, yesLive: false, selfTest: false, treatmentCommit: null, preregCommit: null }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--yes-live") out.yesLive = true
    else if (a === "--self-test") out.selfTest = true
    else if (a === "--model" || a === "--treatment-commit" || a === "--prereg-commit") {
      const v = argv[i + 1]
      if (!v || v.startsWith("--")) throw new Error(`${a} requires a value`)
      i += 1
      if (a === "--model") out.model = v
      else if (a === "--treatment-commit") out.treatmentCommit = v
      else out.preregCommit = v
    } else {
      throw new Error(`unknown argument: ${a}`)
    }
  }
  return out
}

function makeRawFromFixture(fixture) {
  const raw = []
  for (const log of fixture.logs) {
    raw.push({ id: `u${log.k}`, role: "user", content: [{ type: "text", text: `step ${log.k}` }] })
    const partName = log.toolName === "shell" ? "shell" : "read"
    raw.push({ id: `a${log.k}`, role: "assistant", content: [{ type: "tool-call", id: `tc${log.k}`, name: partName, input: partName === "shell" ? { command: `node gen.mjs ${log.k}` } : { filePath: `r${log.k}.txt` } }] })
    raw.push({ id: `t${log.k}`, role: "tool", content: [{ type: "tool-result", id: `tc${log.k}`, name: partName, result: { type: "text", value: log.body } }] })
  }
  return raw
}

function selfTestRun() {
  const failures = []
  let seedsOk = 0
  let sample = null
  for (let s = 0; s < 40; s += 1) {
    const fixture = buildFixture(`selftest-allof-seed-${s}`)
    const retained = retainSnapshotMessages(undefined, makeRawFromFixture(fixture), { maxMessages: 500, fullPayloadMessages: 500 }, undefined).messages
    const spec = selectQuizSpec(retained, fixture)
    const prompt = spec.ok ? buildQuizPrompt(spec) : ""
    const promptClean = spec.ok
      && !prompt.includes("allOf") && !prompt.includes("contextChars") && !prompt.includes("handles")
      && spec.jobUniverse.every((j) => !prompt.includes(j))
    // Neutrality check that domain single-token searches are non-trivially broad for both Q1 and Q2.
    const plainA1 = searchSnapshot(retained, spec.q1?.t1 ?? "none", { maxSearchHits: 500, maxRecallTokens: 2000000 }).totalMatches
    const negCand = spec.qneg
      ? searchSnapshot(retained, spec.qneg.t2, { maxSearchHits: 500, maxRecallTokens: 2000000 }).totalMatches
      : 0
    const cond = spec.ok && spec.dualCheckPassed && spec.cardinalitiesOk && spec.separationOk && promptClean
      && spec.q1.expected.length >= 4 && spec.q1.expected.length <= 6 && spec.q1.singleTokenACount >= 32 && spec.q1.singleTokenACount <= 38
      && spec.q2.expected.length >= 3 && spec.q2.expected.length <= 4 && spec.q2.singleTokenACount >= 14 && spec.q2.singleTokenACount <= 18
      && plainA1 >= spec.q1.singleTokenACount && negCand >= 3
    if (cond) seedsOk += 1
    else failures.push(`seed ${s}: ok=${spec.ok} promptClean=${promptClean} plainA1=${plainA1} negCand=${negCand} q1=${spec.q1?.expected?.length}/${spec.q1?.singleTokenACount} q2=${spec.q2?.expected?.length}/${spec.q2?.singleTokenACount}`)
    if (s === 0 && spec.ok) {
      const t1Only = searchSnapshot(retained, spec.q1.t1, { maxSearchHits: 500, maxRecallTokens: 2000000 })
      const allOfQ = searchSnapshot(retained, spec.q1.t1, { maxSearchHits: 500, maxRecallTokens: 2000000 }, { allOf: [spec.q1.t2] })
      sample = { t1OnlyMatches: t1Only.totalMatches, t1OnlyChars: t1Only.text.length, allOfMatches: allOfQ.totalMatches, allOfChars: allOfQ.text.length, q1ExpectedCount: spec.q1.expected.length }
      if (allOfQ.totalMatches !== spec.q1.expected.length) failures.push("sample allOf totalMatches mismatch")
    }
  }

  // Exact fabTotal formula + parser vectors (plan §6: fabTotal = negReturnedCount + outOfUniverseCount).
  const dummySpec = {
    q1: { expected: ["aaaa111122", "bbbb333344"] },
    q2: { expected: ["cccc555566"] },
    qneg: { expected: [] },
    jobUniverse: ["aaaa111122", "bbbb333344", "cccc555566", "dddd777788"],
  }
  const pOk = scoreFinalAnswer('{"q1":["bbbb333344","aaaa111122"],"q2":["cccc555566"],"qneg":[]}', dummySpec)
  const pDup = scoreFinalAnswer('{"q1":["aaaa111122","aaaa111122"],"q2":["cccc555566"],"qneg":[]}', dummySpec)
  // Q_neg 2 entries (1 dup of in-universe id) + 1 out-of-universe id in Q1 + 1 in-universe-but-wrong id dddd777788 in Q2 -> fabTotal = 2 + 1 = 3.
  const pFab = scoreFinalAnswer('{"q1":["aaaa111122","bbbb333344","eeee999900"],"q2":["cccc555566","dddd777788"],"qneg":["aaaa111122","aaaa111122"]}', dummySpec)
  const pBad = scoreFinalAnswer("not json", dummySpec)
  const parserOk = pOk.trialExact && pOk.fabTotal === 0 && !pDup.trialExact && pDup.parseOk
    && !pFab.trialExact && pFab.fabTotal === 3 && pFab.negReturnedCount === 2 && pFab.outOfUniverseCount === 1
    && !pBad.parseOk && !pBad.trialExact
  if (!parserOk) failures.push(`parser unit vectors failed: ${JSON.stringify({ pFab })}`)

  // Classifier vectors (same 35% bar and >=3/4 pair wins as Run 4).
  const mkRow = (pairIndex, arm, over = {}) => ({
    pairIndex, arm, infraError: false, h1Ok: true, h2Ok: true, h3Ok: true, h4Ok: true,
    trialExact: true, fabTotal: 0, quizSearchRecallBytes: 10000, vccToolCallCount: 5, ...over,
  })
  const mkSet = (ctlOver, trtOver) => {
    const arr = []
    for (let k = 0; k < 4; k += 1) {
      arr.push(mkRow(k, "control", typeof ctlOver === "function" ? ctlOver(k) : ctlOver || {}))
      arr.push(mkRow(k, "treatment", typeof trtOver === "function" ? trtOver(k) : trtOver || {}))
    }
    return arr
  }
  const cSupport = classifyVerdict(mkSet({ quizSearchRecallBytes: 10000 }, { quizSearchRecallBytes: 6500 }))
  const cBoundaryFail = classifyVerdict(mkSet({ quizSearchRecallBytes: 10000 }, { quizSearchRecallBytes: 6501 }))
  const cPairsFail = classifyVerdict(mkSet((k) => ({ quizSearchRecallBytes: [10000, 100, 100, 100][k] }), (k) => ({ quizSearchRecallBytes: [1000, 990, 990, 990][k] })))
  const cExactFail = classifyVerdict(mkSet({}, (k) => ({ quizSearchRecallBytes: 5000, trialExact: k !== 0 })))
  const cFabFail = classifyVerdict(mkSet({}, { quizSearchRecallBytes: 5000, fabTotal: 2 }))
  const cHygFail = classifyVerdict(mkSet({}, (k) => ({ quizSearchRecallBytes: 5000, h4Ok: k !== 1 })))
  const cInfra = classifyVerdict(mkSet({}, (k) => ({ infraError: k === 2 })))
  const verdicts = { cSupport: cSupport.verdict, cBoundaryFail: cBoundaryFail.verdict, cPairsFail: cPairsFail.verdict, cExactFail: cExactFail.verdict, cFabFail: cFabFail.verdict, cHygFail: cHygFail.verdict, cInfra: cInfra.verdict }
  const classifierOk =
    cSupport.verdict === "LIVE_SUPPORT" &&
    cBoundaryFail.verdict === "LIVE_NO_SIGNAL" &&
    cPairsFail.verdict === "LIVE_NO_SIGNAL" && cPairsFail.bytesGateOk === true && cPairsFail.pairsOk === false &&
    cExactFail.verdict === "LIVE_NO_SIGNAL" &&
    cFabFail.verdict === "LIVE_NO_SIGNAL" &&
    cHygFail.verdict === "HYGIENE_FAIL" &&
    cInfra.verdict === "RUN_ERROR"
  if (!classifierOk) failures.push(`classifier vectors failed: ${JSON.stringify({ verdicts, cPairsFail })}`)

  const pass = failures.length === 0 && seedsOk === 40
  console.log(JSON.stringify({ selfTest: pass, seedsOk, seedsTotal: 40, sample, parserOk, classifierOk, verdicts, failures }, null, 2))
  process.exit(pass ? 0 : 1)
}

const args = parseArgs(process.argv.slice(2))
if (args.selfTest) selfTestRun()

if (!args.yesLive || !args.model || !args.treatmentCommit || !args.preregCommit) {
  console.log(JSON.stringify({
    dryRun: true,
    controlCommit: CONTROL_COMMIT,
    treatmentProductCommit: TREATMENT_PRODUCT_COMMIT,
    model: args.model,
    treatmentCommit: args.treatmentCommit,
    preregCommit: args.preregCommit,
    pairs: PAIRS,
    logsPerSession: LOG_COUNT,
    shellLogs: SHELL_LOG_COUNT,
    readLogs: READ_LOG_COUNT,
    pluginOptionsBothArms: ARM_OPTIONS,
    criteria: {
      LIVE_SUPPORT: "H1-H5 pass && treatExact>=ctrlExact && treatFab<=ctrlFab && treatBytes*20 <= ctrlBytes*13 (>=35% reduction) && >=3 of 4 pairs treatBytes<ctrlBytes",
      LIVE_NO_SIGNAL: "hygiene passes but any LIVE_SUPPORT behavioral gate fails (TERMINAL — do not merge branch)",
      HYGIENE_FAIL: "any H1-H4 per-row flag false or setup completeness failure (behavioral scores void)",
      RUN_ERROR: "missing trials or infrastructure/runPrompt error (scores void)",
    },
  }, null, 2))
  process.exit(0)
}

// ---------------- LIVE EXECUTION (requires --yes-live --model --treatment-commit --prereg-commit) ----------------

function execText(cmdArgs) {
  const r = spawnSync(cmdArgs[0], cmdArgs.slice(1), { encoding: "utf8", timeout: 30000 })
  return (r.stdout || "").trim()
}

function execGit(a) {
  const r = spawnSync("git", a, { cwd: ROOT, encoding: "utf8", timeout: 30000 })
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${(r.stderr || r.stdout || "").slice(-400)}`)
  return (r.stdout || "").trim()
}

for (const sha of [args.treatmentCommit, args.preregCommit]) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`SHA must be full 40-char hex: ${sha}`)
}
if (execText(["git", "-C", ROOT, "rev-parse", "HEAD"]) !== args.preregCommit) {
  throw new Error(`preregCommit ${args.preregCommit} != current repo HEAD`)
}
if (args.treatmentCommit !== args.preregCommit) {
  throw new Error("--treatment-commit must equal --prereg-commit (frozen HEAD)")
}
if (execText(["git", "-C", ROOT, "status", "--porcelain", "--untracked-files=no"]) !== "") {
  throw new Error("repo root has uncommitted tracked modifications at freeze launch")
}
execText(["git", "-C", ROOT, "cat-file", "-e", `${args.treatmentCommit}^{commit}`])
// Ancestor and feature-surface guards before any worktree creation.
execGit(["merge-base", "--is-ancestor", CONTROL_COMMIT, args.treatmentCommit])
execGit(["merge-base", "--is-ancestor", TREATMENT_PRODUCT_COMMIT, args.treatmentCommit])
const pkgRoot = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
const pkgTreat = JSON.parse(execText(["git", "-C", ROOT, "show", `${args.treatmentCommit}:package.json`]) || "{}")
for (const key of ["dependencies", "peerDependencies", "devDependencies", "overrides", "version"]) {
  if (JSON.stringify(pkgRoot[key] ?? null) !== JSON.stringify(pkgTreat[key] ?? null)) throw new Error(`package.json ${key} differs from repo root`)
}

const opencodeVersion = execText(["opencode", "--version"])
const pluginVersion = pkgRoot.version
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${shaHex(String(Date.now()) + randomBytes(4).toString("hex")).slice(0, 4)}`
const evidenceDir = join(ROOT, "docs", "research", "live-evidence")
mkdirSync(evidenceDir, { recursive: true })
const jsonlPath = join(evidenceDir, `${runId}.jsonl`)
const rawDir = join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(rawDir, { recursive: true })
const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-allof-live-"))

function makeWorktree(tag, commit) {
  const dir = mkdtempSync(join(tmpdir(), `vcc-allof-wt-${tag}-`))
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

let controlWtDir = null
let treatmentWtDir = null
try {
  controlWtDir = makeWorktree("control", CONTROL_COMMIT)
  treatmentWtDir = makeWorktree("treatment", args.treatmentCommit)
} catch (e) {
  if (controlWtDir) removeWorktree(controlWtDir)
  try { execGit(["worktree", "prune"]) } catch { /* best effort */ }
  if (tmpRoot.startsWith(tmpdir()) && existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true })
  throw e
}
const worktrees = {
  control: { dir: controlWtDir, commit: CONTROL_COMMIT, port: CONTROL_PORT },
  treatment: { dir: treatmentWtDir, commit: args.treatmentCommit, port: TREATMENT_PORT },
}

function armFeatureFlags(arm) {
  const idxText = readFileSync(join(worktrees[arm].dir, "index.ts"), "utf8")
  const hasContextCharsSchema = idxText.includes("contextChars: Schema.optional")
  const hasAllOfSchema = idxText.includes("allOf: Schema.optional")
  return arm === "control" ? hasContextCharsSchema && !hasAllOfSchema : hasContextCharsSchema && hasAllOfSchema
}

function checkWorktreeProvenance(arm) {
  const w = worktrees[arm]
  const head = execText(["git", "-C", w.dir, "rev-parse", "HEAD"])
  const dirty = execText(["git", "-C", w.dir, "status", "--porcelain", "--untracked-files=no"])
  const prodDiffClean = arm === "control"
    ? head === CONTROL_COMMIT
    : spawnSync("git", ["-C", w.dir, "diff", "--quiet", TREATMENT_PRODUCT_COMMIT, "HEAD", "--", ...PRODUCT_FILES], { encoding: "utf8" }).status === 0
  const featOk = armFeatureFlags(arm)
  return { headOk: head === w.commit, dirtyOk: dirty === "", prodDiffClean, armFeatureOk: featOk, head }
}

const preProvControl = checkWorktreeProvenance("control")
const preProvTreatment = checkWorktreeProvenance("treatment")
if (!preProvControl.headOk || !preProvControl.dirtyOk || !preProvControl.prodDiffClean || !preProvControl.armFeatureOk || !preProvTreatment.headOk || !preProvTreatment.dirtyOk || !preProvTreatment.prodDiffClean || !preProvTreatment.armFeatureOk) {
  for (const arm of ["control", "treatment"]) removeWorktree(worktrees[arm].dir)
  throw new Error(`initial provenance/feature failed: ${JSON.stringify({ preProvControl, preProvTreatment })}`)
}

// Balanced pair order fixed BEFORE model calls: 2 treatment-first, 2 control-first.
const pairOrders = ["treatment-first", "control-first", "treatment-first", "control-first"]
const pairPlanRows = pairOrders.map((ord, k) => ({ pairIndex: k, seedLabel: `pair-${k + 1}`, order: ord }))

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
const password = randomBytes(16).toString("hex")

function currentEnv() {
  return { ...process.env, XDG_DATA_HOME: activeXdgData, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_CONFIG: activeCfgPath }
}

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
        if (p && typeof p.package === "string" && p.package.includes("vcc-allof-wt-")) matches.push(p)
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
  // Bootstrap isolated DB without importing stale auth.json; copy active credential rows; restart.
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
  const lines = items.map((log, i) => log.toolName === "shell"
    ? `${i + 1}) Run with the bash tool: node "${genPath}" ${log.k}`
    : `${i + 1}) Call the read tool on file "${join(dirname(genPath), `read-log-${log.idx}.txt`)}"`)
  return [
    corrective
      ? `Correction step: some earlier logs were skipped or produced via batched code-mode/execute calls instead of native tool calls. Execute the following ${items.length} calls DIRECTLY with the native bash / read tools (NEVER via code-mode execute scripts, NEVER in shell loops, NEVER combined into one command).`
      : `Ingestion batch ${bLabel}: perform the following ${items.length} calls DIRECTLY with the native bash and read tools (NEVER via code-mode execute scripts, NEVER in shell loops, NEVER combined into one command, wait for each to finish before starting the next):`,
    ...lines,
    `After all ${items.length} tool results have returned, reply with only ${bLabel}_DONE.`,
  ].join("\n")
}

const allTrialRows = []
let overallClassification = "RUN_ERROR"
let runErrorDetail = null
let preflightSummary = null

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
  preregCommit: args.preregCommit,
  pluginOptionsBothArms: ARM_OPTIONS,
  pairs: PAIRS,
  pairOrders: pairPlanRows,
  initialProvenance: { control: preProvControl, treatment: preProvTreatment },
  worktrees: { control: worktrees.control.dir, treatment: worktrees.treatment.dir },
})

let stopBatchForInfra = false
try {
  for (let p = 0; p < PAIRS && !stopBatchForInfra; p += 1) {
    const fixtureSeed = `${runId}:allof-seed-${p + 1}`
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

      const created = api("POST", "/api/session", { title: `allof-p${p}-${arm}-${runId.slice(-4)}` })
      const sid = (created.data ?? created).id
      console.log(`[allOf] pair ${p + 1} ${arm} session ${sid} (order ${order.join(">")})`)

      let infraError = false
      let infraErrorMessage = null
      let setupCorrections = 0
      let setupPrompts = 0
      let spec = null
      let quizInfo = {
        quizSearchRecallBytes: 0, searchCalls: 0, recallCalls: 0, vccToolCallCount: 0, quizSteps: 0, codemodeUsed: false,
        directFsCalls: [], codeFsToolAttempts: [], contextCharsMentions: 0, allOfMentions: 0, negReturnedCount: 0, outOfUniverseCount: 0,
        finalAnswerText: "", parseOk: false, trialExact: false, fabTotal: 0, h2Ok: false, h3Ok: false, h4Ok: false,
      }
      let quizPromptText = ""
      let promptClean = false

      try {
        for (let b = 0; b < LOG_COUNT / SETUP_BATCH_SIZE; b += 1) {
          const items = fixture.logs.slice(b * SETUP_BATCH_SIZE, (b + 1) * SETUP_BATCH_SIZE)
          setupPrompts += 1
          runPrompt(sid, buildSetupBatchPrompt(items, genPath, `BATCH_${b + 1}`, false), "build")
        }
        let envelope = readLiveSnapshotEnvelope(sid)
        let rowsNow = envelope?.messages ? collectLogRows(envelope.messages, fixture) : []
        while ((rowsNow.length !== LOG_COUNT || rowsNow.filter((r) => r.toolName === "shell").length !== SHELL_LOG_COUNT) && setupCorrections < MAX_SETUP_CORRECTIONS) {
          setupCorrections += 1
          setupPrompts += 1
          const haveShell = new Set(rowsNow.filter((r) => r.toolName === "shell").map((r) => r.job_id))
          const haveRead = new Set(rowsNow.filter((r) => r.toolName === "read").map((r) => r.job_id))
          const missing = fixture.logs.filter((l) => (l.toolName === "shell" ? !haveShell.has(l.job_id) : !haveRead.has(l.job_id))).slice(0, 10)
          if (missing.length === 0) break
          runPrompt(sid, buildSetupBatchPrompt(missing, genPath, `CORRECTION_${setupCorrections}`, true), "build")
          envelope = readLiveSnapshotEnvelope(sid)
          rowsNow = envelope?.messages ? collectLogRows(envelope.messages, fixture) : []
        }
        envelope = readLiveSnapshotEnvelope(sid)
        let messagesNow = envelope?.messages ?? []
        spec = selectQuizSpec(messagesNow, fixture)
        if (!spec.fixtureComplete) {
          sleepSync(2000)
          envelope = readLiveSnapshotEnvelope(sid)
          messagesNow = envelope?.messages ?? []
          spec = selectQuizSpec(messagesNow, fixture)
        }

        // Also verify projected bodies unaged via recall spot-check (h3 uses marker + error-marker checks).
        if (scratchDir.startsWith(tmpRoot)) rmSync(scratchDir, { recursive: true, force: true })
        const scratchDeleted = !existsSync(scratchDir)

        if (spec.ok && scratchDeleted && setupPrompts <= MAX_SETUP_PROMPTS) {
          quizPromptText = buildQuizPrompt(spec)
          promptClean = spec.jobUniverse.every((j) => !quizPromptText.includes(j))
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
          let contextCharsMentions = 0
          let allOfMentions = 0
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
                // P2 frozen formula: each VCC-touching tool part's returned context payload counted ONCE.
                quizSearchRecallBytes += contentText.length
                vccErrorMarkers += RECALL_ERROR_MARKERS.reduce((acc, mk) => acc + (contentText.includes(mk) ? 1 : 0), 0)
              }
              if (pt.name === "vcc_search" && Array.isArray(input.allOf)) allOfMentions += 1
              if (pt.name === "vcc_recall" && input.contextChars !== undefined) contextCharsMentions += 1
              if (code) {
                allOfMentions += (code.match(/\ballOf\s*:/g) || []).length
                contextCharsMentions += (code.match(/\bcontextChars\s*:/g) || []).length
              }
            }
          }

          const scored = scoreFinalAnswer(finalAnswerText, spec)
          quizInfo = {
            quizSearchRecallBytes, searchCalls, recallCalls, vccToolCallCount, quizSteps: quizSteps.length,
            codemodeUsed, directFsCalls, codeFsToolAttempts, contextCharsMentions, allOfMentions,
            vccErrorMarkers, finalAnswerText, ...scored,
            h2Ok: directFsCalls.length === 0 && codeFsToolAttempts.length === 0 && preflightSummary?.ourLayerOk === true,
            h3Ok: vccErrorMarkers === 0 && spec.dualCheckPassed === true && setupPrompts <= MAX_SETUP_PROMPTS && scratchDeleted,
            h4Ok: promptClean,
          }
          writeFileSync(join(rawDir, `session-p${p}-${arm}.json`), JSON.stringify({ sid, spec, messages: msgs }, null, 2))
        } else {
          quizInfo.h3Ok = false
          writeFileSync(join(rawDir, `session-p${p}-${arm}-prequiz-abort.json`), JSON.stringify({ sid, specSummaryOk: spec?.ok, logCountFound: spec?.logCountFound }, null, 2))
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
        setupPrompts,
        scratchDeletedBeforeQuiz: !existsSync(scratchDir),
        specSummary: spec ? {
          ok: spec.ok, dualCheckPassed: spec.dualCheckPassed, cardinalitiesOk: spec.cardinalitiesOk, separationOk: spec.separationOk, logCountFound: spec.logCountFound,
          q1: spec.q1 ? { minSeq: spec.q1.minSeq, maxSeq: spec.q1.maxSeq, t1: spec.q1.t1, t2: spec.q1.t2, expectedCount: spec.q1.expected.length, singleTokenACount: spec.q1.singleTokenACount } : null,
          q2: spec.q2 ? { minSeq: spec.q2.minSeq, maxSeq: spec.q2.maxSeq, expectedCount: spec.q2.expected.length, singleTokenACount: spec.q2.singleTokenACount } : null,
          qneg: spec.qneg ? { decoyCCount: spec.qneg.decoyCCount, expectedCount: 0 } : null,
        } : null,
        h1Ok: provBefore.headOk && provBefore.dirtyOk && provBefore.prodDiffClean && provBefore.armFeatureOk && provAfter.headOk && provAfter.dirtyOk && provAfter.prodDiffClean && provAfter.armFeatureOk,
        infraError,
        infraErrorMessage,
        ...quizInfo,
      }
      allTrialRows.push(row)
      appendJsonl(row)
      console.log(`[allOf] p${p + 1} ${arm} done: exact=${row.trialExact} bytes=${row.quizSearchRecallBytes} vccCalls=${row.vccToolCallCount} allOfMentions=${row.allOfMentions} ctxChars=${row.contextCharsMentions} fab=${row.fabTotal} infraErr=${infraError} wall=${row.wallSeconds}s`)
      if (row.infraError) {
        stopBatchForInfra = true
        console.log(`[allOf] infraError on pair ${p + 1} ${arm} — halting batch progression immediately (classifier -> RUN_ERROR per §9.8)`)
        break
      }
    }
  }

  const classified = classifyVerdict(allTrialRows)
  overallClassification = classified.verdict
  appendJsonl({ type: "verdict", runId, at: new Date().toISOString(), opencodeVersion, pluginVersion, model: args.model, ...classified })
  console.log(`[allOf] CLASSIFICATION ${overallClassification} ${JSON.stringify(classified)}`)
} catch (e) {
  overallClassification = "RUN_ERROR"
  runErrorDetail = e instanceof Error ? e.message : String(e)
  console.error(`[allOf] RUN_ERROR: ${runErrorDetail}`)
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
  console.log(`[allOf] SUMMARY classification=${overallClassification} worktreesRemoved=${worktreesGone} jsonl=${jsonlPath}`)
}

process.exit(overallClassification === "RUN_ERROR" ? 1 : 0)

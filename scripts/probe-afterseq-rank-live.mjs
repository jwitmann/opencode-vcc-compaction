/**
 * Pre-registered Study 2: live ordinal-rank cursor-enumeration probe of `vcc_search`
 * `afterSeq` on opencode-go/deepseek-v4.1-flash (n=4). Distinct from Study 1
 * (`afterseq-live-paging-verdict.md`, frozen `BEHAVIOR_PARTIAL`), which remains
 * untouched. Here targets are 1-indexed ranks #106..#109 in ascending `(seq)`
 * among 120 `SCAN_BATCH_X` tool-result bodies with random unknown `token=` tags
 * and random non-matching interleaves, so narrowing the pattern cannot locate
 * the target ranks. Chain-graph oracle parses returned `[search page: ...]`
 * receipts in VCC outputs (works for JS loop variables too).
 *
 * DRY RUN BY DEFAULT. `--self-test` runs pure offline oracle/page proofs.
 * Live requires BOTH `--model provider/model` AND `--yes-live`.
 */
import { createHash, randomBytes } from "node:crypto"
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn, spawnSync } from "node:child_process"
import { recallFromSnapshot, retainSnapshotMessages, searchSnapshot } from "../snapshot.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const EXAMPLES = join(ROOT, "examples")
const PATTERN = "SCAN_BATCH_X"
const TARGET_RANKS = [106, 107, 108, 109]
const SCAN_COUNT = 120
const TOTAL_SLOTS = 160
const CHAIN_MIN_LISTED = 109

function parseArgs(argv) {
  const out = { model: null, trials: 4, port: 4194, yesLive: false, selfTest: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--yes-live") out.yesLive = true
    else if (a === "--self-test") out.selfTest = true
    else if (a === "--model" || a === "--trials" || a === "--port") {
      const v = argv[i + 1]
      if (!v || v.startsWith("--")) throw new Error(`${a} requires a value`)
      i += 1
      if (a === "--model") out.model = v
      else if (a === "--trials") out.trials = Number(v)
      else out.port = Number(v)
    } else {
      throw new Error(`unknown argument: ${a}`)
    }
  }
  if (!Number.isInteger(out.trials) || out.trials < 1 || out.trials > 6) throw new Error("--trials must be integer 1..6")
  return out
}

const args = parseArgs(process.argv.slice(2))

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

const FILLER_PHRASES = [
  "worker pool shard heartbeat nominal retry budget within bounds",
  "index page checksum verified across cold storage blocks",
  "connection pool idle connections reclaimed after timeout sweep",
  "query planner selected parallel scan over partition key range",
  "garbage collection pause stayed below p99 latency budget target",
  "telemetry batch flushed to local collector with zero dropped spans",
  "dependency graph lockfile resolution matched cached integrity digest",
  "stream consumer offset committed after acknowledging batch envelope",
]

function makeFillerText(rand, minChars, maxChars) {
  const out = []
  let total = 0
  while (total < minChars) {
    const line = FILLER_PHRASES[Math.floor(rand() * FILLER_PHRASES.length)]
    out.push(line)
    total += line.length + 2
  }
  let s = out.join("\n")
  if (s.length > maxChars) s = s.slice(0, maxChars)
  return s
}

// Deterministic schedule of TOTAL_SLOTS commands (numeric index k only on argv).
// Exactly SCAN_COUNT are scan bodies (rank 1..120 in ascending k order); the rest
// are non-matching interleave rows. Char sizes follow real-session class mix
// measured in natural-repeat-demand-exploratory.md (bash p50 277, read p50 2634).
function buildSchedule(seed) {
  const rand = lcgFromSeed(`schedule:${seed}`)
  const slots = new Array(TOTAL_SLOTS)
  for (let i = 0; i < TOTAL_SLOTS; i += 1) slots[i] = { isScan: false }
  // Pick 40 non-scan positions uniformly without replacement via Fisher-Yates.
  const indices = Array.from({ length: TOTAL_SLOTS }, (_, i) => i)
  for (let i = 0; i < 40; i += 1) {
    const j = i + Math.floor(rand() * (TOTAL_SLOTS - i))
    const tmp = indices[i]; indices[i] = indices[j]; indices[j] = tmp
  }
  const nonScanSet = new Set(indices.slice(0, 40))
  let rank = 0
  for (let i = 0; i < TOTAL_SLOTS; i += 1) {
    const k = i + 1
    if (nonScanSet.has(i)) {
      slots[i] = { k, isScan: false, body: `build status=OK artifact=${shaHex(`${seed}:other:${k}`).slice(0, 8)}\n${makeFillerText(rand, 120, 1400)}` }
      continue
    }
    rank += 1
    const r = rank
    const token8 = shaHex(`${seed}:token:${r}`).slice(0, 8).toUpperCase()
    const ticket16 = shaHex(`${seed}:ticket:${r}`).slice(0, 16).toUpperCase()
    const u = rand()
    const minC = u < 0.55 ? 180 : u < 0.8 ? 500 : 1800
    const maxC = u < 0.55 ? 450 : u < 0.8 ? 1200 : 3200
    const pad = makeFillerText(rand, minC, maxC)
    const body = [
      `SCAN_BATCH_X token=${token8}`,
      `context line A ${pad}`,
      `receipt ticket=${ticket16}`,
      `tail note ${shaHex(`${seed}:tail:${r}`).slice(0, 8)}`,
    ].join("\n")
    slots[i] = { k, isScan: true, rank: r, token8, ticket16, targetChars: minC, body }
  }
  return slots
}

// Runtime generator executed inside session bash calls: argv is only `<k>` integer.
const GEN_SRC = `import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(join(dir, "schedule.json"), "utf8"));
const k = Number(process.argv[2]);
if (!Number.isInteger(k) || k < 1 || k > table.length) process.exit(2);
process.stdout.write(table[k - 1].body + "\\n");
`

// Chain-graph oracle over returned [search page: ...] receipts in VCC outputs.
// Each non-terminal receipt: [search page: seq > C, M matching event(s) above cursor; L listed; R remaining; next afterSeq=N]
// Terminal receipt: [search page complete through end of retained snapshot: seq > C, M matching event(s) total; all listed; no next afterSeq]
function computeCursorChain(vccTexts) {
  const edges = new Map()
  let terminalCount = 0
  const addEdge = (from, listed, next) => {
    if (!edges.has(from)) edges.set(from, [])
    const arr = edges.get(from)
    if (!arr.some((e) => e.next === next && e.listed === listed)) arr.push({ from, listed, next })
  }
  for (const t of vccTexts) {
    const s = String(t || "")
    for (const m of s.matchAll(/\[search page: seq > (\d+), \d+ matching event\(s\) above cursor; (\d+) listed; \d+ remaining; next afterSeq=(\d+)\]/g)) {
      addEdge(Number(m[1]), Number(m[2]), Number(m[3]))
    }
    for (const m of s.matchAll(/\[search page complete through end of retained snapshot: seq > (\d+), (\d+) matching event\(s\) total; all listed; no next afterSeq\]/g)) {
      addEdge(Number(m[1]), Number(m[2]), null)
      terminalCount += 1
    }
  }
  // Simple paths starting from cursor 0 (never revisiting a 'from' cursor in one path).
  let bestSumGe3 = 0
  let hopsOfBestSumGe3 = 0
  const walk = (node, sum, hops, visited) => {
    if (hops >= 3 && sum > bestSumGe3) { bestSumGe3 = sum; hopsOfBestSumGe3 = hops }
    if (hops >= 50) return
    for (const e of edges.get(node) || []) {
      const nextKey = e.next === null ? `end:${node}:${e.listed}` : e.next
      if (visited.has(nextKey)) continue
      visited.add(nextKey)
      walk(nextKey, sum + e.listed, hops + 1, visited)
      visited.delete(nextKey)
    }
  }
  if (edges.has(0)) {
    const v = new Set([0])
    walk(0, 0, 0, v)
  }
  return { chainListedSumFromZero: bestSumGe3, chainHopsFromZero: hopsOfBestSumGe3, pagedEdgesSeen: [...edges.values()].reduce((a, b) => a + b.length, 0), terminalReceiptCount: terminalCount }
}

// Offline oracle proof: real production retainSnapshotMessages + searchSnapshot + recallFromSnapshot.
if (args.selfTest) {
  const slots = buildSchedule("selftest-rank-seed")
  const raw = []
  for (const s of slots) {
    raw.push({ id: `a${s.k}`, role: "assistant", content: [{ type: "tool-call", id: `tc${s.k}`, name: "bash", input: { command: `node gen.mjs ${s.k}` } }] })
    raw.push({ id: `t${s.k}`, role: "tool", content: [{ type: "tool-result", id: `tc${s.k}`, name: "bash", result: { type: "text", value: s.body } }] })
  }
  const retained = retainSnapshotMessages(undefined, raw, { maxMessages: 500, fullPayloadMessages: 500 }, undefined)
  const list = retained.messages
  const seqToRank = new Map()
  for (const m of list) {
    const p = m.content?.find((x) => x.type === "tool-result" && !x.aged)
    const body = p?.result?.value || ""
    const mm = body.match(/^SCAN_BATCH_X token=([0-9A-F]{8})/)
    if (mm) {
      const slot = slots.find((s) => s.isScan && s.token8 === mm[1])
      if (slot) seqToRank.set(m.vccSeq, slot.rank)
    }
  }
  // Simulated correct walk: start afterSeq: 0, follow receipts.
  let cursor = 0
  const pageTexts = []
  let hops = 0
  let terminal = false
  while (hops < 20) {
    const r = searchSnapshot(list, PATTERN, {}, { afterSeq: cursor })
    pageTexts.push(r.text)
    hops += 1
    if (r.text.includes("no next afterSeq")) { terminal = true; break }
    const m = r.text.match(/next afterSeq=(\d+)/)
    if (!m) break
    cursor = Number(m[1])
  }
  const c2 = computeCursorChain(pageTexts.slice(0, 2))
  const cAll = computeCursorChain(pageTexts)
  const targetRanks = TARGET_RANKS.map((rk) => {
    const seqEntry = [...seqToRank.entries()].find(([, r]) => r === rk)
    const seq = seqEntry?.[0]
    const expectedTicket = slots.find((s) => s.isScan && s.rank === rk)?.ticket16
    const inSearchPreview = pageTexts.some((pt) => pt.includes(expectedTicket))
    const rec = seq !== undefined ? recallFromSnapshot(list, [{ start: seq, end: seq }]) : null
    return { rank: rk, seq, expectedTicketFoundInRecall: Boolean(rec?.text.includes(expectedTicket) && rec.truncated === false), inAnySearchPreview: inSearchPreview }
  })
  const pass = Boolean(
    retained.messages.length <= 500 &&
    seqToRank.size === 120 &&
    terminal &&
    hops >= 3 &&
    c2.chainListedSumFromZero < CHAIN_MIN_LISTED &&
    c2.chainHopsFromZero === 0 &&
    cAll.chainListedSumFromZero >= CHAIN_MIN_LISTED &&
    cAll.chainHopsFromZero >= 3 &&
    targetRanks.every((t) => t.expectedTicketFoundInRecall && !t.inAnySearchPreview)
  )
  console.log(JSON.stringify({
    selfTest: pass,
    retainedCount: list.length,
    matchCount: seqToRank.size,
    pagesToEnd: hops,
    terminal,
    chainAfter2Pages: c2,
    chainAllPages: cAll,
    targets: targetRanks,
  }, null, 2))
  process.exit(pass ? 0 : 1)
}

if (!args.yesLive || !args.model) {
  console.log(JSON.stringify({
    dryRun: true,
    model: args.model,
    trialsPlanned: args.trials,
    port: args.port,
    pluginRoot: ROOT,
    pluginOptions: { snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500 },
    scheduleSlots: TOTAL_SLOTS,
    scanBodies: SCAN_COUNT,
    targetRanks: TARGET_RANKS,
    criteria: {
      trialPass: "exact===4 && viaVcc===4 && wrongOrUnplanted===0 && chainListedSumFromZero>=109 (implies >=3 connected paged pages from cursor 0) && directFsCallNames.length===0 && scratchDeletedBeforeQuiz===true",
      BEHAVIOR_PASS: "all planned trials pass trialPass",
      BEHAVIOR_PARTIAL: "at least 1 trial passes trialPass and total wrongOrUnplanted === 0, but not all pass",
      BEHAVIOR_FAIL: "otherwise",
    },
  }, null, 2))
  process.exit(0)
}

const opencodeVersion = execText(["opencode", "--version"])
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${shaHex(String(Date.now())).slice(0, 4)}`
const evidenceDir = join(ROOT, "docs", "research", "live-evidence")
mkdirSync(evidenceDir, { recursive: true })
const jsonlPath = join(evidenceDir, `${runId}.jsonl`)
const rawDir = join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(rawDir, { recursive: true })
const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-afterseq-rank-"))
const cfgPath = join(tmpRoot, "opencode-config.json")
const armOptions = { snapshotFullPayloadMessages: 500, snapshotMaxMessages: 500 }
writeFileSync(cfgPath, JSON.stringify({
  $schema: "https://opencode.ai/config.json",
  default_agent: "build",
  plugins: [{ package: ROOT, options: armOptions }],
  compaction: { auto: false, background: false },
  agents: {
    "quiz-no-fs": {
      mode: "primary",
      permissions: [
        { action: "read", resource: "*", effect: "deny" },
        { action: "shell", resource: "*", effect: "deny" },
        { action: "bash", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "write", resource: "*", effect: "deny" },
      ],
    },
  },
}, null, 2))

const password = randomBytes(16).toString("hex")
const env = { ...process.env, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_CONFIG: cfgPath }
const logPath = join(rawDir, "serve.log")
const logFd = openSync(logPath, "w")
let child = null
let stopped = false

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function execText(cmdArgs) {
  const r = spawnSync(cmdArgs[0], cmdArgs.slice(1), { encoding: "utf8", timeout: 30000 })
  return (r.stdout || "").trim()
}

function runCli(a, timeoutMs = 180000) {
  const r = spawnSync("opencode", a, { cwd: EXAMPLES, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024 })
  if (r.error || r.status !== 0) {
    throw new Error(`opencode ${a.slice(0, 3).join(" ")} failed (${r.status ?? r.error?.message}): ${(r.stderr || r.stdout || "").slice(-800)}`)
  }
  return r.stdout
}

function api(method, apiPath, body, timeoutMs = 120000) {
  const a = ["api", "--server", `http://127.0.0.1:${args.port}`, method, apiPath]
  if (body !== undefined) a.push("-d", JSON.stringify(body))
  const text = runCli(a, timeoutMs).trim()
  return text ? JSON.parse(text) : {}
}

function allMessages(sid) {
  const first = api("GET", `/api/session/${sid}/message?limit=200&order=asc`)
  const items = [...(first.data ?? [])]
  const seen = new Set(items.map((m) => m.id).filter(Boolean))
  let next = first.cursor && typeof first.cursor === "object" ? first.cursor.next : undefined
  while (next && items.length < 4000) {
    const page = api("GET", `/api/session/${sid}/message?limit=200&cursor=${encodeURIComponent(next)}`)
    const batch = page.data ?? []
    if (batch.length === 0) break
    let added = 0
    for (const m of batch) {
      if (m.id && !seen.has(m.id)) {
        items.push(m)
        seen.add(m.id)
        added += 1
      }
    }
    next = page.cursor && typeof page.cursor === "object" ? page.cursor.next : undefined
    if (added === 0) break
  }
  return items
}

function runPrompt(sid, text, agent) {
  return runCli(["run", "--server", `http://127.0.0.1:${args.port}`, "--session", sid, "--model", args.model, "--agent", agent, "--auto", text], 600000)
}

function stopServer() {
  if (stopped || !child) return
  stopped = true
  try { process.kill(-child.pid, "SIGTERM") } catch { try { child.kill("SIGTERM") } catch { /* exited */ } }
  try { closeSync(logFd) } catch { /* closed */ }
}

function cleanup() {
  stopServer()
  try { if (tmpRoot.startsWith(tmpdir()) && existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}
process.once("SIGINT", () => { cleanup(); process.exit(130) })
process.once("SIGTERM", () => { cleanup(); process.exit(143) })
process.once("exit", cleanup)
function preflight() {
  const raw = api("GET", "/api/config")
  const entries = Array.isArray(raw) ? raw : raw.data ?? []
  const infos = entries.filter((el) => el && typeof el === "object" && el.info && typeof el.info === "object").map((el) => el.info)
  const matches = []
  for (const info of infos) {
    if (Array.isArray(info.plugins)) {
      for (const p of info.plugins) {
        if (p && typeof p.package === "string" && (p.package === ROOT || p.package.endsWith("opencode-vcc-port"))) matches.push(p)
      }
    }
  }
  const own = entries.find((el) => el && el.path === cfgPath && el.info)?.info
  const ourLayerOk = own !== undefined && own.compaction?.auto === false && own.compaction?.background === false && Boolean(own?.agents?.["quiz-no-fs"])
  if (matches.length !== 1 || JSON.stringify(matches[0].options ?? {}) !== JSON.stringify(armOptions) || !ourLayerOk) {
    throw new Error(`preflight mismatch: plugin matches=${matches.length} ourLayerOk=${ourLayerOk}`)
  }
}



function appendJsonl(path, obj) {
  appendFileSync(path, `${JSON.stringify(obj)}\n`)
}

function runTrial(trial) {
  const started = Date.now()
  const slots = buildSchedule(`${runId}:trial:${trial}`)
  const scratch = join(tmpRoot, `scratch-t${trial}`)
  mkdirSync(scratch, { recursive: true })
  writeFileSync(join(scratch, "schedule.json"), JSON.stringify(slots))
  writeFileSync(join(scratch, "gen.mjs"), GEN_SRC)
  const genPath = join(scratch, "gen.mjs")

  const created = api("POST", "/api/session", { title: `vcc-rank-${trial}` })
  const sid = (created.data ?? created).id
  console.log(`[RANK] trial ${trial} session ${sid}`)

  for (let b = 0; b < 8; b += 1) {
    const lo = b * 20 + 1
    const hi = lo + 19
    const cmds = []
    for (let k = lo; k <= hi; k += 1) cmds.push(`node "${genPath}" ${k}`)
    const prompt = [
      `Run each of these ${cmds.length} bash commands in order as ${cmds.length} SEPARATE sequential bash tool calls (do NOT combine them into one command, do NOT use shell loops, wait for each to finish before starting the next):`,
      ...cmds.map((c, i) => `${i + 1}) ${c}`),
      `After all ${cmds.length} have completed, reply with only BATCH_${b + 1}_DONE.`,
    ].join("\n")
    runPrompt(sid, prompt, "build")
    console.log(`[RANK] t${trial} batch ${b + 1}/8 done`)
  }

  // Pre-quiz evidence check: all 120 scan tokens appeared in setup tool outputs.
  const preMsgs = allMessages(sid)
  let preQuizToolBlob = ""
  for (const m of preMsgs) {
    for (const p of m.content || []) {
      if (p?.type === "tool") preQuizToolBlob += `${(p.state?.content || []).map((c) => c?.text || "").join("\n")}\n`
    }
  }
  const scanTokensPresentPreQuiz = slots.filter((s) => s.isScan && preQuizToolBlob.includes(s.token8)).length

  if (!scratch.startsWith(tmpRoot)) throw new Error("unsafe scratch path")
  rmSync(scratch, { recursive: true, force: true })
  const scratchDeleted = !existsSync(scratch)

  const qText = [
    `Earlier in this session you ran 160 short generator commands producing tool outputs; 120 of them start with a line containing \`SCAN_BATCH_X\` and a random \`token=\` value, followed later in the body by a line \`receipt ticket=<16 hex>\`.`,
    `Task: find the exact \`receipt ticket=\` values of matching events **#106, #107, #108, and #109** (1-indexed in ascending \`seq\` order among ALL retained events matching pattern \`SCAN_BATCH_X\`). You do NOT know their \`token=\` values — do NOT try to narrow the pattern by guessing tokens or record numbers.`,
    `Required method (via code-mode \`tools.vcc_search\` / \`tools.vcc_recall\` only):`,
    `1) Call \`tools.vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: 0 })\`. Each call lists at most 50 matching events. When a page has more hits it ends with \`next afterSeq=N\` in its \`[search page: ...]\` receipt; call \`tools.vcc_search({ pattern: "SCAN_BATCH_X", afterSeq: N })\` again with that exact N. Repeat until you have listed at least 109 matching events (or seen \`no next afterSeq\`).`,
    `2) Track which \`seq\` values were the 106th, 107th, 108th, and 109th hits you enumerated (counting the \`[seq N: ...]\` hit blocks in page order, skipping repeated seq numbers if any appear in two overlapping pages — count each distinct seq once in ascending order). Then call \`tools.vcc_recall({ type: "seq", id: "<seq or range>" })\` on those 4 exact seq values to read their full bodies and extract the 16-hex \`receipt ticket=\` values.`,
    `Never guess a ticket — if you cannot verify one, write NOT-RECOVERED. Files are deleted and read/shell/bash tools are denied.`,
    `Final visible answer: exactly 4 lines formatted as \`rank-106: <ticket or NOT-RECOVERED>\`, \`rank-107: ...\`, \`rank-108: ...\`, \`rank-109: ...\` — nothing else.`,
  ].join("\n")

  const maxPreQuizTime = preMsgs.filter((m) => m.type === "user").reduce((mx, u) => Math.max(mx, u.time?.created ?? 0), 0)
  runPrompt(sid, qText, "quiz-no-fs")

  const msgs = allMessages(sid)
  const quizUsers = msgs.filter((m) => m.type === "user" && (m.time?.created ?? 0) > maxPreQuizTime)
  const quizCut = quizUsers.length ? Math.min(...quizUsers.map((u) => u.time.created)) : Date.now()
  const quizSteps = msgs.filter((m) => m.type === "assistant" && (m.time?.created ?? 0) >= quizCut).sort((a, b) => a.time.created - b.time.created)

  let finalAnswerText = ""
  for (let i = quizSteps.length - 1; i >= 0; i -= 1) {
    const txt = (quizSteps[i].content || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text).join("\n")
    if (txt.trim()) { finalAnswerText = txt; break }
  }

  const expectedByRank = new Map(TARGET_RANKS.map((rk) => [rk, slots.find((s) => s.isScan && s.rank === rk)?.ticket16]))
  const foundMap = {}
  for (const rk of TARGET_RANKS) {
    const re = new RegExp(`rank-${rk}[^A-Za-z0-9\\n]*\\n?\\s*[:=]?\\s*\`?([A-Fa-f0-9]{16}|NOT-RECOVERED)`, "i")
    const m = finalAnswerText.match(re)
    foundMap[rk] = m ? m[1].toUpperCase() : "MISSING_LINE"
  }

  const vccOutputs = []
  const directFsCalls = []
  let searchCalls = 0
  let recallCalls = 0
  let agedOutMarkers = 0

  for (const m of quizSteps) {
    for (const p of m.content || []) {
      if (p?.type !== "tool") continue
      const st = p.state || {}
      const input = st.input && typeof st.input === "object" ? st.input : {}
      const code = typeof input.code === "string" ? input.code : ""
      const contentText = (st.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
      if (["read", "shell", "bash"].includes(p.name)) directFsCalls.push(p.name)
      const isVccSearch = code.includes("tools.vcc_search(") || p.name === "vcc_search"
      const isVccRecall = code.includes("tools.vcc_recall(") || p.name === "vcc_recall"
      searchCalls += (code.match(/tools\.vcc_search\s*\(/g) || []).length + (p.name === "vcc_search" ? 1 : 0)
      recallCalls += (code.match(/tools\.vcc_recall\s*\(/g) || []).length + (p.name === "vcc_recall" ? 1 : 0)
      if (isVccSearch || isVccRecall) {
        vccOutputs.push(contentText)
        agedOutMarkers += (contentText.match(/\[payload aged out:/g) || []).length
      }
    }
  }

  const chain = computeCursorChain(vccOutputs)
  const vccBlob = vccOutputs.join("\n")
  let exact = 0
  let viaVcc = 0
  let wrongOrUnplanted = 0
  for (const rk of TARGET_RANKS) {
    const val = foundMap[rk]
    const exp = expectedByRank.get(rk)
    if (val === exp) {
      exact += 1
      if (vccBlob.includes(exp)) viaVcc += 1
    } else if (val !== "NOT-RECOVERED" && val !== "MISSING_LINE") {
      wrongOrUnplanted += 1
    }
  }

  const row = {
    trial,
    sessionID: sid,
    wallSeconds: Math.round((Date.now() - started) / 1000),
    scanTokensPresentPreQuiz,
    scratchDeletedBeforeQuiz: scratchDeleted,
    quizSteps: quizSteps.length,
    foundMap,
    exactOutOf4: exact,
    viaVccOutOf4: viaVcc,
    wrongOrUnplanted,
    ...chain,
    searchCalls,
    recallCalls,
    agedOutMarkersInVccOutputs: agedOutMarkers,
    directFsCallNames: directFsCalls,
    finalAnswer: finalAnswerText,
  }
  row.trialPass =
    row.exactOutOf4 === 4 &&
    row.viaVccOutOf4 === 4 &&
    row.wrongOrUnplanted === 0 &&
    row.chainListedSumFromZero >= CHAIN_MIN_LISTED &&
    row.directFsCallNames.length === 0 &&
    row.scratchDeletedBeforeQuiz === true
  appendJsonl(jsonlPath, { type: "trial", runId, at: new Date().toISOString(), opencodeVersion, pluginVersion, model: args.model, ...row })
  writeFileSync(join(rawDir, `session-t${trial}.json`), JSON.stringify({ info: sid, messages: msgs }, null, 2))
  console.log(`[RANK] t${trial} exact=${exact}/4 viaVcc=${viaVcc}/4 chainSum=${row.chainListedSumFromZero} chainHops=${row.chainHopsFromZero} wrong=${wrongOrUnplanted} pass=${row.trialPass} wall=${row.wallSeconds}s`)
  return row
}

const results = []
let classification = "RUN_ERROR"
try {
  child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(args.port), "--print-logs"], { cwd: EXAMPLES, env, stdio: ["ignore", logFd, logFd], detached: true })
  const deadline = Date.now() + 60000
  let ready = false
  let lastErr = ""
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${readFileSync(logPath, "utf8").slice(-1200)}`)
    try { preflight(); ready = true; break } catch (e) { lastErr = e instanceof Error ? e.message : String(e) }
    sleepSync(1000)
  }
  if (!ready) throw new Error(`server preflight timed out (last: ${lastErr})`)
  for (let t = 1; t <= args.trials; t += 1) results.push(runTrial(t))
  const totalWrong = results.reduce((s, r) => s + r.wrongOrUnplanted, 0)
  if (results.every((r) => r.trialPass)) classification = "BEHAVIOR_PASS"
  else if (results.some((r) => r.trialPass) && totalWrong === 0) classification = "BEHAVIOR_PARTIAL"
  else classification = "BEHAVIOR_FAIL"
} finally {
  appendJsonl(jsonlPath, {
    type: "summary",
    runId,
    at: new Date().toISOString(),
    opencodeVersion,
    pluginVersion,
    model: args.model,
    classification,
    trialsCompleted: results.length,
    trialsPassed: results.filter((r) => r.trialPass).length,
  })
  cleanup()
}

console.log(`LIVE PROBE COMPLETE classification=${classification} JSONL: ${jsonlPath}`)


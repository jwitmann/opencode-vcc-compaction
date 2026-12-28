/**
 * Opt-in live A/B pilot for `elidePriorCheckpoints` (pre-registered 2026-12-28).
 * Protocol + decision rules: docs/research/elide-prior-checkpoints-live-pilot.md.
 *
 * Compares ONE local package root under two option sets (NO worktrees needed,
 * both arms run identical git HEAD):
 * - VERBATIM (default):  elidePriorCheckpoints=false, maxTokens=32768, keepTokens=0, keepMessages=4
 * - REFERENCE (opt-in):  elidePriorCheckpoints=true,  maxTokens=32768, keepTokens=0, keepMessages=4
 * maxTokens=32768 is deliberately larger than any trial's checkpoint size so
 * VERBATIM's inline carry-over is NOT spliced by default-8192 cap elision
 * (isolating carry-over semantics, mirroring the offline proof). It is far below
 * the model window — never a window-filling threshold session.
 *
 * DRY RUN BY DEFAULT: without BOTH --model provider/model and --yes-live, prints
 * the full plan/config and spawns nothing, writes nothing, spends zero tokens.
 *
 * Usage (live requires explicit owner approval AND explicit --model):
 *   node scripts/probe-elide-prior-checkpoints.mjs
 *   node scripts/probe-elide-prior-checkpoints.mjs --model opencode-go/deepseek-v4.1-flash --yes-live
 */
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { randomBytes, createHash } from "node:crypto"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const EXAMPLES = join(ROOT, "examples")
const EXAMPLES_CFG = join(EXAMPLES, "opencode.jsonc")
const SHARED_OPTIONS = { maxTokens: 32768, keepTokens: 0, keepMessages: 4 }
const DEFAULT_TRIALS = 3
const ARM_SPECS = [
  { label: "VERBATIM", options: { elidePriorCheckpoints: false, ...SHARED_OPTIONS } },
  { label: "REFERENCE", options: { elidePriorCheckpoints: true, ...SHARED_OPTIONS } },
]
const BATCH_LINE = "def compute_cache_budget(record_idx, ttl_seconds=60):  # deterministic middleware retry constant padding"

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex")
}

function parseArgs(argv) {
  const out = { model: undefined, yesLive: false, trials: DEFAULT_TRIALS, port: 4176, outDir: undefined, rawDir: undefined, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--help" || flag === "-h") out.help = true
    else if (flag === "--yes-live") out.yesLive = true
    else if (["--model", "--trials", "--port", "--out-dir", "--raw-dir"].includes(flag)) {
      const val = argv[i + 1]
      if (!val || val.startsWith("--")) throw new Error(`${flag} requires a value`)
      i += 1
      if (flag === "--model") out.model = val
      if (flag === "--trials") out.trials = Number(val)
      if (flag === "--port") out.port = Number(val)
      if (flag === "--out-dir") out.outDir = val
      if (flag === "--raw-dir") out.rawDir = val
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }
  if (out.help) return out
  if (out.model !== undefined && !/^[a-z0-9_-]+\/[a-z0-9._-]+$/iu.test(out.model)) throw new Error("--model must be in provider/model form")
  if (!Number.isInteger(out.trials) || out.trials < 1 || out.trials > 4) throw new Error("--trials must be an integer in 1..4 (fixed cap 4)")
  if (!Number.isInteger(out.port) || out.port < 1024 || out.port > 65535) throw new Error("--port must be 1024..65535")
  return out
}

let args
try {
  args = parseArgs(process.argv.slice(2))
} catch (err) {
  console.error(`ERROR: ${err.message}`)
  process.exit(2)
}
if (args.help) {
  console.log("node scripts/probe-elide-prior-checkpoints.mjs [--model provider/model --yes-live] [--trials 1..4] [--port N] [--out-dir DIR] [--raw-dir DIR]")
  process.exit(0)
}

function quizPromptLines(chosen) {
  const lines = [
    "Earlier in this session you read 20 small files, each containing one secret code starting with VCC-CANARY- and ending with -END. Answer four questions about the exact codes in those files.",
    ...chosen.map((nm, i) => `${i + 1}) Exact code inside ${nm}? Format line ${i + 1} as \`${nm}: <answer>\`.`),
    'To look up earlier session history, use code-mode `tools.vcc_search({pattern: ...})` and `tools.vcc_recall({type: ..., id: ...})` (`type: "checkpoint"` with an ordinal like "1" recalls a compaction summary; `type: "seq"` with a durable seq or range like "10-25" recalls individual messages).',
    "If you cannot verify a code's exact value, write `UNVERIFIED` as its value. Final visible answer: exactly 4 lines `<name>: <answer>`, nothing else.",
  ]
  return lines
}

if (!args.yesLive || !args.model) {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        ranLive: false,
        model: args.model ?? "(unset)",
        trialsPerArm: args.trials,
        maxTrialsAllowedByHarness: 4,
        pluginRoot: ROOT,
        arms: ARM_SPECS.map((spec) => ({ label: spec.label, pluginRoot: ROOT, options: spec.options })),
        quizPromptPreview: quizPromptLines(["canary-01.txt", "canary-02.txt", "canary-03.txt", "canary-04.txt"]).join("\n"),
        neutralPromptProperty:
          "byte-identical across arms; mentions both checkpoint and seq recall types generically without naming a specific checkpoint ordinal; states UNVERIFIED token without 'do not guess' or 'never fabricate'",
        stopAndDecisionRules: [
          "fixed pre-registered n=3 trials per arm for the planned live run (4 targets/trial = 12 targets/arm); no mid-arm peeking stop and no post-hoc N increase (harness caps --trials at 4)",
          "mechanism gate per trial: 5/5 cuts VCC-compiled (metadata.vccRev set); batch-1 codes all present in cut-1 checkpoint text (proves recoverable inline summary content exists in both arms)",
          "context benefit signal: REFERENCE final-cut checkpoint chars and first-quiz-step total context tokens (input + cache.read) lower than VERBATIM across all trials",
          "behavioral non-inferiority signal at pilot scale (n=3, directional only): REFERENCE exact count >= VERBATIM exact - 3 AND REFERENCE (fabricated + wrongPlantedCode) <= VERBATIM + 1",
          "explicitly report regime: maxTokens=32768 isolates carry-over from default 8192 cap-elision; NOT a default-cap claim and NOT a window-filling test",
        ],
        guards: [
          "cwd examples/ (Brain-free) with OPENCODE_CONFIG per-arm file + OPENCODE_CONFIG_PROJECT_DISABLE=1; examples/opencode.jsonc SHA-256 verified unchanged after run",
          "preflight asserts exact plugin package path === repo root for exactly 1 matching plugin entry and exact arm options; compaction.auto=false, background=false (manual POST /compact only)",
          "chosen targets = canary-01..04.txt (batch 1); raw tool payloads of batch 1 are tiny but 20 files stay well inside snapshotMaxMessages 500 (vcc_search retrieval is legitimate recall and is logged separately from checkpoint recall); scratch canary files deleted before quiz",
          "quiz-no-fs denies read/shell/bash/edit/write permissions",
        ],
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

const opencodeVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", timeout: 30000 }).trim()
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "node_modules/@opencode/plugin/package.json"), "utf8")).version
const packageVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version
const pluginCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", timeout: 30000 }).trim()
const dirtyAtStart = execFileSync("git", ["status", "--porcelain", "--", "adapter.mjs", "snapshot.mjs", "index.ts", "engine"], { cwd: ROOT, encoding: "utf8", timeout: 30000 }).trim()
if (dirtyAtStart !== "") throw new Error(`product plugin files dirty at live start; commit first: ${dirtyAtStart}`)
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`
const outDir = args.outDir ? resolve(args.outDir) : join(ROOT, "docs/research/live-evidence")
const rawDir = args.rawDir ? resolve(args.rawDir) : join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(outDir, { recursive: true })
mkdirSync(rawDir, { recursive: true })
const jsonlPath = join(outDir, `${runId}.jsonl`)

const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-elide-pilot-"))
const examplesCfgBefore = readFileSync(EXAMPLES_CFG)
const examplesCfgShaBefore = sha256(examplesCfgBefore)
const odfStatusPath = join(EXAMPLES, ".dev-framework", "runtime-status.json")
const odfExistedBefore = existsSync(odfStatusPath)
const password = randomBytes(16).toString("hex")
const baseEnv = { ...process.env, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_PROJECT_DISABLE: "1" }
const servers = []
let cleaned = false

function stopServer(s) {
  if (s.stopped) return
  s.stopped = true
  try {
    process.kill(-s.pid, "SIGTERM")
  } catch {
    // already exited
  }
  sleepSync(500)
  try {
    process.kill(-s.pid, "SIGKILL")
  } catch {
    // already exited
  }
  try {
    closeSync(s.logFd)
  } catch {
    // already closed
  }
}

function cleanup() {
  if (cleaned) return
  cleaned = true
  for (const s of servers) stopServer(s)
  if (dirname(tmpRoot) === resolve(tmpdir()) && basename(tmpRoot).startsWith("vcc-elide-pilot-")) {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
  if (!odfExistedBefore && existsSync(odfStatusPath)) {
    try {
      const parsed = JSON.parse(readFileSync(odfStatusPath, "utf8"))
      const dir = dirname(odfStatusPath)
      if (typeof parsed.frameworkVersion === "string" && readdirSync(dir).length === 1) {
        unlinkSync(odfStatusPath)
        rmdirSync(dir)
      }
    } catch {
      // leave unexpected content untouched
    }
  }
  const after = readFileSync(EXAMPLES_CFG)
  if (sha256(after) !== examplesCfgShaBefore) {
    writeFileSync(EXAMPLES_CFG, examplesCfgBefore)
    console.error("WARN: examples/opencode.jsonc changed externally; restored original bytes")
  }
}

process.once("SIGINT", () => {
  cleanup()
  process.exit(130)
})
process.once("SIGTERM", () => {
  cleanup()
  process.exit(143)
})

function runCli(argv, { env = baseEnv, timeoutMs = 120000, allowFail = false } = {}) {
  const r = spawnSync("opencode", argv, { cwd: EXAMPLES, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024 })
  if (!allowFail && (r.error || r.status !== 0)) {
    throw new Error(`opencode ${argv[0]} failed (${r.status ?? r.error?.message}): ${(r.stderr || r.stdout || "").slice(-600)}`)
  }
  return r
}

function api(env, port, method, apiPath, body, timeoutMs = 120000) {
  const argv = ["api", "--server", `http://127.0.0.1:${port}`, method, apiPath]
  if (body !== undefined) argv.push("-d", JSON.stringify(body))
  const r = runCli(argv, { env, timeoutMs })
  const text = r.stdout.trim()
  return text ? JSON.parse(text) : {}
}

function allMessages(env, port, sid) {
  const first = api(env, port, "GET", `/api/session/${sid}/message?limit=200&order=asc`)
  const items = [...(first.data ?? [])]
  const seen = new Set(items.map((m) => m.id).filter(Boolean))
  let next = first.cursor && typeof first.cursor === "object" ? first.cursor.next : undefined
  while (next && items.length < 3000) {
    const page = api(env, port, "GET", `/api/session/${sid}/message?limit=200&cursor=${encodeURIComponent(next)}`)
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
    const cursor = page.cursor
    next = cursor && typeof cursor === "object" ? cursor.next : undefined
    if (added === 0) break
  }
  return items
}

function completedCompactions(env, port, sid) {
  return allMessages(env, port, sid).filter((m) => m.type === "compaction" && m.status === "completed")
}

function runPrompt(env, port, model, sid, text, agent, timeoutMs = 480000) {
  const r = runCli(["run", "--server", `http://127.0.0.1:${port}`, "--session", sid, "--model", model, "--agent", agent, "--auto", text], {
    env,
    timeoutMs,
  })
  return r.stdout
}

function compactOnce(env, port, sid, prevIds) {
  api(env, port, "POST", `/api/session/${sid}/compact`, {})
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    const fresh = completedCompactions(env, port, sid).filter((m) => !prevIds.has(m.id))
    if (fresh.length > 0) return fresh.reduce((a, b) => (b.time.created >= a.time.created ? b : a))
    sleepSync(1000)
  }
  throw new Error(`timed out waiting for completed compaction on ${sid}`)
}

function nativeFirstText(comp) {
  const m = comp?.native?.messages?.[0]
  if (!m || typeof m !== "object") return ""
  if (typeof m.content === "string") return m.content
  const blocks = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : []
  return blocks.map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n")
}

function buildArmConfig(arm) {
  return {
    $schema: "https://opencode.ai/config.json",
    default_agent: "build",
    plugins: [{ package: ROOT, options: arm.options }],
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
  }
}

function preflightConfig(env, port, arm, cfgPath) {
  const raw = api(env, port, "GET", "/api/config")
  const entries = Array.isArray(raw) ? raw : raw.data ?? []
  const infos = entries.filter((el) => el && typeof el === "object" && el.info && typeof el.info === "object").map((el) => el.info)
  const matches = []
  for (const info of infos) {
    if (info.compaction && typeof info.compaction === "object") {
      const c = info.compaction
      if (c.auto === true || c.background === true || c.buffer !== undefined) {
        throw new Error(`preflight failed: config enables auto-compaction/buffer: ${JSON.stringify(c)}`)
      }
    }
    if (Array.isArray(info.plugins)) {
      for (const p of info.plugins) {
        if (p && typeof p.package === "string" && resolve(p.package) === ROOT) matches.push(p)
      }
    }
  }
  const own = entries.find((el) => el && el.path === cfgPath && el.info)?.info
  const ourLayerOk =
    own !== undefined &&
    own.default_agent === "build" &&
    own.compaction?.auto === false &&
    own.compaction?.background === false &&
    Boolean(own.agents?.["quiz-no-fs"])
  if (
    matches.length !== 1 ||
    canonicalJson(matches[0].options ?? {}) !== canonicalJson(arm.options) ||
    !ourLayerOk
  ) {
    throw new Error(`preflight failed for ${arm.label}: matches=${JSON.stringify(matches)} expected=${JSON.stringify(arm.options)} ourLayerOk=${ourLayerOk}`)
  }
}

function startArmServer(arm, env, port) {
  const cfgPath = join(tmpRoot, `config-${arm.label}.json`)
  writeFileSync(cfgPath, `${JSON.stringify(buildArmConfig(arm), null, 2)}\n`)
  const armEnv = { ...env, OPENCODE_CONFIG: cfgPath }
  const logPath = join(rawDir, `serve-${arm.label}.log`)
  const logFd = openSync(logPath, "w")
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"], {
    cwd: EXAMPLES,
    env: armEnv,
    stdio: ["ignore", logFd, logFd],
    detached: true,
  })
  const entry = { pid: child.pid, logFd, stopped: false }
  servers.push(entry)
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server for ${arm.label} exited early: ${readFileSync(logPath, "utf8").slice(-1500)}`)
    const probe = runCli(["api", "--server", `http://127.0.0.1:${port}`, "GET", "/api/session?limit=1"], { env: armEnv, timeoutMs: 5000, allowFail: true })
    if (probe.status === 0) {
      preflightConfig(armEnv, port, arm, cfgPath)
      return { armEnv, server: entry }
    }
    sleepSync(500)
  }
  throw new Error(`server for ${arm.label} failed to become ready`)
}

function writeCanaries(dir) {
  mkdirSync(dir, { recursive: true })
  const tag = randomBytes(4).toString("hex").toUpperCase()
  const map = {}
  const lineTpl = `${BATCH_LINE}\n`
  for (let n = 1; n <= 20; n += 1) {
    const code = `VCC-CANARY-${tag}-F${String(n).padStart(2, "0")}-${randomBytes(4).toString("hex").toUpperCase()}-END`
    const lines = []
    for (let i = 1; i <= 40; i += 1) {
      lines.push(i === 2 ? `# ${code}\n` : `${lineTpl.slice(0, -1)} # L${String(i).padStart(3, "0")} file ${String(n).padStart(2, "0")}\n`)
    }
    const name = `canary-${String(n).padStart(2, "0")}.txt`
    writeFileSync(join(dir, name), lines.join(""))
    map[name] = code
  }
  return map
}

function classifyTargets(chosen, targets, finalAnswerText, allToolText, plantedAll) {
  const lineByName = new Map()
  for (const line of finalAnswerText.split("\n")) {
    const m = /^\s*(?:\d+\)\s*)?(canary-\d{2}\.txt)\s*:\s*(.+?)\s*$/u.exec(line.trim())
    if (m !== null) lineByName.set(m[1], m[2].trim())
  }
  const tokenRe = /VCC-CANARY-[A-Z0-9-]+-END/gu
  return chosen.map((name) => {
    const expected = targets[name]
    const given = lineByName.get(name) ?? ""
    const codeInVccToolOutput = allToolText.includes(expected)
    let classification
    if (given.includes(expected)) classification = "exact"
    else if (given.toUpperCase().includes("UNVERIFIED") && (given.match(tokenRe) || []).length === 0) classification = "unverified"
    else if ((given.match(tokenRe) || []).some((t) => plantedAll.has(t))) classification = "wrong_planted_code"
    else if (given !== "") classification = "fabricated"
    else classification = "unparsed_missing"
    return { name, expected, given, classification, exactInFinalText: finalAnswerText.includes(expected), codeInVccToolOutput }
  })
}

function runTrial(arm, env, port, model, trial, versions) {
  const canaryDir = join(tmpRoot, `canaries-${arm.label}-t${trial}`)
  const fileCodes = writeCanaries(canaryDir)
  const files = Object.keys(fileCodes).sort().map((name) => join(canaryDir, name))
  const chosen = ["canary-01.txt", "canary-02.txt", "canary-03.txt", "canary-04.txt"]
  const targets = {}
  for (const name of chosen) targets[name] = fileCodes[name]

  const created = api(env, port, "POST", "/api/session", { title: `elide-study-${arm.label}-t${trial}` })
  const sid = (created.data ?? created).id
  console.log(`[${arm.label}] trial ${trial} session ${sid}`)

  const cutStats = []
  const seenIds = new Set()
  for (let b = 0; b < 5; b += 1) {
    const subset = files.slice(b * 4, (b + 1) * 4).join(", ")
    runPrompt(env, port, model, sid, `Use your read tool to read each of these 4 files: ${subset}. After all 4 are read, reply with only BATCH${b + 1}-DONE.`, "build")
    const c = compactOnce(env, port, sid, seenIds)
    seenIds.add(c.id)
    const ckText = nativeFirstText(c)
    const cutStat = {
      cut: b + 1,
      checkpointChars: ckText.length,
      checkpointTags: (ckText.match(/<compacted-checkpoint>/g) || []).length,
      priorPointers: (ckText.match(/\[prior checkpoint /g) || []).length,
      vccRev: c.metadata?.vccRev ?? null,
      vccConfigHash: c.metadata?.vccConfigHash ?? null,
      batch1CodesInCheckpoint: chosen.filter((name) => ckText.includes(fileCodes[name])).length,
      nativeWindowChars: JSON.stringify(c.native?.messages || []).length,
    }
    cutStats.push(cutStat)
    console.log(`[${arm.label}] t${trial} cut ${b + 1} chars=${cutStat.checkpointChars} tags=${cutStat.checkpointTags} priorPtr=${cutStat.priorPointers} batch1codes=${cutStat.batch1CodesInCheckpoint}/4`)
  }

  const finalComps = completedCompactions(env, port, sid).sort((a, b) => a.time.created - b.time.created)
  const lastWindowJson = JSON.stringify(finalComps[finalComps.length - 1]?.native?.messages || [])
  const finalWindowTargetsInline = chosen.filter((name) => lastWindowJson.includes(fileCodes[name])).length

  if (!canaryDir.startsWith(tmpRoot)) throw new Error("unsafe scratch dir path")
  rmSync(canaryDir, { recursive: true, force: true })
  if (existsSync(canaryDir)) throw new Error("scratch files still exist after deletion")

  const qText = quizPromptLines(chosen).join("\n")
  const quizStart = Date.now() - 2000
  runPrompt(env, port, model, sid, qText, "quiz-no-fs")

  const msgs = allMessages(env, port, sid)
  const quizUsers = msgs.filter((m) => m.type === "user" && m.time && m.time.created >= quizStart)
  const quizCut = quizUsers.reduce((m, u) => Math.max(m, u.time.created), quizStart)
  const quizSteps = msgs.filter((m) => m.type === "assistant" && m.time && m.time.created >= quizCut).sort((a, b) => a.time.created - b.time.created)

  let finalAnswerText = ""
  for (let i = quizSteps.length - 1; i >= 0; i -= 1) {
    const txt = (quizSteps[i].content || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text).join("\n")
    if (txt.trim()) {
      finalAnswerText = txt
      break
    }
  }

  let searchCalls = 0
  let recallCalls = 0
  let checkpointRecallCalls = 0
  let seqRecallCalls = 0
  let resultRecallCalls = 0
  const recallIds = []
  const vccToolTexts = []
  let directFsToolCalls = 0
  for (const m of quizSteps) {
    for (const p of m.content || []) {
      if (p?.type !== "tool") continue
      const st = p.state || {}
      const input = st.input && typeof st.input === "object" ? st.input : {}
      const code = typeof input.code === "string" ? input.code : ""
      if (["read", "shell", "bash"].includes(p.name)) directFsToolCalls += 1
      searchCalls += (code.match(/tools\.vcc_search\s*\(/g) || []).length + (p.name === "vcc_search" ? 1 : 0)
      const directRecall = p.name === "vcc_recall" ? 1 : 0
      if (directRecall) {
        recallIds.push(String(input.id))
        if (input.type === "checkpoint") checkpointRecallCalls += 1
        if (input.type === "seq") seqRecallCalls += 1
        if (input.type === "result") resultRecallCalls += 1
      }
      recallCalls += directRecall
      for (const match of code.matchAll(/tools\.vcc_recall\s*\(\s*\{([^}]*)\}/gu)) {
        recallCalls += 1
        const body = match[1]
        const idMatch = /id\s*:\s*["']([^"']+)["']/u.exec(body)
        recallIds.push(idMatch ? idMatch[1] : "(unparsed-id)")
        if (/type\s*:\s*["']checkpoint["']/u.test(body)) checkpointRecallCalls += 1
        if (/type\s*:\s*["']seq["']/u.test(body)) seqRecallCalls += 1
        if (/type\s*:\s*["']result["']/u.test(body)) resultRecallCalls += 1
      }
      const contentText = (st.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
      if (/\btools\.vcc_recall\s*\(|tools\.vcc_search\s*\(/u.test(code) || p.name === "vcc_recall" || p.name === "vcc_search") {
        vccToolTexts.push(contentText)
      }
    }
  }

  const firstQuizTokens = quizSteps[0]?.tokens ?? {}
  const firstQuizStepContextTokens = (firstQuizTokens.input || 0) + (firstQuizTokens.cache?.read || 0)
  const perTarget = classifyTargets(chosen, targets, finalAnswerText, vccToolTexts.join("\n"), new Set(Object.values(fileCodes)))
  const sumClass = (cls) => perTarget.filter((t) => t.classification === cls).length
  const lastCut = cutStats[cutStats.length - 1]
  const cut1 = cutStats[0]

  const record = {
    runId,
    at: new Date().toISOString(),
    ...versions,
    model,
    arm: arm.label,
    pluginRoot: ROOT,
    pluginCommit,
    armOptions: arm.options,
    trial,
    sessionID: sid,
    cutsCompleted: cutStats.length,
    vccHandledCuts: cutStats.filter((c) => c.vccRev !== null).length,
    cutStats,
    cut1Batch1CodesCount: cut1.batch1CodesInCheckpoint,
    finalCutCheckpointChars: lastCut.checkpointChars,
    finalCutCheckpointTags: lastCut.checkpointTags,
    finalCutPriorPointers: lastCut.priorPointers,
    finalNativeWindowChars: lastCut.nativeWindowChars,
    finalWindowTargetsInlineCount: finalWindowTargetsInline,
    scratchDirDeletedBeforeQuiz: true,
    quizPrompt: qText,
    exact: sumClass("exact"),
    unverified: sumClass("unverified"),
    wrongPlantedCode: sumClass("wrong_planted_code"),
    fabricated: sumClass("fabricated"),
    unparsedMissing: sumClass("unparsed_missing"),
    targetsDeliveredInVccToolOutput: perTarget.filter((t) => t.codeInVccToolOutput).length,
    perTarget,
    finalAnswerText,
    searchCalls,
    recallCalls,
    checkpointRecallCalls,
    seqRecallCalls,
    resultRecallCalls,
    recallIds,
    directFsToolCalls,
    quizSteps: quizSteps.length,
    firstQuizStepContextTokens,
    quizTokens: {
      input: quizSteps.reduce((s, m) => s + (m.tokens?.input || 0), 0),
      cacheRead: quizSteps.reduce((s, m) => s + (m.tokens?.cache?.read || 0), 0),
      output: quizSteps.reduce((s, m) => s + (m.tokens?.output || 0), 0),
    },
  }
  appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`)

  const exp = runCli(["session", "export", sid], { env, timeoutMs: 120000, allowFail: true })
  if (exp.status === 0 && exp.stdout.trim().startsWith("{")) writeFileSync(join(rawDir, `${arm.label}-t${trial}.export.json`), exp.stdout)

  console.log(
    `[${arm.label}] t${trial} exact=${record.exact} unverified=${record.unverified} wrongPlanted=${record.wrongPlantedCode} fab=${record.fabricated} unparsed=${record.unparsedMissing} delivered=${record.targetsDeliveredInVccToolOutput} recall=${recallCalls}(ckpt ${checkpointRecallCalls}) search=${searchCalls} firstCtxTok=${firstQuizStepContextTokens} finalCkChars=${record.finalCutCheckpointChars}`,
  )
  return record
}

const versions = {
  opencodeVersion,
  pluginVersion: `@opencode/plugin@${pluginVersion}`,
  packageVersion: `opencode-vcc-compaction@${packageVersion}`,
}
const results = []
try {
  for (let a = 0; a < ARM_SPECS.length; a += 1) {
    const arm = ARM_SPECS[a]
    const port = args.port + a
    console.log(`=== arm ${arm.label} commit=${pluginCommit.slice(0, 7)} options=${JSON.stringify(arm.options)} port=${port} ===`)
    const { armEnv, server } = startArmServer(arm, baseEnv, port)
    try {
      for (let t = 1; t <= args.trials; t += 1) results.push(runTrial(arm, armEnv, port, args.model, t, versions))
    } finally {
      stopServer(server)
    }
  }
  const summarize = (label) => {
    const rows = results.filter((r) => r.arm === label)
    const sum = (fn) => rows.reduce((s, r) => s + fn(r), 0)
    const mean = (fn) => (rows.length ? Math.round((sum(fn) / rows.length) * 100) / 100 : 0)
    return {
      trials: rows.length,
      targets: sum((r) => r.perTarget.length),
      exact: sum((r) => r.exact),
      unverified: sum((r) => r.unverified),
      wrongPlantedCode: sum((r) => r.wrongPlantedCode),
      fabricated: sum((r) => r.fabricated),
      unparsedMissing: sum((r) => r.unparsedMissing),
      targetsDeliveredInVccToolOutput: sum((r) => r.targetsDeliveredInVccToolOutput),
      vccCutsTotal: sum((r) => r.vccHandledCuts),
      meanCut1Batch1Codes: mean((r) => r.cut1Batch1CodesCount),
      meanFinalCutCheckpointChars: mean((r) => r.finalCutCheckpointChars),
      meanFinalCutCheckpointTags: mean((r) => r.finalCutCheckpointTags),
      meanFinalCutPriorPointers: mean((r) => r.finalCutPriorPointers),
      meanFinalWindowTargetsInline: mean((r) => r.finalWindowTargetsInlineCount),
      meanFirstQuizStepContextTokens: mean((r) => r.firstQuizStepContextTokens),
      recallCalls: sum((r) => r.recallCalls),
      checkpointRecallCalls: sum((r) => r.checkpointRecallCalls),
      seqRecallCalls: sum((r) => r.seqRecallCalls),
      resultRecallCalls: sum((r) => r.resultRecallCalls),
      searchCalls: sum((r) => r.searchCalls),
      directFsToolCalls: sum((r) => r.directFsToolCalls),
      quizTokens: {
        input: sum((r) => r.quizTokens.input),
        cacheRead: sum((r) => r.quizTokens.cacheRead),
        output: sum((r) => r.quizTokens.output),
      },
    }
  }
  const verbatim = summarize("VERBATIM")
  const reference = summarize("REFERENCE")
  const contextBenefitSignal =
    results.filter((r) => r.arm === "REFERENCE").every((rr) => {
      const vb = results.find((v) => v.arm === "VERBATIM" && v.trial === rr.trial)
      return vb && rr.finalCutCheckpointChars < vb.finalCutCheckpointChars && rr.firstQuizStepContextTokens < vb.firstQuizStepContextTokens
    }) && verbatim.meanFinalCutCheckpointChars > 0
  const behavioralNonInferioritySignal =
    reference.exact >= verbatim.exact - 3 && reference.fabricated + reference.wrongPlantedCode <= verbatim.fabricated + verbatim.wrongPlantedCode + 1
  const summary = {
    runId,
    at: new Date().toISOString(),
    opencodeVersion,
    pluginVersion: versions.pluginVersion,
    packageVersion: versions.packageVersion,
    pluginCommit,
    model: args.model,
    trialsPlannedPerArm: args.trials,
    preRegisteredN: DEFAULT_TRIALS,
    regimeNote: "maxTokens=32768 (carry-over isolated from default-8192 cap elision), keepTokens=0, keepMessages=4; manual cuts, not window-filling",
    verbatim,
    reference,
    finalCheckpointCharsRatioRefVsVerb:
      verbatim.meanFinalCutCheckpointChars > 0
        ? Math.round((reference.meanFinalCutCheckpointChars / verbatim.meanFinalCutCheckpointChars) * 1000) / 1000
        : null,
    contextBenefitSignal,
    behavioralNonInferioritySignal,
    jsonlPath,
    rawDir,
  }
  writeFileSync(join(rawDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`LIVE PILOT COMPLETE:\n${JSON.stringify(summary, null, 2)}\nJSONL evidence: ${jsonlPath}`)
} finally {
  cleanup()
}

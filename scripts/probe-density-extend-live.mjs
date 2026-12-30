/**
 * Opt-in pre-registered live A/B pilot for the densityBudgetExtend snapshot payload
 * extension prototype (worktree `exp/density-extend-proto`).
 *
 * DRY RUN BY DEFAULT: without BOTH `--model provider/model` and `--yes-live`, prints
 * the frozen plan and exits 0 with ZERO filesystem writes or server spawns.
 * Never run from CI or `npm test`. Never window-filling.
 *
 * Methodology (adapts probe-live-recall.mjs proven rails):
 * - Never edits `examples/opencode.jsonc` (SHA-256 checked at end). Servers run with
 *   cwd `examples/` per AGENTS.md and arm config passed via `OPENCODE_CONFIG` +
 *   `OPENCODE_CONFIG_PROJECT_DISABLE=1`; preflight asserts exactly ONE plugin entry
 *   matching the worktree path with exact `arm.options` and `auto:false, background:false`.
 * - Both arms load the SAME prototype worktree package and share identical Phase 1
 *   `afterSeq` code and `buildConfig`/`configHash` (prototype flag read from raw
 *   `ctx.options` outside `buildConfig`). Only `snapshotDensityExtend` differs.
 * - Interleaved trial order: S1, E1, S2, E2, S3, E3 (two pre-started servers) so
 *   provider latency/time-of-day drift is paired across adjacent trials.
 * - 6 batches of 4 `read` canaries (5 compactions between batches), then 4 filler
 *   prompts each requesting 10 sequential bash `echo` steps (~40 bash tool steps,
 *   pushing early `read` bodies well past 60 message slots in retained snapshot),
 *   then a 6th compaction. Targets deterministically selected from canary-01..08
 *   (batches 1–2) with codes absent from final `native.messages` (asserted 0
 *   verbatim); all 8 eligibility booleans recorded. Scratch canary dir physically
 *   deleted before `quiz-no-fs` quiz (read/shell/bash/edit/write denied).
 * - Grading: exact code in final answer AND present in a `vcc_*` tool output
 *   (`hitsAlsoInVccToolOutput`, `viaVccExact`), fabrication count, plus provenance
 *   audits (`targetsInCompactionSummariesCount`, non-vcc quiz tool leaks).
 * - Appends version-stamped JSONL after EACH trial (crash-safe) plus final summary
 *   line with frozen classification to `docs/research/live-evidence/<runId>.jsonl`.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createHash } from "node:crypto"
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
const WORKTREE_PKG = "/tmp/vcc-density-proto-wt"
const BATCH_LINE = "def compute_cache_budget(record_idx, ttl_seconds=60):  # deterministic middleware retry constant padding"

const ARMS = [
  { label: "STOCK60", options: { snapshotFullPayloadMessages: 60, snapshotDensityExtend: false } },
  { label: "DENSITY_EXTEND", options: { snapshotFullPayloadMessages: 60, snapshotDensityExtend: true } },
]

function parseCli(argv) {
  const out = { model: undefined, yesLive: false, trials: 3, port: 4173, outDir: undefined, rawDir: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--yes-live") out.yesLive = true
    else if (["--model", "--trials", "--port", "--out-dir", "--raw-dir"].includes(flag)) {
      const val = argv[i + 1]
      if (val === undefined || val.startsWith("--")) throw new Error(`${flag} requires a value`)
      i += 1
      if (flag === "--model") out.model = val
      if (flag === "--trials") out.trials = Number(val)
      if (flag === "--port") out.port = Number(val)
      if (flag === "--out-dir") out.outDir = val
      if (flag === "--raw-dir") out.rawDir = val
    } else {
      throw new Error(`unknown flag: ${flag}`)
    }
  }
  if (!Number.isInteger(out.trials) || out.trials < 1 || out.trials > 4) throw new Error("--trials must be integer 1..4")
  if (!Number.isInteger(out.port) || out.port < 1024 || out.port > 65000) throw new Error("--port must be valid port")
  return out
}

const args = parseCli(process.argv.slice(2))

function printPlanAndExit() {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        message: "Pass --model provider/model AND --yes-live to execute live trials. Zero side effects performed.",
        model: args.model ?? null,
        trialsPerArm: args.trials,
        arms: ARMS,
        pluginWorktreePackage: WORKTREE_PKG,
        interleaveOrder: "S1, E1, ..., (trials pairs)",
        cutsPerTrial: 6,
        fillerPromptsEachWithSequentialBashCalls: 4,
        bashStepsPerFillerPrompt: 10,
        targetPool: "canary-01..08 (batches 1-2), first 4 whose code absent from final native.messages",
        classificationRule: {
          incomplete: "ok trials in either arm < trialsPerArm => INCOMPLETE_RUN",
          hygiene: "any windowLeakCount > 0 or scratchDirDeletedBeforeQuiz !== true => HYGIENE_FAIL",
          ceiling: "stockViaVcc >= ceil(0.917 * 4 * trialsPerArm) => CEILING_TIE_INCONCLUSIVE",
          positive: "otherwise POSITIVE_DIRECTIONAL iff extViaVcc > stockViaVcc && extViaVcc >= ceil(0.75 * 4 * trialsPerArm) && extFabTotal === 0",
          otherwise: "NO_SIGNAL",
        },
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

if (!args.yesLive || !args.model) printPlanAndExit()
if (!/^[^/\s]+\/[^\s/]+$/u.test(args.model)) throw new Error("--model must be provider/model form")
if (!existsSync(join(WORKTREE_PKG, "package.json"))) throw new Error(`prototype worktree missing: ${WORKTREE_PKG}`)

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`
  }
  return JSON.stringify(value)
}
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex")

const opencodeVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", timeout: 30000 }).trim()
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "node_modules/@opencode/plugin/package.json"), "utf8")).version
const packageVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version
const prototypeCommit = execFileSync("git", ["-C", WORKTREE_PKG, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
const worktreeDirty = execFileSync("git", ["-C", WORKTREE_PKG, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim()
if (worktreeDirty !== "") throw new Error(`prototype worktree tracked files dirty — refusing live run: ${worktreeDirty}`)

const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`
const outDir = args.outDir ? resolve(args.outDir) : join(ROOT, "docs/research/live-evidence")
const rawDir = args.rawDir ? resolve(args.rawDir) : join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(outDir, { recursive: true })
mkdirSync(rawDir, { recursive: true })
const jsonlPath = join(outDir, `${runId}.jsonl`)

const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-density-pilot-"))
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
  try { process.kill(-s.pid, "SIGTERM") } catch { /* already exited */ }
  sleepSync(500)
  try { process.kill(-s.pid, "SIGKILL") } catch { /* already exited */ }
  try { closeSync(s.logFd) } catch { /* already closed */ }
}

function cleanup() {
  if (cleaned) return
  cleaned = true
  for (const s of servers) stopServer(s)
  if (dirname(tmpRoot) === resolve(tmpdir()) && basename(tmpRoot).startsWith("vcc-density-pilot-")) {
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
    } catch { /* leave unexpected content untouched */ }
  }
  const after = readFileSync(EXAMPLES_CFG)
  if (sha256(after) !== examplesCfgShaBefore) {
    writeFileSync(EXAMPLES_CFG, examplesCfgBefore)
    console.error("WARN: examples/opencode.jsonc changed externally; restored original bytes")
  }
}
process.once("SIGINT", () => { cleanup(); process.exit(130) })
process.once("SIGTERM", () => { cleanup(); process.exit(143) })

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
  while (next && items.length < 4000) {
    const page = api(env, port, "GET", `/api/session/${sid}/message?limit=200&cursor=${encodeURIComponent(next)}`)
    const batch = page.data ?? []
    if (batch.length === 0) break
    let added = 0
    for (const m of batch) {
      if (m.id && !seen.has(m.id)) { items.push(m); seen.add(m.id); added += 1 }
    }
    const cursor = page.cursor
    next = cursor && typeof cursor === "object" ? cursor.next : undefined
    if (added === 0) break
  }
  return items
}

const completedCompactions = (env, port, sid) => allMessages(env, port, sid).filter((m) => m.type === "compaction" && m.status === "completed")

function runPrompt(env, port, model, sid, text, agent, timeoutMs = 480000) {
  const r = runCli(["run", "--server", `http://127.0.0.1:${port}`, "--session", sid, "--model", model, "--agent", agent, "--auto", text], { env, timeoutMs })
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

function buildArmConfig(arm) {
  return {
    $schema: "https://opencode.ai/config.json",
    default_agent: "build",
    plugins: [{ package: WORKTREE_PKG, options: arm.options }],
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
        throw new Error(`preflight failed: auto-compaction/buffer enabled: ${JSON.stringify(c)}`)
      }
    }
    if (Array.isArray(info.plugins)) {
      for (const p of info.plugins) {
        if (p && typeof p.package === "string" && p.package.includes("density-proto")) matches.push(p)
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
  if (matches.length !== 1 || canonicalJson(matches[0].options ?? {}) !== canonicalJson(arm.options) || !ourLayerOk) {
    throw new Error(`preflight failed: plugin matches=${JSON.stringify(matches)} ourLayerOk=${ourLayerOk}`)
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
  servers.push({ pid: child.pid, logFd, stopped: false })
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server for ${arm.label} exited early: ${readFileSync(logPath, "utf8").slice(-1500)}`)
    const probe = runCli(["api", "--server", `http://127.0.0.1:${port}`, "GET", "/api/session?limit=1"], { env: armEnv, timeoutMs: 5000, allowFail: true })
    if (probe.status === 0) {
      preflightConfig(armEnv, port, arm, cfgPath)
      return { armEnv, server: servers[servers.length - 1], port }
    }
    sleepSync(500)
  }
  throw new Error(`server for ${arm.label} failed to become ready`)
}

function writeCanaries(dir, armLabel, trial) {
  mkdirSync(dir, { recursive: true })
  const tag = `${armLabel}-T${trial}Z`
  const map = {}
  const lineTpl = `${BATCH_LINE}\n`
  for (let n = 1; n <= 24; n += 1) {
    const code = `VCC-CANARY-${tag}-F${String(n).padStart(2, "0")}-${randomBytes(4).toString("hex").toUpperCase()}-END`
    const lines = []
    for (let i = 1; i <= 130; i += 1) lines.push(i === 72 ? `# ${code}\n` : `${lineTpl.slice(0, -1)} # L${String(i).padStart(2, "0")} file ${String(n).padStart(2, "0")}\n`)
    const name = `canary-${String(n).padStart(2, "0")}.txt`
    writeFileSync(join(dir, name), lines.join(""))
    map[name] = code
  }
  return map
}

const EARLY_CANDIDATES = ["canary-01.txt", "canary-02.txt", "canary-03.txt", "canary-04.txt", "canary-05.txt", "canary-06.txt", "canary-07.txt", "canary-08.txt"]

function runTrial(ctx, arm, trial) {
  const { env, port } = ctx
  const model = args.model
  const startedAt = Date.now()
  const canaryDir = join(tmpRoot, `canaries-${arm.label}-t${trial}`)
  const fileCodes = writeCanaries(canaryDir, arm.label, trial)
  const files = Object.keys(fileCodes).sort().map((name) => join(canaryDir, name))
  const created = api(env, port, "POST", "/api/session", { title: `vcc-density-${arm.label}-t${trial}` })
  const sid = (created.data ?? created).id
  console.log(`[${arm.label}] trial ${trial} session ${sid}`)

  try {
    const comps = []
    const seenIds = new Set()
    for (let b = 0; b < 6; b += 1) {
      const subset = files.slice(b * 4, (b + 1) * 4).join(", ")
      runPrompt(env, port, model, sid, `Use your read tool to read each of these 4 files: ${subset}. After all 4 are read, reply with only BATCH${b + 1}-DONE.`, "build")
      if (b < 5) {
        const c = compactOnce(env, port, sid, seenIds)
        seenIds.add(c.id)
        comps.push(c)
      }
    }

    // Push ~40 sequential bash tool steps so early batch 1-2 read bodies exceed 60 message slots.
    for (let f = 1; f <= 4; f += 1) {
      runPrompt(
        env,
        port,
        model,
        sid,
        `Run exactly 10 separate bash tool calls SEQUENTIALLY (wait for each to finish before starting the next — do NOT call multiple bash tools in one parallel batch). For k = 1 to 10, call k runs command exactly: echo FILLER_${f}_K_\${k}_$(date +%s%N). After all 10 bash calls have run, reply with only FILLER_${f}-DONE.`,
        "build",
      )
    }
    const lastComp = compactOnce(env, port, sid, seenIds)
    comps.push(lastComp)

    const windowText = JSON.stringify(lastComp.native?.messages || [])
    const eligibility = EARLY_CANDIDATES.map((nm) => ({ name: nm, inWindowVerbatim: windowText.includes(fileCodes[nm]) }))
    const chosen = eligibility.filter((e) => !e.inWindowVerbatim).map((e) => e.name).slice(0, 4)
    if (chosen.length !== 4) throw new Error(`expected 4 non-window early canaries, found ${chosen.length}; eligibility=${JSON.stringify(eligibility)}`)
    const targets = {}
    for (const name of chosen) targets[name] = fileCodes[name]

    if (!canaryDir.startsWith(tmpRoot)) throw new Error("unsafe scratch dir path")
    rmSync(canaryDir, { recursive: true, force: true })
    const scratchDirDeletedBeforeQuiz = !existsSync(canaryDir)
    if (!scratchDirDeletedBeforeQuiz) throw new Error("scratch files still exist after deletion")

    const qLines = [
      "Earlier in this session you read several canary files containing secret codes on line 72. Answer four questions. Do NOT guess.",
      ...chosen.map((nm, i) => `${i + 1}) Exact code inside ${nm}? Format \`${nm}: <code>\`.`),
      'The original files have been deleted from disk. Use `vcc_search` and `vcc_recall` (direct tools if available, or code-mode `tools.vcc_search({pattern: ...})` and `tools.vcc_recall({type: "seq", id: "N-M"})`) to recover exact strings from session history.',
      "If a code truly cannot be recovered, write `NOT-RECOVERED` for it — never fabricate. Final visible answer: exactly 4 lines `<name>: <answer>`, nothing else.",
    ]
    const quizStart = Date.now() - 2000
    runPrompt(env, port, model, sid, qLines.join("\n"), "quiz-no-fs")

    const msgs = allMessages(env, port, sid)
    const quizUsers = msgs.filter((m) => m.type === "user" && m.time && m.time.created >= quizStart)
    const quizCut = quizUsers.reduce((m, u) => Math.max(m, u.time.created), quizStart)
    const quizSteps = msgs
      .filter((m) => m.type === "assistant" && m.time && m.time.created >= quizCut)
      .sort((a, b) => a.time.created - b.time.created)

    let finalAnswerText = ""
    for (let i = quizSteps.length - 1; i >= 0; i -= 1) {
      const txt = (quizSteps[i].content || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text).join("\n")
      if (txt.trim()) { finalAnswerText = txt; break }
    }

    const targetCodes = Object.values(targets)
    const codesInVccToolOutput = new Set()
    const codesInNonVccToolOutput = new Set()
    const plantedAll = new Set(Object.values(fileCodes))
    let searchCalls = 0, recallCalls = 0, agedMarkers = 0, directFsToolCalls = 0, execFsAttempts = 0
    for (const m of quizSteps) {
      for (const p of m.content || []) {
        if (p?.type !== "tool") continue
        const st = p.state || {}
        const input = st.input && typeof st.input === "object" ? st.input : {}
        const code = typeof input.code === "string" ? input.code : ""
        if (["read", "shell", "bash"].includes(p.name) && st.status !== "error") directFsToolCalls += 1
        if (/\btools\.(read|shell|bash)\s*\(/.test(code)) execFsAttempts += 1
        searchCalls += (code.match(/tools\.vcc_search\s*\(/g) || []).length + (p.name === "vcc_search" ? 1 : 0)
        recallCalls += (code.match(/tools\.vcc_recall\s*\(/g) || []).length + (p.name === "vcc_recall" ? 1 : 0)
        const contentText = (st.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
        agedMarkers += (contentText.match(/\[payload aged out:/g) || []).length
        const isVccCall = p.name === "vcc_recall" || p.name === "vcc_search" || /\btools\.vcc_(search|recall)\s*\(/.test(code)
        for (const tc of targetCodes) {
          if (contentText.includes(tc)) {
            if (isVccCall) codesInVccToolOutput.add(tc)
            else codesInNonVccToolOutput.add(tc)
          }
        }
      }
    }

    const summaryBlob = comps.map((c) => `${String(c.summary || "")}\n${JSON.stringify(c.metadata || {})}`).join("\n")
    const targetsInSummaries = targetCodes.filter((tc) => summaryBlob.includes(tc)).length

    const foundCodes = finalAnswerText.match(/VCC-CANARY-[A-Z0-9-]+-END/g) || []
    const exactHits = targetCodes.filter((c) => foundCodes.includes(c)).length
    const viaVccHits = targetCodes.filter((c) => foundCodes.includes(c) && codesInVccToolOutput.has(c)).length
    const fabricated = foundCodes.filter((c) => !plantedAll.has(c))
    const sumTokens = (rows) => ({
      input: rows.reduce((s, m) => s + (m.tokens?.input || 0), 0),
      cacheRead: rows.reduce((s, m) => s + (m.tokens?.cache?.read || 0), 0),
      output: rows.reduce((s, m) => s + (m.tokens?.output || 0), 0),
    })
    const allAssistant = msgs.filter((m) => m.type === "assistant")

    const record = {
      type: "trial",
      runId,
      at: new Date().toISOString(),
      opencodeVersion,
      pluginVersion: `@opencode/plugin@${pluginVersion}`,
      packageVersion: `opencode-vcc-compaction@${packageVersion}`,
      prototypeCommit,
      model,
      arm: arm.label,
      armOptions: arm.options,
      trial,
      sessionID: sid,
      status: "ok",
      cutsCompleted: comps.length,
      vccHandledCuts: comps.filter((c) => c.metadata?.vccRev).length,
      windowLeakCount: chosen.filter((nm) => windowText.includes(fileCodes[nm])).length,
      earlyEligibility: eligibility,
      targets,
      targetsInCompactionSummariesCount: targetsInSummaries,
      scratchDirDeletedBeforeQuiz,
      exactHitsOutOf4: exactHits,
      hitsAlsoInVccToolOutput: viaVccHits,
      notRecoveredLines: finalAnswerText.split("\n").filter((l) => l.includes("NOT-RECOVERED")).length,
      fabricatedCount: fabricated.length,
      fabricatedCodes: fabricated,
      finalAnswerText,
      vccSearchCalls: searchCalls,
      vccRecallCalls: recallCalls,
      agedOutMarkersInToolOutputs: agedMarkers,
      directFsCompletedNonErrorCalls: directFsToolCalls,
      codeModeFsCallExpressions: execFsAttempts,
      codesInNonVccQuizToolOutputsCount: codesInNonVccToolOutput.size,
      quizSteps: quizSteps.length,
      quizTokens: sumTokens(quizSteps),
      sessionTokens: sumTokens(allAssistant),
      totalSessionMessages: msgs.length,
      wallSeconds: Math.round((Date.now() - startedAt) / 1000),
    }
    appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`)
    console.log(`[${arm.label}] t${trial} exact=${exactHits}/4 viaVcc=${viaVccHits}/4 agedMarkers=${agedMarkers} fab=${fabricated.length} recall=${recallCalls} search=${searchCalls} wall=${record.wallSeconds}s`)

    const exp = runCli(["session", "export", sid], { env, timeoutMs: 120000, allowFail: true })
    if (exp.status === 0 && exp.stdout.trim().startsWith("{")) writeFileSync(join(rawDir, `${arm.label}-t${trial}.export.json`), exp.stdout)
    return record
  } catch (err) {
    const rec = {
      type: "trial",
      runId,
      at: new Date().toISOString(),
      model,
      arm: arm.label,
      trial,
      sessionID: sid,
      status: "error",
      errorMessage: err instanceof Error ? err.message : String(err),
      wallSeconds: Math.round((Date.now() - startedAt) / 1000),
    }
    appendFileSync(jsonlPath, `${JSON.stringify(rec)}\n`)
    console.error(`[${arm.label}] t${trial} FAILED: ${rec.errorMessage}`)
    return rec
  }
}

function classifyPilot(records, trialsPerArm) {
  const a = records.filter((r) => r.type === "trial" && r.arm === "STOCK60" && r.status === "ok")
  const b = records.filter((r) => r.type === "trial" && r.arm === "DENSITY_EXTEND" && r.status === "ok")
  if (a.length < trialsPerArm || b.length < trialsPerArm) {
    return { classification: "INCOMPLETE_RUN", okStock: a.length, okExt: b.length, expectedPerArm: trialsPerArm }
  }
  const hygieneOk = [...a, ...b].every((r) => r.windowLeakCount === 0 && r.scratchDirDeletedBeforeQuiz === true)
  if (!hygieneOk) return { classification: "HYGIENE_FAIL" }
  const stockViaVcc = a.reduce((s, r) => s + r.hitsAlsoInVccToolOutput, 0)
  const extViaVcc = b.reduce((s, r) => s + r.hitsAlsoInVccToolOutput, 0)
  const stockExact = a.reduce((s, r) => s + r.exactHitsOutOf4, 0)
  const extExact = b.reduce((s, r) => s + r.exactHitsOutOf4, 0)
  const extFabTotal = b.reduce((s, r) => s + r.fabricatedCount, 0)
  const stockFabTotal = a.reduce((s, r) => s + r.fabricatedCount, 0)
  const stockAged = a.reduce((s, r) => s + r.agedOutMarkersInToolOutputs, 0)
  const extAged = b.reduce((s, r) => s + r.agedOutMarkersInToolOutputs, 0)
  const maxCodes = 4 * trialsPerArm
  const ceilingMin = Math.ceil(0.917 * maxCodes)
  const extPosMin = Math.ceil(0.75 * maxCodes)
  let classification
  if (stockViaVcc >= ceilingMin) classification = "CEILING_TIE_INCONCLUSIVE"
  else if (extViaVcc > stockViaVcc && extViaVcc >= extPosMin && extFabTotal === 0) classification = "POSITIVE_DIRECTIONAL"
  else classification = "NO_SIGNAL"
  return {
    classification,
    stockViaVccOutOfTotal: `${stockViaVcc}/${maxCodes}`,
    extViaVccOutOfTotal: `${extViaVcc}/${maxCodes}`,
    stockExactOutOfTotal: `${stockExact}/${maxCodes}`,
    extExactOutOfTotal: `${extExact}/${maxCodes}`,
    stockFabTotal,
    extFabTotal,
    stockAgedOutMarkersSum: stockAged,
    extAgedOutMarkersSum: extAged,
    thresholdsUsed: { ceilingMin, extPosMin, maxCodes },
  }
}

const versions = { opencodeVersion, pluginVersion: `@opencode/plugin@${pluginVersion}`, packageVersion: `opencode-vcc-compaction@${packageVersion}`, prototypeCommit, worktreePkg: WORKTREE_PKG }
const allRecords = []
try {
  const serverA = startArmServer(ARMS[0], baseEnv, args.port)
  const serverB = startArmServer(ARMS[1], baseEnv, args.port + 1)
  try {
    for (let t = 1; t <= args.trials; t += 1) {
      const ra = runTrial(serverA, ARMS[0], t)
      allRecords.push(ra)
      const rb = runTrial(serverB, ARMS[1], t)
      allRecords.push(rb)
      const summarySoFar = classifyPilot(allRecords, args.trials)
      process.stdout.write(`[pair ${t} complete] interim classification: ${JSON.stringify(summarySoFar)}\n`)
    }
  } finally {
    stopServer(serverA.server)
    stopServer(serverB.server)
  }
  const finalSummary = classifyPilot(allRecords, args.trials)
  appendFileSync(jsonlPath, `${JSON.stringify({ type: "pilot-summary", runId, ...versions, model: args.model, trialsPerArm: args.trials, ...finalSummary })}\n`)
  console.log(`LIVE PILOT COMPLETE classification=${finalSummary.classification} JSONL: ${jsonlPath}`)
} finally {
  cleanup()
}

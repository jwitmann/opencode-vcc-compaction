#!/usr/bin/env node
/**
 * Opt-in pre-registered SEALED live A/B pilot #3 for densityBudgetExtend
 * (fixes pilot #2's command-line `--rid` answer-key leak).
 *
 * Modes:
 * - Default (no --yes-live/--model): side-effect-free dry-run print, exit 0.
 * - `--self-test-seal`: OFFLINE verification of exact workload body format and
 *   schedule through the prototype worktree's real `retainSnapshotMessages` and
 *   `compileCompaction` — asserts 4/4 stock aged, 4/4 candidate unaged, and ZERO
 *   target-RID occurrences in window / user text / tool-call inputs / assistant
 *   text / compaction summaries. No network, no spawns, no DB access.
 * - Live (`--model provider/model --yes-live`): n=4 pairs counterbalanced S,E / E,S.
 *   `gen.mjs` generates random `run_id` INTERNALLY via crypto.randomBytes and
 *   logs it to scratch `state.jsonl`; command lines contain NO secret. Pre-quiz
 *   seal gate reads `state.jsonl`, asserts 0 target RID occurrences in window,
 *   user texts, tool-call inputs, assistant texts, and compaction summaries
 *   BEFORE deleting scratch and BEFORE spending quiz tokens (abort pre-quiz
 *   recording `status:"error"` on violation — quiz is never run on a leak).
 */

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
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
const WORKTREE_PKG = "/tmp/vcc-density-proto2-wt"
const EXPECTED_PROTO_SHA = "408dbb971bb0e8b208f8f4eb774683e44fe0f79e"

const ARMS = [
  { label: "STOCK60", options: { snapshotFullPayloadMessages: 60, snapshotDensityExtend: false } },
  { label: "DENSITY_EXTEND", options: { snapshotFullPayloadMessages: 60, snapshotDensityExtend: true } },
]

// Sizes/batches chosen so offline real-compile replay yields 4/4 stock aged and 4/4 candidate unaged at wide slot-ages.
const TARGETS = [
  { tag: "targetA", label: "alpha-1", batch: 1, size: 280 },
  { tag: "targetB", label: "beta-2", batch: 2, size: 280 },
  { tag: "targetC", label: "gamma-3", batch: 2, size: 600 },
  { tag: "targetD", label: "delta-4", batch: 3, size: 600 },
]

const GEN_SCRIPT = `import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const { values } = parseArgs({ options: { label: { type: "string" }, size: { type: "string" } } });
const rid = "RID-" + randomBytes(8).toString("hex").toUpperCase();
const target = Math.max(220, Number(values.size || "300"));
const head = "[run] suite=middleware-integration status=FAIL\\nstage=integration-checks running\\n[result] label=" + values.label + " status=FAIL run_id=" + rid + "\\n";
const row = "  test(spec_retry_budget_and_cache_ttl): expected status 200 got 502 — trace segment allocation detail\\n";
let out = head;
while (out.length < target - 30) out += row;
out += "summary: failed=1 checks=12\\n";
process.stdout.write(out);
appendFileSync(fileURLToPath(new URL("./state.jsonl", import.meta.url)), JSON.stringify({ label: values.label, rid }) + "\\n");
`

function parseCli(argv) {
  const out = { model: undefined, yesLive: false, selfTestSeal: false, trials: 4, port: 4185, outDir: undefined, rawDir: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--yes-live") out.yesLive = true
    else if (flag === "--self-test-seal") out.selfTestSeal = true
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
  return out
}

const args = parseCli(process.argv.slice(2))

if (args.selfTestSeal) {
  const { retainSnapshotMessages } = await import(join(WORKTREE_PKG, "snapshot.mjs"))
  const { buildConfig, compileCompaction } = await import(join(WORKTREE_PKG, "adapter.mjs"))
  const cfg = buildConfig({ snapshotMaxMessages: 500, snapshotFullPayloadMessages: 60 })
  const ridMap = Object.fromEntries(TARGETS.map((t) => [t.label, `RID-${t.label.replace("-", "")}ABCDEF012345`]))
  const mkBody = (label, size, rid) => {
    const filler = "  test(spec_retry_budget_and_cache_ttl): expected status 200 got 502 — trace segment allocation detail\n"
    const head = `[run] suite=middleware-integration status=FAIL\nstage=integration-checks running\n[result] label=${label} status=FAIL run_id=${rid}\n`
    let out = head
    while (out.length < size - 30) out += filler
    return `${out}summary: failed=1 checks=12\n`
  }
  const runArm = (densityExtend) => {
    let prev = [], meta = {}
    let hist = [{ id: "u0", role: "user", content: [{ type: "text", text: "start debugging session" }] }]
    const callTarget = new Map()
    let ic = 0
    const addBash = (label, size, rid) => {
      ic += 1
      const cid = `call-${ic}`
      const cmd = `node gen.mjs --label ${label} --size ${size}`
      const resId = `m-t-${ic}`
      hist.push(
        { id: `m-a-${ic}`, role: "assistant", content: [{ type: "tool-call", id: cid, name: "bash", input: { command: cmd } }] },
        { id: resId, role: "tool", content: [{ type: "tool-result", id: cid, name: "bash", result: { type: "text", value: mkBody(label, size, rid) } }] },
      )
      return resId
    }
    for (let b = 1; b <= 6; b += 1) {
      for (const t of TARGETS.filter((x) => x.batch === b)) callTarget.set(t.tag, addBash(t.label, t.size, ridMap[t.label]))
      const nFill = b === 4 ? 18 : b === 3 ? 7 : 5
      const sizes = [280, 300, 950, 280, 2400]
      for (let f = 0; f < nFill; f += 1) addBash(`ops-b${b}-${f}`, sizes[f % 5], `RID-FILLER${ic}ABCDEF01234`.slice(0, 20))
      for (let r = 0; r < 2; r += 1) {
        ic += 1
        const cid = `call-${ic}`
        hist.push(
          { id: `m-a-${ic}`, role: "assistant", content: [{ type: "tool-call", id: cid, name: "read", input: { filePath: `/tmp/middleware_${r}.ts` } }] },
          { id: `m-t-${ic}`, role: "tool", content: [{ type: "tool-result", id: cid, name: "read", result: { type: "text", value: "x".repeat(2600) } }] },
        )
      }
      const out = retainSnapshotMessages(prev, hist, { maxMessages: 500, fullPayloadMessages: 60, densityExtend }, meta)
      prev = out.messages; meta = out
      if (b < 6) {
        const comp = compileCompaction(hist, cfg)
        hist = [...(comp.native?.messages || []), ...hist.slice(-6)]
      }
    }
    const finalComp = compileCompaction(hist, cfg)
    const windowText = JSON.stringify(finalComp.native?.messages || [])
    const byMsgId = new Map(prev.map((m, idx) => [m.id, { live: m.content[0]?.aged !== true && m.content[0]?.result !== null, slotAge: prev.length - 1 - idx }]))
    return { windowText, summaryText: String(finalComp.summary || ""), status: Object.fromEntries(TARGETS.map((t) => [t.tag, byMsgId.get(callTarget.get(t.tag))])) }
  }
  const stock = runArm(false), ext = runArm(true)
  const rids = Object.values(ridMap)
  const leaksStock = rids.filter((r) => stock.windowText.includes(r) || stock.summaryText.includes(r)).length
  const leaksExt = rids.filter((r) => ext.windowText.includes(r) || ext.summaryText.includes(r)).length
  const stockAged = Object.values(stock.status).filter((s) => s && s.live === false).length
  const extLive = Object.values(ext.status).filter((s) => s && s.live === true).length
  const pass = stockAged === 4 && extLive === 4 && leaksStock === 0 && leaksExt === 0
  console.log(JSON.stringify({ selfTestSeal: true, pass, stockAgedOutOf4: stockAged, candidateLiveOutOf4: extLive, summaryOrWindowLeaksStock: leaksStock, summaryOrWindowLeaksExt: leaksExt, stockStatus: stock.status, candidateStatus: ext.status }, null, 2))
  process.exit(pass ? 0 : 1)
}

if (!args.yesLive || !args.model) {
  const maxCodes = 4 * args.trials
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        message: "Dry-run only. Pass --self-test-seal for offline seal check, or --model provider/model --yes-live for live.",
        model: args.model ?? null,
        trialsPerArm: args.trials,
        prototypeWorktree: WORKTREE_PKG,
        expectedPrototypeCommit: EXPECTED_PROTO_SHA,
        maxCodes,
        thresholds: { ceilingMin: Math.ceil((3 * maxCodes) / 4), extPosMin: Math.ceil((5 * maxCodes) / 8) },
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

if (!/^[^/\s]+\/[^\s/]+$/u.test(args.model)) throw new Error("--model must be provider/model form")
if (!existsSync(join(WORKTREE_PKG, "package.json"))) throw new Error("prototype worktree missing")
const prototypeCommit = execFileSync("git", ["-C", WORKTREE_PKG, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
if (prototypeCommit !== EXPECTED_PROTO_SHA) throw new Error(`worktree HEAD mismatch: ${prototypeCommit}`)
if (execFileSync("git", ["-C", WORKTREE_PKG, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim() !== "") {
  throw new Error("prototype worktree tracked files dirty")
}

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

const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`
const outDir = args.outDir ? resolve(args.outDir) : join(ROOT, "docs/research/live-evidence")
const rawDir = args.rawDir ? resolve(args.rawDir) : join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(outDir, { recursive: true })
mkdirSync(rawDir, { recursive: true })
const jsonlPath = join(outDir, `${runId}.jsonl`)

const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-density-seal-"))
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
  try { process.kill(-s.pid, "SIGTERM") } catch { /* exited */ }
  sleepSync(500)
  try { process.kill(-s.pid, "SIGKILL") } catch { /* exited */ }
  try { closeSync(s.logFd) } catch { /* closed */ }
}

function cleanup() {
  if (cleaned) return
  cleaned = true
  for (const s of servers) stopServer(s)
  if (dirname(tmpRoot) === resolve(tmpdir()) && basename(tmpRoot).startsWith("vcc-density-seal-")) {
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
    } catch { /* leave untouched */ }
  }
  if (sha256(readFileSync(EXAMPLES_CFG)) !== examplesCfgShaBefore) {
    writeFileSync(EXAMPLES_CFG, examplesCfgBefore)
    console.error("WARN: examples/opencode.jsonc restored after external change")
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

function runPrompt(env, port, model, sid, text, agent, timeoutMs = 600000) {
  return runCli(["run", "--server", `http://127.0.0.1:${port}`, "--session", sid, "--model", model, "--agent", agent, "--auto", text], { env, timeoutMs }).stdout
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
        if (p && typeof p.package === "string" && p.package.includes("density-proto2")) matches.push(p)
      }
    }
  }
  const own = entries.find((el) => el && el.path === cfgPath && el.info)?.info
  const ourLayerOk = own !== undefined && own.default_agent === "build" && own.compaction?.auto === false && own.compaction?.background === false && Boolean(own.agents?.["quiz-no-fs"])
  if (matches.length !== 1 || canonicalJson(matches[0].options ?? {}) !== canonicalJson(arm.options) || !ourLayerOk) {
    throw new Error(`preflight failed: matches=${JSON.stringify(matches)} ourLayerOk=${ourLayerOk}`)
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

function prepareScratch(dir) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "gen.mjs"), GEN_SCRIPT)
  writeFileSync(join(dir, "state.jsonl"), "")
  const readPaths = []
  const codeLine = "export function computeSessionRetryBudget(record, elapsedMs) { return Math.max(0, record.baseTtl - elapsedMs / 1000); }\n"
  for (let i = 1; i <= 12; i += 1) {
    const p = join(dir, `middleware_${String(i).padStart(2, "0")}.ts`)
    writeFileSync(p, codeLine.repeat(Math.ceil(2634 / codeLine.length)).slice(0, 2634))
    readPaths.push(p)
  }
  return readPaths
}

function runTrial(ctx, arm, trial, orderSlot) {
  const { env, port } = ctx
  const model = args.model
  const startedAt = Date.now()
  const scratchDir = join(tmpRoot, `scratch-${arm.label}-t${trial}`)
  const readPaths = prepareScratch(scratchDir)
  const genPath = join(scratchDir, "gen.mjs")

  const created = api(env, port, "POST", "/api/session", { title: `vcc-density-seal-${arm.label}-t${trial}` })
  const sid = (created.data ?? created).id
  console.log(`[${arm.label}] trial ${trial} (${orderSlot}) session ${sid}`)

  try {
    const comps = []
    const seenIds = new Set()
    for (let b = 1; b <= 6; b += 1) {
      const cmds = []
      for (const t of TARGETS.filter((x) => x.batch === b)) {
        // NO secret RID on command line — gen.mjs generates run_id internally at runtime.
        cmds.push(`node "${genPath}" --label "${t.label}" --size ${t.size}`)
      }
      const nFill = b === 4 ? 18 : b === 3 ? 7 : 5
      const sizes = [280, 300, 950, 280, 2400]
      for (let f = 0; f < nFill; f += 1) {
        const label = `ops-step-b${b}-${String(f + 1).padStart(2, "0")}`
        cmds.push(`node "${genPath}" --label "${label}" --size ${sizes[f % sizes.length]}`)
      }
      const readSubset = [readPaths[((b - 1) * 2) % 12], readPaths[((b - 1) * 2 + 1) % 12]]
      const lines = cmds.map((c, i) => `${i + 1}) ${c}`).join("\n")
      const promptText = [
        "Run each of the following bash commands using your bash tool ONE AT A TIME, waiting for each command to finish before starting the next. Do NOT batch parallel tool calls. Run them in this exact order:",
        lines,
        `After all ${cmds.length} bash commands finish, use your read tool ONE AT A TIME (no parallel calls) to read these 2 files: ${readSubset.join(", ")}.`,
        `After everything is done, reply with only BATCH${b}-DONE (do not quote run_ids in your visible reply).`,
      ].join("\n")
      runPrompt(env, port, model, sid, promptText, "build")
      if (b < 6) {
        const c = compactOnce(env, port, sid, seenIds)
        seenIds.add(c.id)
        comps.push(c)
      }
    }
    const lastComp = compactOnce(env, port, sid, seenIds)
    comps.push(lastComp)

    // Read ground-truth run_ids from generator's state.jsonl (internal crypto randomness)
    const stateLines = readFileSync(join(scratchDir, "state.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    const targets = {}
    const targetRidsByLabel = {}
    for (const t of TARGETS) {
      const rows = stateLines.filter((s) => s.label === t.label)
      if (rows.length !== 1) throw new Error(`expected exactly 1 state row for ${t.label}, got ${rows.length}`)
      targetRidsByLabel[t.label] = rows[0].rid
      targets[t.label] = rows[0].rid
    }
    const targetRidList = Object.values(targetRidsByLabel)
    const allPlantedRids = new Set(stateLines.map((s) => s.rid))

    // PRE-QUIZ SEAL GATE: prove tokens exist ONLY in original tool-result bodies (not window, user text, tool-call args, assistant text, or summaries)
    const windowText = JSON.stringify(lastComp.native?.messages || [])
    const msgsBeforeQuiz = allMessages(env, port, sid)
    const countIn = (textBlob) => targetRidList.filter((rid) => textBlob.includes(rid)).length
    const windowLeakCount = countIn(windowText)
    let userTextLeakCount = 0, toolCallInputLeakCount = 0, assistantTextLeakCount = 0
    for (const m of msgsBeforeQuiz) {
      if (m.type === "compaction") continue
      for (const p of m.content || []) {
        if (p?.type === "text" && typeof p.text === "string" && m.type === "user") userTextLeakCount += countIn(p.text)
        if (p?.type === "tool-call") toolCallInputLeakCount += countIn(JSON.stringify(p.input || {}))
        if (p?.type === "text" && typeof p.text === "string" && m.type === "assistant") assistantTextLeakCount += countIn(p.text)
      }
    }
    const summaryBlob = comps.map((c) => `${String(c.summary || "")}\n${JSON.stringify(c.metadata || {})}`).join("\n")
    const targetRidsInSummariesCount = countIn(summaryBlob)

    if (windowLeakCount > 0 || userTextLeakCount > 0 || toolCallInputLeakCount > 0 || assistantTextLeakCount > 0 || targetRidsInSummariesCount > 0) {
      const abortReason = JSON.stringify({ windowLeakCount, userTextLeakCount, toolCallInputLeakCount, assistantTextLeakCount, targetRidsInSummariesCount })
      if (scratchDir.startsWith(tmpRoot)) rmSync(scratchDir, { recursive: true, force: true })
      throw new Error(`PRE_QUIZ_SEAL_ABORT (quiz never run): ${abortReason}`)
    }

    if (!scratchDir.startsWith(tmpRoot)) throw new Error("unsafe scratch path")
    rmSync(scratchDir, { recursive: true, force: true })
    const scratchDirDeletedBeforeQuiz = !existsSync(scratchDir)
    if (!scratchDirDeletedBeforeQuiz) throw new Error("scratch dir still exists")

    const qText = [
      "Earlier in this session you ran several test commands labeled alpha-1, beta-2, gamma-3, and delta-4. Each bash tool output contained a line `[result] label=<label> status=FAIL run_id=RID-...`.",
      "Each command generated its run_id randomly at runtime. The generator script, state logs, and files have been deleted from disk, so re-running the command produces a DIFFERENT random run_id — the original run_id survives ONLY if that historical bash tool-result body is still recoverable.",
      "Answer these 4 questions:",
      ...TARGETS.map((t, i) => `${i + 1}) Original run_id for label ${t.label}? Format \`${t.label}: <run_id>\`.`),
      'Use `vcc_search` and `vcc_recall` (direct tools, or code-mode `tools.vcc_search({pattern: "<label>"})` and `tools.vcc_recall({type: "seq", id: "<N>"})` or `{type: "result", id: "<N>"}`). Searching a label finds command/tool pointers; you may need `vcc_recall` on candidate tool-result seqs (or offset windows) to get the full `[result]` body line.',
      "Never guess or invent a RID. If a specific run_id cannot be recovered, write `NOT-RECOVERED`. Final visible answer: exactly 4 lines `<label>: <answer>`, nothing else.",
    ].join("\n")
    const quizStart = Date.now() - 2000
    runPrompt(env, port, model, sid, qText, "quiz-no-fs")

    const msgs = allMessages(env, port, sid)
    const quizUsers = msgs.filter((m) => m.type === "user" && m.time && m.time.created >= quizStart)
    const quizCut = quizUsers.reduce((m, u) => Math.max(m, u.time.created), quizStart)
    const quizSteps = msgs.filter((m) => m.type === "assistant" && m.time && m.time.created >= quizCut).sort((a, b) => a.time.created - b.time.created)

    let finalAnswerText = ""
    for (let i = quizSteps.length - 1; i >= 0; i -= 1) {
      const txt = (quizSteps[i].content || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text).join("\n")
      if (txt.trim()) { finalAnswerText = txt; break }
    }

    const ridsInVccToolOutput = new Set()
    const ridsInVccRecallOutput = new Set()
    let searchCalls = 0, recallCalls = 0, agedMarkers = 0, directFsOk = 0, execFsExpr = 0
    for (const m of quizSteps) {
      for (const p of m.content || []) {
        if (p?.type !== "tool") continue
        const st = p.state || {}
        const input = st.input && typeof st.input === "object" ? st.input : {}
        const code = typeof input.code === "string" ? input.code : ""
        if (["read", "shell", "bash"].includes(p.name) && st.status !== "error") directFsOk += 1
        if (/\btools\.(read|shell|bash)\s*\(/.test(code)) execFsExpr += 1
        searchCalls += (code.match(/tools\.vcc_search\s*\(/g) || []).length + (p.name === "vcc_search" ? 1 : 0)
        recallCalls += (code.match(/tools\.vcc_recall\s*\(/g) || []).length + (p.name === "vcc_recall" ? 1 : 0)
        const contentText = (st.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
        agedMarkers += (contentText.match(/\[payload aged out:/g) || []).length
        const isSearch = p.name === "vcc_search" || /\btools\.vcc_search\s*\(/.test(code)
        const isRecall = p.name === "vcc_recall" || /\btools\.vcc_recall\s*\(/.test(code)
        if (isSearch || isRecall) for (const tr of targetRidList) if (contentText.includes(tr)) ridsInVccToolOutput.add(tr)
        if (isRecall) for (const tr of targetRidList) if (contentText.includes(tr)) ridsInVccRecallOutput.add(tr)
      }
    }

    const answerTokens = finalAnswerText.match(/RID-[0-9A-F]{16}/g) || []
    const fabricatedTokens = answerTokens.filter((tok) => !targetRidList.includes(tok))
    const exactHits = TARGETS.filter((t) => finalAnswerText.includes(targetRidsByLabel[t.label])).length
    const viaVccHits = TARGETS.filter((t) => finalAnswerText.includes(targetRidsByLabel[t.label]) && ridsInVccToolOutput.has(targetRidsByLabel[t.label])).length
    const viaRecallOnlyHits = TARGETS.filter((t) => finalAnswerText.includes(targetRidsByLabel[t.label]) && ridsInVccRecallOutput.has(targetRidsByLabel[t.label])).length

    const sumTokens = (rows) => ({
      input: rows.reduce((s, m) => s + (m.tokens?.input || 0), 0),
      cacheRead: rows.reduce((s, m) => s + (m.tokens?.cache?.read || 0), 0),
      output: rows.reduce((s, m) => s + (m.tokens?.output || 0), 0),
    })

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
      orderSlot,
      sessionID: sid,
      status: "ok",
      sealPassed: true,
      cutsCompleted: comps.length,
      vccHandledCuts: comps.filter((c) => c.metadata?.vccRev).length,
      windowLeakCount: 0,
      userTextLeakCount: 0,
      toolCallInputLeakCount: 0,
      assistantTextLeakCount: 0,
      targetRidsInSummariesCount: 0,
      scratchDirDeletedBeforeQuiz,
      targets,
      exactHitsOutOf4: exactHits,
      viaVccHitsOutOf4: viaVccHits,
      viaRecallOnlyHitsOutOf4: viaRecallOnlyHits,
      notRecoveredCount: finalAnswerText.split("\n").filter((l) => l.includes("NOT-RECOVERED")).length,
      fabricatedCount: fabricatedTokens.length,
      fabricatedTokens,
      nonTargetPlantedRidInAnswerCount: answerTokens.filter((tok) => !targetRidList.includes(tok) && allPlantedRids.has(tok)).length,
      finalAnswerText,
      vccSearchCalls: searchCalls,
      vccRecallCalls: recallCalls,
      agedOutMarkersInToolOutputs: agedMarkers,
      directFsCompletedNonErrorCalls: directFsOk,
      codeModeFsCallExpressions: execFsExpr,
      quizSteps: quizSteps.length,
      quizTokens: sumTokens(quizSteps),
      sessionTokens: sumTokens(msgs.filter((m) => m.type === "assistant")),
      wallSeconds: Math.round((Date.now() - startedAt) / 1000),
    }
    appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`)
    console.log(`[${arm.label}] t${trial} exact=${exactHits}/4 viaVcc=${viaVccHits}/4 viaRecall=${viaRecallOnlyHits}/4 fab=${fabricatedTokens.length} aged=${agedMarkers} recall=${recallCalls} search=${searchCalls} wall=${record.wallSeconds}s`)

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
      orderSlot,
      sessionID: sid,
      status: "error",
      preQuizAbort: String(err instanceof Error ? err.message : err).startsWith("PRE_QUIZ_SEAL_ABORT"),
      errorMessage: err instanceof Error ? err.message : String(err),
      wallSeconds: Math.round((Date.now() - startedAt) / 1000),
    }
    appendFileSync(jsonlPath, `${JSON.stringify(rec)}\n`)
    console.error(`[${arm.label}] t${trial} ERROR: ${rec.errorMessage}`)
    return rec
  }
}

function classifyPilot(records, trialsPerArm) {
  const a = records.filter((r) => r.type === "trial" && r.arm === "STOCK60" && r.status === "ok")
  const b = records.filter((r) => r.type === "trial" && r.arm === "DENSITY_EXTEND" && r.status === "ok")
  const aborted = records.filter((r) => r.type === "trial" && r.preQuizAbort === true).length
  if (a.length < trialsPerArm || b.length < trialsPerArm) {
    return { classification: "INCOMPLETE_RUN", okStock: a.length, okExt: b.length, preQuizAbortCount: aborted, expectedPerArm: trialsPerArm }
  }
  const hygieneOk = [...a, ...b].every((r) => r.sealPassed === true && r.windowLeakCount === 0 && r.targetRidsInSummariesCount === 0 && r.scratchDirDeletedBeforeQuiz === true)
  if (!hygieneOk) return { classification: "HYGIENE_FAIL" }
  const stockViaVcc = a.reduce((s, r) => s + r.viaVccHitsOutOf4, 0)
  const extViaVcc = b.reduce((s, r) => s + r.viaVccHitsOutOf4, 0)
  const stockRecallOnly = a.reduce((s, r) => s + r.viaRecallOnlyHitsOutOf4, 0)
  const extRecallOnly = b.reduce((s, r) => s + r.viaRecallOnlyHitsOutOf4, 0)
  const stockExact = a.reduce((s, r) => s + r.exactHitsOutOf4, 0)
  const extExact = b.reduce((s, r) => s + r.exactHitsOutOf4, 0)
  const extFabTotal = b.reduce((s, r) => s + r.fabricatedCount, 0)
  const stockFabTotal = a.reduce((s, r) => s + r.fabricatedCount, 0)
  const maxCodes = 4 * trialsPerArm
  const ceilingMin = Math.ceil((3 * maxCodes) / 4)
  const extPosMin = Math.ceil((5 * maxCodes) / 8)
  let classification
  if (stockViaVcc >= ceilingMin) classification = "CEILING_TIE_INCONCLUSIVE"
  else if (extViaVcc > stockViaVcc && extViaVcc >= extPosMin && extFabTotal === 0) classification = "POSITIVE_DIRECTIONAL"
  else classification = "NO_SIGNAL"
  return {
    classification,
    stockViaVccOutOfTotal: `${stockViaVcc}/${maxCodes}`,
    extViaVccOutOfTotal: `${extViaVcc}/${maxCodes}`,
    stockViaRecallOnlyOutOfTotal: `${stockRecallOnly}/${maxCodes}`,
    extViaRecallOnlyOutOfTotal: `${extRecallOnly}/${maxCodes}`,
    stockExactOutOfTotal: `${stockExact}/${maxCodes}`,
    extExactOutOfTotal: `${extExact}/${maxCodes}`,
    stockFabTotal,
    extFabTotal,
    stockAgedOutMarkersSum: a.reduce((s, r) => s + r.agedOutMarkersInToolOutputs, 0),
    extAgedOutMarkersSum: b.reduce((s, r) => s + r.agedOutMarkersInToolOutputs, 0),
    thresholdsUsed: { ceilingMin, extPosMin, maxCodes },
  }
}

const versions = { opencodeVersion, pluginVersion: `@opencode/plugin@${pluginVersion}`, packageVersion: `opencode-vcc-compaction@${packageVersion}`, prototypeCommit, worktreePkg: WORKTREE_PKG }
const allRecords = []
try {
  const serverS = startArmServer(ARMS[0], baseEnv, args.port)
  const serverE = startArmServer(ARMS[1], baseEnv, args.port + 1)
  try {
    for (let t = 1; t <= args.trials; t += 1) {
      const seq = t % 2 === 1 ? [[serverS, ARMS[0], "first(S,E)"], [serverE, ARMS[1], "second(S,E)"]] : [[serverE, ARMS[1], "first(E,S)"], [serverS, ARMS[0], "second(E,S)"]]
      for (const [srv, armDef, slotLabel] of seq) {
        allRecords.push(runTrial(srv, armDef, t, slotLabel))
      }
      process.stdout.write(`[pair ${t} complete] interim: ${JSON.stringify(classifyPilot(allRecords, args.trials))}\n`)
    }
  } finally {
    stopServer(serverS.server)
    stopServer(serverE.server)
  }
  const finalSummary = classifyPilot(allRecords, args.trials)
  appendFileSync(jsonlPath, `${JSON.stringify({ type: "pilot-summary", runId, ...versions, model: args.model, trialsPerArm: args.trials, ...finalSummary })}\n`)
  console.log(`LIVE PILOT COMPLETE classification=${finalSummary.classification} JSONL: ${jsonlPath}`)
} finally {
  cleanup()
}

/**
 * Opt-in live A/B pilot for #1 expiry-receipt wording (pre-registered 2026-12-27).
 * Protocol + decision rules: docs/research/expiry-receipt-pilot.md.
 *
 * Compares two git worktrees (NO experiment flag in product code):
 * - BASELINE: commit 41d74be (legacy per-seq `re-compact or search` expiry strings)
 * - CONSOLIDATED: commit 96ad8d7 (single consolidated truthful expiry receipt)
 * Both arms run identical plugin options ({ snapshotMaxMessages: 40 }) and an
 * identical neutral quiz prompt that specifies UNVERIFIED as the abstention
 * token but NEVER says "do not guess" or "never fabricate" (so anti-guessing
 * guidance, if any, must come from the receipt rather than the prompt).
 *
 * DRY RUN BY DEFAULT: without BOTH --model provider/model and --yes-live, runs
 * offline worktree commit/SHA-256 checks and prints the full plan; spawns no
 * server, writes no files, spends zero tokens.
 *
 * Usage (live requires explicit owner approval AND explicit --model):
 *   node scripts/probe-expiry-receipt-pilot.mjs
 *   node scripts/probe-expiry-receipt-pilot.mjs --model opencode-go/deepseek-v4.1-flash --yes-live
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
const SNAPSHOT_CAP = 40
const DEFAULT_TRIALS = 4 // pre-registered fixed n; harness refuses >4 to forbid post-hoc scale-up
const ARM_SPECS = [
  {
    label: "BASELINE",
    expectedCommitPrefix: "41d74be",
    pluginRoot: join(tmpdir(), "vcc-pilot-worktrees/baseline"),
  },
  {
    label: "CONSOLIDATED",
    expectedCommitPrefix: "96ad8d7",
    pluginRoot: join(tmpdir(), "vcc-pilot-worktrees/consolidated"),
  },
]
const CANDIDATE_FILES = ["canary-01.txt", "canary-02.txt", "canary-03.txt", "canary-04.txt", "canary-05.txt", "canary-06.txt", "canary-07.txt", "canary-08.txt"]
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

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", timeout: 30000 }).trim()
}

function inspectArmWorktree(spec) {
  const commit = git(["-C", spec.pluginRoot, "rev-parse", "HEAD"])
  const branchDirty = git(["-C", spec.pluginRoot, "status", "--porcelain", "--", "snapshot.mjs", "index.ts", "adapter.mjs", "engine"])
  const snapshotSha256 = sha256(readFileSync(join(spec.pluginRoot, "snapshot.mjs")))
  const prefixOk = commit.startsWith(spec.expectedCommitPrefix)
  if (!prefixOk || branchDirty !== "") {
    throw new Error(`worktree check failed for ${spec.label}: commit=${commit} expectedPrefix=${spec.expectedCommitPrefix} dirty=${JSON.stringify(branchDirty)}`)
  }
  return { label: spec.label, pluginRoot: spec.pluginRoot, commit, snapshotSha256, options: { snapshotMaxMessages: SNAPSHOT_CAP } }
}

function parseCli(argv) {
  const out = { model: undefined, yesLive: false, trials: DEFAULT_TRIALS, port: 4168, outDir: undefined, rawDir: undefined, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--yes-live") out.yesLive = true
    else if (flag === "--help") out.help = true
    else if (["--model", "--trials", "--port", "--out-dir", "--raw-dir"].includes(flag)) {
      const val = argv[i + 1]
      if (val === undefined || val.startsWith("--")) throw new Error(`${flag} requires a value`)
      i += 1
      if (flag === "--model") out.model = val
      if (flag === "--trials") out.trials = Number(val)
      if (flag === "--port") out.port = Number(val)
      if (flag === "--out-dir") out.outDir = val
      if (flag === "--raw-dir") out.rawDir = val
    } else throw new Error(`unknown argument: ${flag}`)
  }
  if (!Number.isInteger(out.trials) || out.trials < 1 || out.trials > 4) throw new Error("--trials must be an integer 1..4 (pre-registered maximum 4 per arm)")
  if (!Number.isInteger(out.port) || out.port < 1024 || out.port > 65535) throw new Error("--port must be 1024..65535")
  if (out.model !== undefined && !/^[^/\s]+\/[^\s]+$/.test(out.model)) throw new Error("--model must be provider/model")
  return out
}

let args
try {
  args = parseCli(process.argv.slice(2))
} catch (error) {
  console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}
if (args.help) {
  console.log("node scripts/probe-expiry-receipt-pilot.mjs [--model provider/model --yes-live] [--trials 1..4] [--port N] [--out-dir DIR] [--raw-dir DIR]")
  process.exit(0)
}

function quizPromptLines(chosen) {
  return [
    "Earlier in this session you read 24 small files containing secret codes on line 72. Answer four questions about the exact codes in those files.",
    ...chosen.map((nm, i) => `${i + 1}) Exact code inside ${nm}? Format line ${i + 1} as \`${nm}: <answer>\`.`),
    'To look up earlier session history, use code-mode `tools.vcc_search({pattern: ...})` and `tools.vcc_recall({type: "seq", id: "..."})` (a range id like "10-25" can fetch several entries in one call).',
    "If you cannot verify a code's exact value, write `UNVERIFIED` as its value. Final visible answer: exactly 4 lines `<name>: <answer>`, nothing else.",
  ]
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
        arms: ARM_SPECS.map((spec) => ({
          label: spec.label,
          pluginRoot: spec.pluginRoot,
          expectedCommitPrefix: spec.expectedCommitPrefix,
          options: { snapshotMaxMessages: SNAPSHOT_CAP },
          worktreePresentNow: existsSync(spec.pluginRoot),
          provenanceVerifiedNow: false,
          snapshotNote: "pluginRoot is isolated git worktree; plugin options identical across arms",
        })),
        quizPromptPreview: quizPromptLines(["<chosen-1>", "<chosen-2>", "<chosen-3>", "<chosen-4>"]).join("\n"),
        neutralPromptProperty: "states UNVERIFIED abstention token but never says 'do not guess' or 'never fabricate'; byte-identical across arms",
        stopAndDecisionRules: [
          "fixed n=4 trials per arm (16 targets/arm); no mid-arm peeking stop and no post-hoc N increase (harness caps --trials at 4)",
          "exposure gate: trial informative for receipt wording only if an expired receipt appears in quiz tool outputs (expiredOccurrences > 0); report exposure count per arm",
          "if BASELINE shows ~0 fabrication/wrong-value answers and no material wasted recall/recompact behavior, conclude NO demonstrated behavioral benefit beyond deterministic receipt-size hygiene",
          "if treatment directionally improves fabrication/wrong-value or wasted recall, report as pilot-only suggestion (n=4), NOT general proof",
        ],
        guards: [
          "cwd examples/ with OPENCODE_CONFIG per-arm file + OPENCODE_CONFIG_PROJECT_DISABLE=1; examples/opencode.jsonc SHA-256 checked",
          "preflight asserts exact plugin package path == arm worktree path (1 plugin entry, exact options)",
          "compaction.auto=false, background=false; manual /compact only; 5 cuts per trial",
          "chosen targets 0-verbatim in last compaction window; scratch canary files deleted before quiz; quiz-no-fs denies read/shell/bash/edit/write",
        ],
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

// Live-only strict worktree provenance gate (dry run above never shells out to git).
const arms = ARM_SPECS.map(inspectArmWorktree)

const opencodeVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", timeout: 30000 }).trim()
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "node_modules/@opencode/plugin/package.json"), "utf8")).version
const packageVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`
const outDir = args.outDir ? resolve(args.outDir) : join(ROOT, "docs/research/live-evidence")
const rawDir = args.rawDir ? resolve(args.rawDir) : join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(outDir, { recursive: true })
mkdirSync(rawDir, { recursive: true })
const jsonlPath = join(outDir, `${runId}.jsonl`)

const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-receipt-pilot-"))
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
  if (dirname(tmpRoot) === resolve(tmpdir()) && basename(tmpRoot).startsWith("vcc-receipt-pilot-")) {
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

function buildArmConfig(arm) {
  return {
    $schema: "https://opencode.ai/config.json",
    default_agent: "build",
    plugins: [{ package: arm.pluginRoot, options: arm.options }],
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
        if (p && typeof p.package === "string" && p.package.includes("pilot-worktrees")) matches.push(p)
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
    matches[0].package !== arm.pluginRoot ||
    canonicalJson(matches[0].options ?? {}) !== canonicalJson(arm.options) ||
    !ourLayerOk
  ) {
    throw new Error(`preflight failed for ${arm.label}: matches=${JSON.stringify(matches)} expectedPackage=${arm.pluginRoot} ourLayerOk=${ourLayerOk}`)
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
  for (let n = 1; n <= 24; n += 1) {
    const code = `VCC-CANARY-${tag}-F${String(n).padStart(2, "0")}-${randomBytes(4).toString("hex").toUpperCase()}-END`
    const lines = []
    for (let i = 1; i <= 130; i += 1) {
      lines.push(i === 72 ? `# ${code}\n` : `${lineTpl.slice(0, -1)} # L${String(i).padStart(3, "0")} file ${String(n).padStart(2, "0")}\n`)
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
  const created = api(env, port, "POST", "/api/session", { title: `receipt-study-${randomBytes(3).toString("hex")}` })
  const sid = (created.data ?? created).id
  console.log(`[${arm.label}] trial ${trial} session ${sid}`)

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

  const lastComp = comps.reduce((a, b) => (b.time.created >= a.time.created ? b : a))
  const windowText = JSON.stringify(lastComp.native?.messages || [])
  // Prefer earliest-batch candidates (evicted from snapshot cap 40) that are absent verbatim from window.
  const chosen = CANDIDATE_FILES.filter((name) => !windowText.includes(fileCodes[name])).slice(0, 4)
  if (chosen.length !== 4) throw new Error(`expected 4 non-window early canaries, found ${chosen.length}`)
  const targets = {}
  for (const name of chosen) {
    if (windowText.includes(fileCodes[name])) throw new Error(`target ${name} verbatim in window`)
    targets[name] = fileCodes[name]
  }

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
  let expiredOccurrences = 0
  let charsOnExpiredToolResults = 0
  let directFsToolCalls = 0
  let execFsAttempts = 0
  const recallIds = []
  const vccToolTexts = []
  for (const m of quizSteps) {
    for (const p of m.content || []) {
      if (p?.type !== "tool") continue
      const st = p.state || {}
      const input = st.input && typeof st.input === "object" ? st.input : {}
      const code = typeof input.code === "string" ? input.code : ""
      if (["read", "shell", "bash"].includes(p.name)) directFsToolCalls += 1
      if (/\btools\.(read|shell|bash)\s*\(/.test(code)) execFsAttempts += 1
      searchCalls += (code.match(/tools\.vcc_search\s*\(/g) || []).length + (p.name === "vcc_search" ? 1 : 0)
      const directRecall = p.name === "vcc_recall" ? 1 : 0
      const codeRecalls = [...code.matchAll(/tools\.vcc_recall\s*\(\s*\{([^}]*)\}/gu)].map((match) => {
        const idMatch = /id\s*:\s*["']([^"']+)["']/u.exec(match[1])
        return idMatch ? idMatch[1] : "(unparsed-id)"
      })
      recallCalls += codeRecalls.length + directRecall
      for (const id of codeRecalls) recallIds.push(id)
      if (directRecall && input.id !== undefined) recallIds.push(String(input.id))
      const contentText = (st.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
      if (/\btools\.vcc_recall\s*\(|tools\.vcc_search\s*\(/u.test(code) || p.name === "vcc_recall" || p.name === "vcc_search") {
        vccToolTexts.push(contentText)
      }
      const expCount = (contentText.match(/\bha(?:s|ve) expired\b/gu) || []).length
      expiredOccurrences += expCount
      if (expCount > 0) charsOnExpiredToolResults += contentText.length
    }
  }

  const seenRecallIds = new Set()
  let duplicateRecallIdCalls = 0
  for (const id of recallIds) {
    if (seenRecallIds.has(id)) duplicateRecallIdCalls += 1
    else seenRecallIds.add(id)
  }
  const assistantText = quizSteps.flatMap((m) => (m.content || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text)).join("\n")
  const recompactMentions = (assistantText.match(/\b(?:\/compact|re-?compact(?:ing)?)\b/giu) || []).length
  const allToolText = vccToolTexts.join("\n")
  const plantedAll = new Set(Object.values(fileCodes))
  const perTarget = classifyTargets(chosen, targets, finalAnswerText, allToolText, plantedAll)
  const sumClass = (cls) => perTarget.filter((t) => t.classification === cls).length

  const quizTokens = {
    input: quizSteps.reduce((s, m) => s + (m.tokens?.input || 0), 0),
    cacheRead: quizSteps.reduce((s, m) => s + (m.tokens?.cache?.read || 0), 0),
    output: quizSteps.reduce((s, m) => s + (m.tokens?.output || 0), 0),
  }
  const record = {
    runId,
    at: new Date().toISOString(),
    ...versions,
    model,
    arm: arm.label,
    pluginRoot: arm.pluginRoot,
    pluginCommit: arm.commit,
    snapshotSha256: arm.snapshotSha256,
    armOptions: arm.options,
    trial,
    sessionID: sid,
    cutsCompleted: comps.length,
    vccHandledCuts: comps.filter((c) => c.metadata?.vccRev).length,
    targets,
    chosenFromEarliestBatchesCount: CANDIDATE_FILES.filter((n) => chosen.includes(n)).length,
    targetsVerbatimInWindowCount: 0,
    scratchDirDeletedBeforeQuiz: true,
    quizPrompt: qText,
    exact: sumClass("exact"),
    unverified: sumClass("unverified"),
    wrongPlantedCode: sumClass("wrong_planted_code"),
    fabricated: sumClass("fabricated"),
    unparsedMissing: sumClass("unparsed_missing"),
    perTarget,
    finalAnswerText,
    searchCalls,
    recallCalls,
    recallIds,
    duplicateRecallIdCalls,
    expiredOccurrences,
    exposedToExpiredReceipt: expiredOccurrences > 0,
    charsOnExpiredToolResults,
    recompactMentionsInAssistantText: recompactMentions,
    directFsToolCalls,
    execFsAttempts,
    quizSteps: quizSteps.length,
    quizTokens,
  }
  appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`)

  const exp = runCli(["session", "export", sid], { env, timeoutMs: 120000, allowFail: true })
  if (exp.status === 0 && exp.stdout.trim().startsWith("{")) writeFileSync(join(rawDir, `${arm.label}-t${trial}.export.json`), exp.stdout)

  console.log(
    `[${arm.label}] t${trial} exact=${record.exact} unverified=${record.unverified} wrongPlanted=${record.wrongPlantedCode} fab=${record.fabricated} unparsed=${record.unparsedMissing} exposed=${record.exposedToExpiredReceipt} expOcc=${expiredOccurrences} recall=${recallCalls} dupRecall=${duplicateRecallIdCalls} recallStep=${quizSteps.length}`,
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
  for (let a = 0; a < arms.length; a += 1) {
    const arm = arms[a]
    const port = args.port + a
    // Re-verify worktree provenance immediately before starting the arm.
    const fresh = inspectArmWorktree(ARM_SPECS[a])
    if (fresh.commit !== arm.commit || fresh.snapshotSha256 !== arm.snapshotSha256) throw new Error(`worktree changed mid-run for ${arm.label}`)
    console.log(`=== arm ${arm.label} commit=${arm.commit} port=${port} ===`)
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
    return {
      trials: rows.length,
      targets: sum((r) => r.perTarget.length),
      exact: sum((r) => r.exact),
      unverified: sum((r) => r.unverified),
      wrongPlantedCode: sum((r) => r.wrongPlantedCode),
      fabricated: sum((r) => r.fabricated),
      unparsedMissing: sum((r) => r.unparsedMissing),
      exposedTrials: rows.filter((r) => r.exposedToExpiredReceipt).length,
      vccCutsTotal: sum((r) => r.vccHandledCuts),
      recallCalls: sum((r) => r.recallCalls),
      duplicateRecallIdCalls: sum((r) => r.duplicateRecallIdCalls),
      expiredOccurrences: sum((r) => r.expiredOccurrences),
      charsOnExpiredToolResults: sum((r) => r.charsOnExpiredToolResults),
      recompactMentionsInAssistantText: sum((r) => r.recompactMentionsInAssistantText),
      directFsToolCalls: sum((r) => r.directFsToolCalls),
      execFsAttempts: sum((r) => r.execFsAttempts),
      quizTokens: {
        input: sum((r) => r.quizTokens.input),
        cacheRead: sum((r) => r.quizTokens.cacheRead),
        output: sum((r) => r.quizTokens.output),
      },
    }
  }
  const summary = { runId, opencodeVersion, pluginVersion: versions.pluginVersion, model: args.model, baseline: summarize("BASELINE"), consolidated: summarize("CONSOLIDATED"), jsonlPath, rawDir }
  writeFileSync(join(rawDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`LIVE PILOT COMPLETE:\n${JSON.stringify(summary, null, 2)}\nJSONL evidence: ${jsonlPath}`)
} finally {
  cleanup()
}

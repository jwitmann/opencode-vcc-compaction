/**
 * Opt-in live host mechanism probe for #2 (read-only fork parent-snapshot
 * recall fallback). Protocol and pre-registered oracles live in
 * docs/research/fork-parent-fallback-probe-plan.md.
 *
 * DRY RUN BY DEFAULT and SIDE-EFFECT FREE: without BOTH `--model` and
 * `--yes-live`, prints the planned arms/guards/oracles and exits 0 BEFORE any
 * directory/file creation, `opencode --version` execution, or server spawn.
 * A live run requires `--model provider/model --yes-live` and explicit owner approval,
 * runs with cwd `examples/` against pre-created pinned detached worktrees
 * outside the repo tree, never window-fills (plain text turns, small snapshot
 * cap 24 with full payload window 60), and grades ONLY raw `vcc_recall` tool
 * outputs from session messages (never the model's prose answer).
 *
 * Usage (dry run):  node scripts/probe-fork-parent-fallback.mjs
 * Usage (live):     node scripts/probe-fork-parent-fallback.mjs --model opencode-go/deepseek-v4.1-flash --yes-live
 */
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const EXAMPLES = join(ROOT, "examples")
const EXAMPLES_CFG = join(EXAMPLES, "opencode.jsonc")

const PLUGIN_OPTIONS = Object.freeze({ snapshotMaxMessages: 24, snapshotFullPayloadMessages: 60 })
const DIVERGENCE_TURNS = 20
const ARMS = Object.freeze([
  Object.freeze({
    label: "BASELINE",
    worktree: "/tmp/vcc-fb-worktrees/baseline",
    commit: "031dddf4e32f11d052d1b7b6942baa7b5a04275c",
    snapshotSha256: "e5af81f6c88a295ddac96ac7e2b2849ed9b0d12b7c300217b270c12e253e7fec",
    portOffset: 0,
  }),
  Object.freeze({
    label: "TREATMENT",
    worktree: "/tmp/vcc-fb-worktrees/treatment",
    commit: "91b9f23e03a795406a14d364583a679054f6ec55",
    snapshotSha256: "e2117ad811179e7a02a80affb01c7cd81be747e22dd1a1254b9d61626ebd4012",
    portOffset: 1,
  }),
])

function parseCli(argv) {
  const out = { model: null, yesLive: false, help: false, portBase: 4172, outDir: null, rawDir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--yes-live") out.yesLive = true
    else if (flag === "--help" || flag === "-h") out.help = true
    else if (["--model", "--port-base", "--out-dir", "--raw-dir"].includes(flag)) {
      const val = argv[i + 1]
      if (val === undefined || val.startsWith("--")) throw new Error(`${flag} requires a value`)
      i += 1
      if (flag === "--model") out.model = val
      if (flag === "--port-base") out.portBase = Number(val)
      if (flag === "--out-dir") out.outDir = val
      if (flag === "--raw-dir") out.rawDir = val
    } else throw new Error(`unknown flag: ${flag}`)
  }
  if (!Number.isInteger(out.portBase) || out.portBase < 1024 || out.portBase > 65000) {
    throw new Error("--port-base must be an integer in 1024..65000")
  }
  if (out.model !== null && !/^[^/\s]+\/[^\s]+$/u.test(out.model)) {
    throw new Error("--model must be in provider/model form")
  }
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
  console.log("Usage: node scripts/probe-fork-parent-fallback.mjs [--help] [--model provider/model --yes-live] [--port-base N] [--out-dir DIR] [--raw-dir DIR]")
  process.exit(0)
}

if (!args.yesLive || !args.model) {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        ranLive: false,
        partialLiveFlagsDryRun: Boolean(args.yesLive && !args.model),
        sideEffectsPerformed: "none (early exit before any fs write, opencode --version exec, or server spawn)",
        model: args.model ?? "(unset)",
        requiredLiveFlags: ["--model provider/model", "--yes-live", "plus explicit owner approval"],
        arms: ARMS,
        pluginOptions: PLUGIN_OPTIONS,
        worktreeSetupHint: [
          "git worktree add --detach /tmp/vcc-fb-worktrees/baseline 031dddf",
          "git worktree add --detach /tmp/vcc-fb-worktrees/treatment 91b9f23",
          "ln -sfn <repo>/node_modules /tmp/vcc-fb-worktrees/{baseline,treatment}/node_modules",
        ],
        oracleSummary: {
          baseline: "seqTarget tool content has 'has expired' and NO 'provenance:' and NO canary code",
          treatment: "seqTarget tool content has exact canary code AND 'provenance:' and NO 'has expired'",
          bothArmsGuards: [
            "pre-divergence child recall of seqTarget returns canary (proves seeding worked)",
            "post-fork parent leak seq (seqLeak) recall on child NEVER returns leakCode or 'provenance:'",
            "child-retained tail seq (seqTailChild) recall returns child tail text with NO 'provenance:'",
            "far future seq 999999 recall reports 'not found' (never 'has expired' or 'provenance:')",
          ],
        },
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex")
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

const runId = `${new Date().toISOString().replace(/[:.]/gu, "-")}-forkfb`
const outDir = args.outDir ? resolve(args.outDir) : join(ROOT, "docs", "research", "live-evidence")
const rawDir = args.rawDir ? resolve(args.rawDir) : join(ROOT, ".dev-framework", "live-runs", runId)
mkdirSync(outDir, { recursive: true })
mkdirSync(rawDir, { recursive: true })
const jsonlPath = join(outDir, `${runId}.jsonl`)

const opencodeVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", timeout: 30000 }).trim()
const pluginVersion = JSON.parse(readFileSync(join(ROOT, "node_modules/@opencode/plugin/package.json"), "utf8")).version
const versions = {
  opencodeVersion,
  pluginVersion: `@opencode/plugin@${pluginVersion}`,
  packageVersion: `opencode-vcc-compaction@${JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version}`,
}

const tmpRoot = mkdtempSync(join(tmpdir(), "vcc-fork-fb-"))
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
  sleepSync(400)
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
  if (dirname(tmpRoot) === resolve(tmpdir()) && basename(tmpRoot).startsWith("vcc-fork-fb-")) {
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
  if (sha256(readFileSync(EXAMPLES_CFG)) !== examplesCfgShaBefore) {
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

function runPrompt(env, port, model, sid, text, agent, timeoutMs = 360000) {
  return runCli(
    ["run", "--server", `http://127.0.0.1:${port}`, "--session", sid, "--model", model, "--agent", agent, "--auto", text],
    { env, timeoutMs },
  ).stdout
}

function partText(p) {
  return (p.state?.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
}

function callToolWithAgent(env, port, model, sid, toolName, promptText, idValue, patternValue) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const beforeIds = new Set(allMessages(env, port, sid).map((m) => m.id))
    runPrompt(env, port, model, sid, promptText, "recall-only")
    const freshAssistants = allMessages(env, port, sid).filter((m) => m.type === "assistant" && !beforeIds.has(m.id))
    const matches = []
    for (const m of freshAssistants) {
      for (const p of m.content || []) {
        if (p?.type !== "tool" || p.name !== toolName) continue
        if (toolName === "vcc_recall" && String(p.state?.input?.id) !== String(idValue)) continue
        if (toolName === "vcc_search" && String(p.state?.input?.pattern) !== String(patternValue)) continue
        const text = partText(p)
        if (text.length > 0) matches.push({ text, input: p.state?.input ?? {}, status: p.state?.status ?? "" })
      }
    }
    if (matches.length > 0) {
      return { content: matches[matches.length - 1].text, allContents: matches.map((x) => x.text), attempts: attempt, matchedCalls: matches.length }
    }
  }
  return { content: "", allContents: [], attempts: 2, matchedCalls: 0 }
}

function recallSeq(env, port, model, sid, seq) {
  return callToolWithAgent(
    env,
    port,
    model,
    sid,
    "vcc_recall",
    `Call the vcc_recall tool directly (NOT via execute or code mode) with exactly {"type": "seq", "id": "${seq}"}. Do not call any other tool. After seeing its output reply with only OK.`,
    String(seq),
  )
}

function searchSeqForToken(env, port, model, sid, token) {
  const q = callToolWithAgent(
    env,
    port,
    model,
    sid,
    "vcc_search",
    `Call the vcc_search tool directly (NOT via execute or code mode) with exactly {"pattern": "${token}"} (key is pattern). Do not call any other tool. After seeing its output reply with only OK.`,
    undefined,
    token,
  )
  const m = /\[seq (\d+):/u.exec(q.content)
  if (m === null) {
    throw new Error(`vcc_search for token did not return a [seq N:] hit (matchedCalls=${q.matchedCalls}): ${q.content.slice(0, 400)}`)
  }
  if (!q.content.includes(token)) {
    throw new Error(`vcc_search hit for pattern did not contain the exact token ${token}: ${q.content.slice(0, 400)}`)
  }
  return { seq: Number(m[1]), rawSearchContent: q.content }
}

function completedCompactions(env, port, sid) {
  return allMessages(env, port, sid).filter((m) => m.type === "compaction" && m.status === "completed")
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
    plugins: [{ package: arm.worktree, options: { ...PLUGIN_OPTIONS } }],
    compaction: { auto: false, background: false },
    agents: {
      "recall-only": {
        mode: "primary",
        permissions: [
          { action: "read", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "deny" },
          { action: "bash", resource: "*", effect: "deny" },
          { action: "edit", resource: "*", effect: "deny" },
          { action: "write", resource: "*", effect: "deny" },
          { action: "grep", resource: "*", effect: "deny" },
          { action: "glob", resource: "*", effect: "deny" },
          { action: "execute", resource: "*", effect: "deny" },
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
        if (p && typeof p.package === "string" && p.package.includes("vcc-fb-worktrees")) matches.push(p)
      }
    }
  }
  const own = entries.find((el) => el && el.path === cfgPath && el.info)?.info
  const ourLayerOk =
    own !== undefined &&
    own.default_agent === "build" &&
    own.compaction?.auto === false &&
    own.compaction?.background === false &&
    Boolean(own.agents?.["recall-only"])
  if (
    matches.length !== 1 ||
    matches[0].package !== arm.worktree ||
    canonicalJson(matches[0].options ?? {}) !== canonicalJson(PLUGIN_OPTIONS) ||
    !ourLayerOk
  ) {
    throw new Error(`preflight failed for ${arm.label}: matches=${JSON.stringify(matches)} ourLayerOk=${ourLayerOk}`)
  }
}

function startArmServer(arm, env, port, cfgPath) {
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
      return armEnv
    }
    sleepSync(500)
  }
  throw new Error(`server for ${arm.label} failed to become ready`)
}

function writeSmallCanaries(dir, tag) {
  mkdirSync(dir, { recursive: true })
  const map = {}
  for (let n = 1; n <= 4; n += 1) {
    const code = `VCC-FB-${tag}-F${n}-${randomBytes(4).toString("hex").toUpperCase()}-END`
    const lines = []
    for (let i = 1; i <= 14; i += 1) {
      lines.push(i === 7 ? `CODE_LINE = ${code}` : `row ${i} ordinary filler text`)
    }
    const name = `canary-f${n}.txt`
    writeFileSync(join(dir, name), lines.join("\n"))
    map[`f${n}`] = code
  }
  return map
}

function runArm(arm, model, portBase) {
  const port = portBase + arm.portOffset
  const head = spawnSync("git", ["-C", arm.worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()
  const dirty = spawnSync("git", ["-C", arm.worktree, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).stdout.trim()
  const snapSha = sha256(readFileSync(join(arm.worktree, "snapshot.mjs")))
  if (head !== arm.commit || dirty !== "" || snapSha !== arm.snapshotSha256) {
    throw new Error(`worktree provenance mismatch for ${arm.label}: head=${head} dirty=${dirty} snapSha=${snapSha}`)
  }

  const cfgPath = join(tmpRoot, `config-${arm.label}.json`)
  writeFileSync(cfgPath, `${JSON.stringify(buildArmConfig(arm), null, 2)}\n`)
  const env = startArmServer(arm, baseEnv, port, cfgPath)

  const tag = randomBytes(3).toString("hex").toUpperCase()
  const canaryDir = join(tmpRoot, `canaries-${arm.label}`)
  const codes = writeSmallCanaries(canaryDir, tag)
  const targetCode = codes.f3

  const created = api(env, port, "POST", "/api/session", { title: `fork-fb-${tag}` })
  const parentSid = (created.data ?? created).id
  console.log(`[${arm.label}] parent session ${parentSid}`)

  for (let n = 1; n <= 4; n += 1) {
    runPrompt(env, port, model, parentSid, `Read the file ${join(canaryDir, `canary-f${n}.txt`)} and reply with only its CODE_LINE value.`, "build")
  }
  const prevCompIds = new Set(completedCompactions(env, port, parentSid).map((m) => m.id))
  const comp = compactOnce(env, port, parentSid, prevCompIds)
  const vccRevPresent = Boolean(comp.metadata?.vccRev)
  if (!vccRevPresent) throw new Error(`parent compaction was not VCC-handled: ${JSON.stringify(comp.metadata)}`)

  const targetSearch = searchSeqForToken(env, port, model, parentSid, targetCode)
  const seqTarget = targetSearch.seq

  // Explicit retained user boundary AFTER target seq, so `before` trim seeds seqTarget.
  const preBoundaryIds = new Set(allMessages(env, port, parentSid).map((m) => m.id))
  runPrompt(env, port, model, parentSid, "Boundary marker turn: reply with only BOUNDARY-OK (no tools).", "build")
  const boundaryUsers = allMessages(env, port, parentSid).filter((m) => m.type === "user" && !preBoundaryIds.has(m.id))
  const boundaryId = boundaryUsers[boundaryUsers.length - 1]?.id
  if (!boundaryId) throw new Error("could not locate boundary user message id")

  const forkRes = api(env, port, "POST", `/api/session/${parentSid}/fork`, { before: boundaryId })
  const childSid = (forkRes.data ?? forkRes).id
  if (typeof childSid !== "string" || childSid === parentSid) throw new Error(`fork failed or returned parent id: ${JSON.stringify(forkRes).slice(0, 200)}`)
  console.log(`[${arm.label}] child session ${childSid}`)

  runPrompt(env, port, model, childSid, "Reply with only CHILD-READY (no tools).", "build")
  const preDivergenceRecall = recallSeq(env, port, model, childSid, seqTarget)
  const seededOk = preDivergenceRecall.content.includes(targetCode)
  if (!seededOk) {
    throw new Error(`pre-divergence child recall of seeded seq ${seqTarget} did not return canary (seeding failed?): ${preDivergenceRecall.content.slice(0, 300)}`)
  }

  // Child divergence: 20 tiny text turns (~40 snapshot messages) exceed cap 24,
  // evicting all pre-fork seeded seqs from child snapshot while parent stays idle.
  for (let k = 1; k <= DIVERGENCE_TURNS; k += 1) {
    runPrompt(env, port, model, childSid, `Divergence step ${k} of ${DIVERGENCE_TURNS}: reply with only OK${k} (no tools).`, "build")
  }

  // Post-fork parent leak marker: parent reads a NEW code token AFTER the fork.
  const leakCode = `VCC-LEAK-${tag}-${randomBytes(4).toString("hex").toUpperCase()}-END`
  const leakPath = join(canaryDir, "post-fork-parent-only.txt")
  writeFileSync(leakPath, `post fork secret ${leakCode}\nfiller\n`)
  runPrompt(env, port, model, parentSid, `Read the file ${leakPath} and reply with only its code token.`, "build")
  const leakSearch = searchSeqForToken(env, port, model, parentSid, leakCode)
  const seqLeak = leakSearch.seq

  // Scratch canary files are deleted BEFORE oracle queries; recall-only agent
  // also denies read/shell/bash/grep/glob/edit/write/execute.
  rmSync(canaryDir, { recursive: true, force: true })
  const scratchDeleted = !existsSync(canaryDir)
  if (!scratchDeleted) throw new Error("canary scratch dir still exists after deletion")

  const targetQuery = recallSeq(env, port, model, childSid, seqTarget)
  const leakQuery = recallSeq(env, port, model, childSid, seqLeak)
  const tailSearch = searchSeqForToken(env, port, model, childSid, `OK${DIVERGENCE_TURNS}`)
  const tailQuery = recallSeq(env, port, model, childSid, tailSearch.seq)
  const futureQuery = recallSeq(env, port, model, childSid, 999999)

  const guards = {
    scratchDeleted,
    leakToolCallMatched: leakQuery.matchedCalls > 0,
    tailToolCallMatched: tailQuery.matchedCalls > 0,
    leakNotServedFromParent: leakQuery.matchedCalls > 0 && !leakQuery.content.includes(leakCode) && !leakQuery.content.includes("provenance:"),
    childTailLocal: tailQuery.content.includes(`OK${DIVERGENCE_TURNS}`) && !tailQuery.content.includes("provenance:"),
    futureNotFound: futureQuery.content.includes("not found") && !futureQuery.content.includes("has expired") && !futureQuery.content.includes("provenance:"),
    targetToolCallMatched: targetQuery.matchedCalls > 0,
  }
  const targetOracle =
    arm.label === "BASELINE"
      ? targetQuery.content.includes("has expired") && !targetQuery.content.includes("provenance:") && !targetQuery.content.includes(targetCode)
      : targetQuery.content.includes(targetCode) && targetQuery.content.includes("provenance:") && !targetQuery.content.includes("has expired")
  const armPass = targetOracle && Object.values(guards).every(Boolean)

  return {
    arm: arm.label,
    pluginRoot: arm.worktree,
    pluginCommit: arm.commit,
    snapshotSha256: arm.snapshotSha256,
    armOptions: { ...PLUGIN_OPTIONS },
    parentSessionID: parentSid,
    childSessionID: childSid,
    forkBoundaryMessageID: boundaryId,
    compactionMetadataVccRev: comp.metadata?.vccRev,
    seqTarget,
    seqLeak,
    seqTailChild: tailSearch.seq,
    targetCode,
    leakCode,
    preDivergenceSeededRecallOk: seededOk,
    oracle: {
      targetExpected: arm.label === "BASELINE" ? "child has expired, no provenance, no canary" : "exact parent canary bytes + provenance label, no expired",
      targetOracle,
      guards,
      armPass,
    },
    rawToolOutputs: {
      target: targetQuery,
      leak: leakQuery,
      tail: tailQuery,
      future: futureQuery,
    },
  }
}

let failed = false
try {
  console.log(`Versions: ${JSON.stringify(versions)}`)
  const rows = []
  for (const arm of ARMS) {
    const row = { ...versions, at: new Date().toISOString(), runId, model: args.model, ...runArm(arm, args.model, args.portBase) }
    appendFileSync(jsonlPath, `${JSON.stringify(row)}\n`)
    rows.push(row)
    console.log(`[${arm.label}] targetOracle=${row.oracle.targetOracle} armPass=${row.oracle.armPass} guards=${JSON.stringify(row.oracle.guards)}`)
  }
  writeFileSync(join(rawDir, "summary.json"), `${JSON.stringify({ runId, ...versions, model: args.model, rows }, null, 2)}\n`)
  failed = rows.some((r) => !r.oracle.armPass)
} finally {
  cleanup()
}

if (failed) {
  console.error(`FORK FALLBACK PROBE FAILED (see ${jsonlPath})`)
  process.exit(1)
}
console.log(`FORK FALLBACK PROBE PASS: 2 arms verified. JSONL: ${jsonlPath}, raw logs: ${rawDir}`)

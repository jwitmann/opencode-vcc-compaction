/**
 * One-off POST-HOC instrumentation supplement for fork-parent-fallback runId
 * `2026-12-27T07-11-56-032Z-forkfb` (NOT part of the pre-registered suite).
 * Child session IDs and `seq 736` below are hardcoded from that completed run's
 * stored snapshots, so re-running only makes sense against those exact session
 * rows in the same host data store. Committed verbatim (with Biome lint cleanups
 * that do not alter behavior) to reproduce
 * `docs/research/live-evidence/2026-12-27-forkfb-tail-supplement.json`.
 *
 * Worktree prerequisites (removed after the run; recreate to re-run):
 *   git worktree add --detach /tmp/vcc-fb-worktrees/baseline 031dddf
 *   git worktree add --detach /tmp/vcc-fb-worktrees/treatment 91b9f23
 * and symlink each worktree's `node_modules` to the repo's `node_modules`.
 *
 * Output overwrites `docs/research/live-evidence/2026-12-27-forkfb-tail-supplement.json`.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = "/home/jerome/opencode-vcc-port"
const EXAMPLES = join(ROOT, "examples")
const model = "opencode-go/deepseek-v4.1-flash"
const targets = [
  { label: "BASELINE", port: 4185, worktree: "/tmp/vcc-fb-worktrees/baseline", commit: "031dddf4e32f11d052d1b7b6942baa7b5a04275c", sid: "ses_d49a830bdffexUYxMamPAAZMQx", expectSeq: 736 },
  { label: "TREATMENT", port: 4186, worktree: "/tmp/vcc-fb-worktrees/treatment", commit: "91b9f23e03a795406a14d364583a679054f6ec55", sid: "ses_d49a6d774ffeA7KweAcWzb9oEl", expectSeq: 736 },
]
const tmpRoot = `/tmp/vcc-fb-tail-confirm-${randomBytes(4).toString("hex")}`
mkdirSync(tmpRoot, { recursive: true })
const password = randomBytes(16).toString("hex")
const baseEnv = { ...process.env, OPENCODE_PASSWORD: password, OPENCODE_CONFIG_PROJECT_DISABLE: "1" }
const servers = []
const sleepSync = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} }

function runCli(argv, timeoutMs = 180000) {
  const r = spawnSync("opencode", argv, { cwd: EXAMPLES, env: baseEnv, encoding: "utf8", timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`cli failed ${argv.join(" ")}: ${(r.stderr || r.stdout || "").slice(0, 500)}`)
  return r.stdout
}
function api(port, method, path, body) {
  const argv = ["api", "--server", `http://127.0.0.1:${port}`, method, path]
  if (body !== undefined) argv.push("-d", JSON.stringify(body))
  const out = runCli(argv).trim()
  return out ? JSON.parse(out) : {}
}
function partText(p) {
  return (p.state?.content || []).map((c) => (c && typeof c === "object" ? c.text || "" : String(c))).join("\n")
}

const results = []
try {
  for (const t of targets) {
    const head = execFileSync("git", ["-C", t.worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    if (head !== t.commit) throw new Error(`worktree mismatch ${t.label}: ${head}`)
    const cfgPath = join(tmpRoot, `cfg-${t.label}.json`)
    writeFileSync(cfgPath, JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      default_agent: "build",
      plugins: [{ package: t.worktree, options: { snapshotMaxMessages: 24, snapshotFullPayloadMessages: 60 } }],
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
    }, null, 2))
    const child = spawn("opencode", ["serve", "--port", String(t.port), "--hostname", "127.0.0.1"], {
      cwd: EXAMPLES,
      env: { ...baseEnv, OPENCODE_CONFIG: cfgPath },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })
    let logBuf = ""
    child.stdout.on("data", (d) => { logBuf += d.toString() })
    child.stderr.on("data", (d) => { logBuf += d.toString() })
    servers.push(child)
    const deadline = Date.now() + 60000
    let ready = false
    while (Date.now() < deadline) {
      const p = spawnSync("opencode", ["api", "--server", `http://127.0.0.1:${t.port}`, "GET", "/api/session?limit=1"], { cwd: EXAMPLES, env: { ...baseEnv, OPENCODE_CONFIG: cfgPath }, encoding: "utf8", timeout: 5000 })
      if (p.status === 0) { ready = true; break }
      sleepSync(1000)
    }
    if (!ready) throw new Error(`server ${t.label} not ready: ${logBuf.slice(-500)}`)

    const beforeIds = new Set((api(t.port, "GET", `/api/session/${t.sid}/message?limit=200&order=asc`).data ?? []).map((m) => m.id))
    runCli(["run", "--server", `http://127.0.0.1:${t.port}`, "--session", t.sid, "--model", model, "--agent", "recall-only", "--auto",
      `Call the vcc_recall tool directly (NOT via execute or code mode) with exactly {"type": "seq", "id": "${t.expectSeq}"}. Do not call any other tool. After seeing its output reply with only OK.`])
    const first = api(t.port, "GET", `/api/session/${t.sid}/message?limit=200&order=asc`)
    const all = [...(first.data ?? [])]
    let next = first.cursor && typeof first.cursor === "object" ? first.cursor.next : undefined
    while (next) {
      const page = api(t.port, "GET", `/api/session/${t.sid}/message?limit=200&cursor=${encodeURIComponent(next)}`)
      all.push(...(page.data ?? []))
      next = page.cursor && typeof page.cursor === "object" ? page.cursor.next : undefined
      if (!next) break
    }
    const matches = []
    for (const m of all.filter((m) => m.type === "assistant" && !beforeIds.has(m.id))) {
      for (const p of m.content || []) {
        if (p?.type !== "tool" || p.name !== "vcc_recall") continue
        if (String(p.state?.input?.id) !== String(t.expectSeq) || p.state?.input?.type !== "seq") continue
        matches.push(partText(p))
      }
    }
    const content = matches[matches.length - 1] || ""
    results.push({
      label: t.label,
      sessionID: t.sid,
      seq: t.expectSeq,
      matchedCalls: matches.length,
      content,
      childLocalOk: matches.length > 0 && content.includes("OK20") && !content.includes("provenance:") && !content.includes("has expired"),
    })
    console.log(`${t.label} tail confirm childLocalOk=${results[results.length - 1].childLocalOk} matched=${matches.length}`)
  }
  writeFileSync(join(ROOT, "docs/research/live-evidence/2026-12-27-forkfb-tail-supplement.json"), JSON.stringify({
    kind: "post-hoc-instrumentation-supplement",
    note: "Confirms child-local retained seq 736 recall on Run 2 child sessions after pre-registered fuzzy OK20 first-search-hit guard picked churned seq 501. Run 2 original armPass=false unchanged.",
    model,
    opencodeVersion: execFileSync("opencode", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    results,
  }, null, 2))
} finally {
  for (const s of servers) {
    try { process.kill(-s.pid, "SIGTERM") } catch {}
  }
  sleepSync(2000)
  for (const s of servers) {
    try { process.kill(-s.pid, "SIGKILL") } catch {}
  }
  if (existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true })
}

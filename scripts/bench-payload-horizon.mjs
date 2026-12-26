/**
 * Offline benchmark for `snapshotFullPayloadMessages` retention policy.
 *
 * Simulates a 60-turn tool-heavy session (4 parallel `read` results of
 * 4k–18k chars per turn) compacted via the real `compileCompaction`
 * (`adapter.mjs`) every 8 turns, feeding each post-cut request window into
 * production `retainSnapshotMessages` (`snapshot.mjs`) with
 * `maxMessages: 500` and varying `fullPayloadMessages`.
 *
 * Measures: stored message count, unaged `tool-result` bodies, approximate
 * user-turn coverage of unaged tool bodies, serialized envelope byte size
 * vs the 1,000,000-byte warn-only marker, and median `searchSnapshot`
 * latency. Asserts monotonic retention/size and byte-identical snapshot
 * state across two full runs. No model, no network, no storage writes.
 *
 * Run: `node scripts/bench-payload-horizon.mjs` (exit 0 = pass).
 */
import { performance } from "node:perf_hooks"
import { buildConfig, compileCompaction } from "../adapter.mjs"
import { retainSnapshotMessages, searchSnapshot } from "../snapshot.mjs"

const BUDGET_LINE =
  "export function computeSessionBudget(window, pressureRatio) { return Math.floor(window * pressureRatio * 0.875); }\n"
const ARMS = [20, 40, 60, 100, 150]

function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function bigBody(chars, salt) {
  return `${BUDGET_LINE.repeat(Math.ceil(chars / BUDGET_LINE.length)).slice(0, chars)} /* salt ${Math.floor(salt * 1e9)} */`
}

function simulate(fullPayloadMessages) {
  const config = buildConfig({})
  let prevStored
  let meta
  let context = []
  const expected = new Map()
  const turns = 60
  for (let t = 1; t <= turns; t++) {
    const r = lcg(1000 + t)
    const tag = t % 10 === 0 || t === 1 ? `VCC-TBODY-${t}-${Math.floor(r() * 1e9).toString(16).toUpperCase()}-END` : null
    context.push({ id: `u-${t}`, role: "user", content: [{ type: "text", text: `Turn ${t}: inspect module ${t} and check cache settings.` }] })
    const tcalls = []
    const tresults = []
    for (let j = 0; j < 4; j += 1) {
      const tcid = `tc-${t}-${j}`
      tcalls.push({ type: "tool-call", id: tcid, name: "read", input: { file_path: `src/mod-${t}-${j}.js` } })
      const payload = bigBody(4000 + Math.floor(r() * 14000), r())
      const body = tag !== null && j === 0 ? `# ${tag}\n${payload}` : payload
      if (tag !== null && j === 0) expected.set(t, tag)
      tresults.push({ id: `tr-${tcid}`, role: "tool", content: [{ type: "tool-result", id: tcid, name: "read", result: { type: "text", value: body } }] })
    }
    context.push({ id: `a-call-${t}`, role: "assistant", content: tcalls })
    for (const m of tresults) context.push(m)
    context.push({ id: `a-text-${t}`, role: "assistant", content: [{ type: "text", text: `Checked module ${t}; settings look consistent.` }] })

    if (t % 8 === 0 && t < turns) {
      const out = compileCompaction(context, config)
      if (out) context = out.nativeMessages.map((m, i) => ({ ...m, id: m.id ?? `ckpt-${t}-${i}` }))
    }
    const ret = retainSnapshotMessages(prevStored, context, { maxMessages: 500, fullPayloadMessages }, meta)
    prevStored = ret.messages
    meta = { nextSeq: ret.nextSeq, nextCheckpointOrdinal: ret.nextCheckpointOrdinal }
  }
  const envelope = {
    version: 2,
    messages: prevStored,
    count: prevStored.length,
    nextSeq: meta.nextSeq,
    nextCheckpointOrdinal: meta.nextCheckpointOrdinal,
  }
  const bytes = Buffer.byteLength(JSON.stringify(envelope), "utf8")
  let unagedToolResults = 0
  for (const m of prevStored) {
    for (const p of m.content || []) {
      if (p?.type === "tool-result" && p.result !== null && p.result !== undefined) unagedToolResults += 1
    }
  }
  const turnResults = {}
  for (const t of [10, 20, 30, 40, 50]) {
    const code = expected.get(t)
    const tm = prevStored.find((m) => m.id === `tr-tc-${t}-0`)
    if (!tm) {
      turnResults[t] = "evicted"
      continue
    }
    const part = tm.content[0]
    if (part.aged === true || part.result === null) {
      turnResults[t] = "aged-out"
      continue
    }
    const val = part.result?.value ?? ""
    turnResults[t] = typeof val === "string" && val.includes(code) && val.length > 4000 ? "full-body-retained" : "other"
  }
  return {
    state: {
      fullPayloadMessages,
      storedMessages: prevStored.length,
      unagedToolResults,
      approxUnagedTurns: +(unagedToolResults / 4).toFixed(1),
      envelopeKB: +(bytes / 1024).toFixed(0),
      over1MBWarn: bytes > 1_000_000,
      turnResults,
    },
    list: prevStored,
  }
}

const runA = ARMS.map((f) => simulate(f).state)
const runB = ARMS.map((f) => simulate(f).state)
if (JSON.stringify(runA) !== JSON.stringify(runB)) {
  console.error("FAIL: snapshot state is not deterministic across two runs")
  process.exit(1)
}
for (let i = 1; i < runA.length; i += 1) {
  if (runA[i].unagedToolResults < runA[i - 1].unagedToolResults || runA[i].envelopeKB < runA[i - 1].envelopeKB) {
    console.error("FAIL: unaged tool count or envelope size is not monotonic")
    process.exit(1)
  }
}

console.log("| snapshotFullPayloadMessages | Stored messages | Unaged tool bodies | ~Unaged turns (of 60) | Envelope KB | >1 MB warn | Target turns 10/20/30/40/50 retained | Median search ms |")
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
for (let i = 0; i < runA.length; i += 1) {
  const row = runA[i]
  const list = simulate(row.fullPayloadMessages).list
  const times = []
  for (let k = 0; k < 15; k += 1) {
    const t0 = performance.now()
    searchSnapshot(list, "computeSessionBudget")
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  const retainedCount = Object.values(row.turnResults).filter((v) => v === "full-body-retained").length
  console.log(
    `| ${row.fullPayloadMessages} | ${row.storedMessages} | ${row.unagedToolResults} | ${row.approxUnagedTurns} | ${row.envelopeKB} | ${row.over1MBWarn ? "yes" : "no"} | ${retainedCount}/5 | ${times[7].toFixed(2)} |`,
  )
}
console.log("")
console.log("Invariants: unaged tool counts and envelope sizes monotonic across 20..150; snapshot state byte-identical across two full runs.")

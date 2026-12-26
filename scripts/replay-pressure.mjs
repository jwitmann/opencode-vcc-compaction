/**
 * Gate G3 offline counterfactual replay (deterministic, no model, no network).
 *
 * Simulates independent per-arm trajectories through a fixed synthetic
 * `compaction.buffer`-style trigger (fire once estimated request tokens pass
 * 80% of a 64,000-token window). Each arm starts from the same deterministic
 * step stream and replaces its history with `out.nativeMessages` at every
 * cut — the same replay shape asserted in selftest's chained-native vectors.
 * Measures steady-state context across ALL steps (not just cut instants),
 * cut count, cut-time tail/window tokens, abstains, and verbatim canary
 * retention (explicitly a verbatim-context metric, NOT live recall accuracy).
 *
 * Every cut asserts `isValidCompactionOutcome` and that the newest step's
 * canary survives verbatim in the replayed window. The entire simulation
 * runs twice and must serialize byte-identically.
 *
 * Run: `npm run replay:pressure` (exit 0 = pass, nonzero = fail).
 */
import { buildConfig, compileCompaction, isValidCompactionOutcome } from "../adapter.mjs"
import { estimateEntryTokens } from "../engine/tokenize.mjs"

const WINDOW_TOKENS = 64000
const TRIGGER_RATIO = 0.8
const TRIGGER_TOKENS = Math.floor(WINDOW_TOKENS * TRIGGER_RATIO)
const STEPS = 300

const ARMS = [
  { label: "B0 positional-6 (keepTokens=0)", options: { keepTokens: 0, keepMessages: 6 } },
  { label: "P2.5k keepTokens=2500", options: { keepTokens: 2500 } },
  { label: "P3.5k keepTokens=3500", options: { keepTokens: 3500 } },
  { label: "P5k keepTokens=5000", options: { keepTokens: 5000 } },
  { label: "P10k keepTokens=10000 (former default)", options: { keepTokens: 10000 } },
  { label: "P15k keepTokens=15000", options: { keepTokens: 15000 } },
]

const PROFILES = [
  { name: "tool-dense", seed: 11 },
  { name: "prose-heavy", seed: 23 },
  { name: "bursty-fanout", seed: 37 },
]

function lcg(seed) {
  let state = seed >>> 0
  return (mod) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % mod
  }
}

function filler(rand, chars, tag) {
  const base = `${tag} deterministic session middleware cache TTL retry budget record `
  return `${base.repeat(Math.ceil(chars / base.length)).slice(0, chars)} [salt ${rand(100000)}]`
}

// Three raw OpenCode-shaped messages per simulated step (user + tool-call + tool-result).
function makeStep(profile, step, rand) {
  const canary = `CANARY-${profile.name}-${step}`
  const userText = profile.name === "prose-heavy" ? filler(rand, 700, canary) : `step ${step} ${canary}`
  const user = { id: `s${step}-u`, role: "user", content: [{ type: "text", text: userText }] }
  const out = [user]
  if (profile.name === "prose-heavy" && step % 4 !== 3) {
    out.push({
      id: `s${step}-a`,
      role: "assistant",
      content: [{ type: "text", text: filler(rand, 2800, `answer ${step}`) }],
    })
    return { messages: out, canary }
  }
  const callCount = profile.name === "bursty-fanout" && step % 5 === 4 ? 4 : 1
  for (let k = 0; k < callCount; k += 1) {
    const id = `tc-${step}-${k}`
    out.push({
      id: `s${step}-a${k}`,
      role: "assistant",
      content: [{ type: "tool-call", id, name: "read", input: { file_path: `src/mod/${step}-${k}.ts` } }],
    })
    out.push({
      id: `s${step}-t${k}`,
      role: "tool",
      content: [{
        type: "tool-result",
        id,
        name: "read",
        result: { type: "text", value: filler(rand, 7500, `log ${step}.${k}`) },
      }],
    })
  }
  return { messages: out, canary }
}

function estimatePartTokens(part) {
  if (!part || typeof part !== "object") return 0
  if (part.type === "text") return estimateEntryTokens(part.text ?? "")
  if (part.type === "tool-call") return estimateEntryTokens(`${part.name ?? ""} ${JSON.stringify(part.input ?? {})}`)
  if (part.type === "tool-result") return estimateEntryTokens(JSON.stringify(part.result ?? null))
  return estimateEntryTokens(String(part.type))
}

function requestTokens(messages) {
  let total = 0
  for (const message of messages) {
    if (!Array.isArray(message?.content)) continue
    for (const part of message.content) total += estimatePartTokens(part)
  }
  return total
}

function runArm(profile, arm) {
  const rand = lcg(profile.seed)
  const config = buildConfig(arm.options)
  let context = []
  let cuts = 0
  let abstains = 0
  let cappedCuts = 0
  let sumContextTokens = 0
  let sumTailTokens = 0
  let sumWindowTokens = 0
  const planted = []

  for (let step = 0; step < STEPS; step += 1) {
    const built = makeStep(profile, step, rand)
    context.push(...built.messages)
    planted.push(built.canary)
    if (requestTokens(context) >= TRIGGER_TOKENS) {
      const out = compileCompaction(context, config)
      if (out === undefined) {
        abstains += 1
      } else {
        const again = compileCompaction(context, config)
        if (!isValidCompactionOutcome(out) || again?.checkpoint !== out.checkpoint || again?.tailTokens !== out.tailTokens) {
          throw new Error(`${profile.name}/${arm.label} invalid or nondeterministic cut at step ${step}`)
        }
        if (!context.some((m) => m.id === out.keepID)) {
          throw new Error(`${profile.name}/${arm.label} keepID not in input at step ${step}`)
        }
        if (!JSON.stringify(out.nativeMessages).includes(built.canary)) {
          throw new Error(`${profile.name}/${arm.label} lost newest-step canary at step ${step}`)
        }
        cuts += 1
        if (out.capped) cappedCuts += 1
        sumTailTokens += out.tailTokens
        sumWindowTokens += requestTokens(out.nativeMessages)
        context = [...out.nativeMessages]
      }
    }
    sumContextTokens += requestTokens(context)
  }

  const windowJson = JSON.stringify(context)
  const verbatimFinal = planted.filter((canary) => windowJson.includes(canary)).length
  return {
    arm: arm.label,
    cuts,
    abstains,
    cappedCuts,
    meanContextTokens: Math.round(sumContextTokens / STEPS),
    meanTailAtCut: cuts > 0 ? Math.round(sumTailTokens / cuts) : 0,
    meanWindowAtCut: cuts > 0 ? Math.round(sumWindowTokens / cuts) : 0,
    finalVerbatimCanaries: `${verbatimFinal}/${planted.length}`,
  }
}

function runAll() {
  const rows = []
  for (const profile of PROFILES) {
    for (const arm of ARMS) rows.push({ profile: profile.name, ...runArm(profile, arm) })
  }
  return rows
}

const first = runAll()
const second = runAll()
if (JSON.stringify(first) !== JSON.stringify(second)) {
  console.error("FAIL: G3 replay is not byte-identical across two full runs")
  process.exit(1)
}

console.log("G3 offline counterfactual replay — synthetic deterministic streams, no model, no network.")
console.log(`Simulated trigger: estimated request tokens >= ${TRIGGER_TOKENS} (80% of ${WINDOW_TOKENS}); ${STEPS} steps per arm.`)
console.log("Each arm replaces its context with `native.messages` at every cut and continues the same step stream.")
console.log("Token estimates are `estimateEntryTokens` over text/tool payloads (estimator-based, not tokenizer-exact provider counts).")
console.log("`finalVerbatimCanaries` is verbatim-context retention only, NOT recall accuracy (recall-with-tools needs live Tier A).")
console.log("")

for (const profile of PROFILES) {
  console.log(`### ${profile.name}`)
  console.log("")
  console.log("| Arm | Cuts | Abstains | Capped | Mean context tok | Mean tail @cut | Mean window @cut | Final verbatim canaries |")
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const row of first.filter((r) => r.profile === profile.name)) {
    console.log(`| ${row.arm} | ${row.cuts} | ${row.abstains} | ${row.cappedCuts} | ${row.meanContextTokens} | ${row.meanTailAtCut} | ${row.meanWindowAtCut} | ${row.finalVerbatimCanaries} |`)
  }
  console.log("")
}

const totalAbstains = first.reduce((sum, row) => sum + row.abstains, 0)
console.log(`Invariants: every cut valid, newest-step canary retained verbatim on every cut, two full runs byte-identical; total abstains = ${totalAbstains}.`)
if (totalAbstains > 0) {
  console.error(`FAIL: ${totalAbstains} cut(s) abstained during G3 replay`)
  process.exit(1)
}

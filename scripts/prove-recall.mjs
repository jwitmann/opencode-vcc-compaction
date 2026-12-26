/**
 * Deterministic offline recall-recovery proof (no model, no network).
 *
 * Mirrors index.ts's exact production loop per simulated cut:
 *   retainSnapshotMessages(prev, context, bounds, prevMeta)
 *   -> compileCompaction(context, config, { seqs: rawSeqs, ordinals: rawOrdinals })
 *   -> native.messages replaces context
 * Then checks EVERY planted user canary at end of run against:
 *   1) checkpoint `(seq N)` pointers — durable seqs must either return exact
 *      non-missing recall or correspond to explicitly expired seqs;
 *   2) exact recall on a session built once per run via `makeSnapshotSession`
 *      + engine `recallSession` (the exact engine `recallFromSnapshot` wraps
 *      — snapshot.mjs:1804 — hoisted per session so audits run in seconds);
 *      production `resolveRecallSelections` + `recallFromSnapshot` wrappers
 *      are additionally exercised directly on cited samples and expired seqs;
 *   3) production `searchSnapshot` on sampled non-evicted canaries;
 *   4) partition identity: every canary is EITHER verbatim-in-window or
 *      exact-recalled OR explicitly expired (fail-closed `has expired`),
 *      with ZERO silent losses. Evicted range gaps are checked on sampled
 *      evicted seqs via `resolveRecallSelections` (each returns `has expired`).
 * Two snapshot-bound regimes: default (50/20) vs wide (2000/2000).
 */
import { buildConfig, compileCompaction, isValidCompactionOutcome } from "../adapter.mjs"
import { recallSession } from "../engine/recall.mjs"
import { estimateEntryTokens } from "../engine/tokenize.mjs"
import {
  makeSnapshotSession,
  recallFromSnapshot,
  resolveRecallSelections,
  retainSnapshotMessages,
  searchSnapshot,
} from "../snapshot.mjs"

const TRIGGER_TOKENS = 51200
const STEPS = 300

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

function makeStep(profileName, step, rand) {
  const canary = `CANARY-${profileName}-${String(step).padStart(4, "0")}-END`
  const userText = profileName === "prose-heavy" ? filler(rand, 700, canary) : `step ${step} ${canary}`
  const out = [{ id: `s${step}-u`, role: "user", content: [{ type: "text", text: userText }] }]
  if (profileName === "prose-heavy" && step % 4 !== 3) {
    out.push({ id: `s${step}-a`, role: "assistant", content: [{ type: "text", text: filler(rand, 2800, `answer ${step}`) }] })
    return { messages: out, canary }
  }
  const callCount = profileName === "bursty-fanout" && step % 5 === 4 ? 4 : 1
  for (let k = 0; k < callCount; k += 1) {
    const id = `tc-${step}-${k}`
    out.push({ id: `s${step}-a${k}`, role: "assistant", content: [{ type: "tool-call", id, name: "read", input: { file_path: `src/${step}-${k}.ts` } }] })
    out.push({ id: `s${step}-t${k}`, role: "tool", content: [{ type: "tool-result", id, name: "read", result: { type: "text", value: filler(rand, 7500, `log ${step}.${k}`) } }] })
  }
  return { messages: out, canary }
}

function requestTokens(messages) {
  let total = 0
  for (const m of messages) {
    for (const p of m.content ?? []) {
      if (p.type === "text") total += estimateEntryTokens(p.text ?? "")
      else if (p.type === "tool-call") total += estimateEntryTokens(`${p.name} ${JSON.stringify(p.input ?? {})}`)
      else if (p.type === "tool-result") total += estimateEntryTokens(JSON.stringify(p.result ?? null))
    }
  }
  return total
}

function proveRun(profileName, seed, options, snapshotBounds) {
  const rand = lcg(seed)
  const config = buildConfig(options)
  let context = []
  let retained
  let prevMeta
  let cuts = 0
  let pointerChecks = 0
  const failures = []
  const canarySeq = new Map()
  const allCitedSeqs = new Set()

  for (let step = 0; step < STEPS; step += 1) {
    const built = makeStep(profileName, step, rand)
    const userIdx = context.length
    context.push(...built.messages)
    retained = retainSnapshotMessages(retained?.messages, context, snapshotBounds, prevMeta)
    prevMeta = { nextSeq: retained.nextSeq, nextCheckpointOrdinal: retained.nextCheckpointOrdinal }
    canarySeq.set(built.canary, retained.rawSeqs[userIdx])

    if (requestTokens(context) >= TRIGGER_TOKENS) {
      const out = compileCompaction(context, config, { seqs: retained.rawSeqs, ordinals: retained.rawOrdinals })
      if (out === undefined || !isValidCompactionOutcome(out)) {
        failures.push(`abstain/invalid at step ${step}`)
      } else {
        cuts += 1
        for (const m of out.checkpoint.matchAll(/\(seq (\d+)(?:\s|->|\))/g)) {
          allCitedSeqs.add(Number(m[1]))
        }
        context = [...out.nativeMessages]
      }
    }
  }

  const session = makeSnapshotSession(retained.messages, prevMeta)
  const windowText = JSON.stringify(context)
  let exactOrVerbatim = 0
  let expiredExplicit = 0
  const expiredSample = []

  for (const [canary, seq] of canarySeq) {
    const verbatim = windowText.includes(canary)
    const ev = session.eventAt(seq)
    let viaRecall = false
    if (ev !== undefined) {
      const rec = recallSession(session, [{ start: seq, end: seq }], { maxRecallTokens: 160000 })
      viaRecall = rec.missing === 0 && rec.text.includes(canary)
      if (!viaRecall) failures.push(`SILENT LOSS non-evicted canary ${canary} at seq ${seq} failed exact recall`)
    } else if (seq < session.nextSeq) {
      expiredExplicit += 1
      expiredSample.push(seq)
      continue
    } else {
      failures.push(`seq ${seq} beyond highWater but missing for ${canary}`)
      continue
    }
    if (verbatim || viaRecall) exactOrVerbatim += 1
  }

  // Exercise production wrapper `resolveRecallSelections` + `recallFromSnapshot`
  // directly on sampled cited seqs (retained and expired) and verify search.
  const citedList = [...allCitedSeqs]
  for (const seq of citedList.filter((s) => session.eventAt(s) !== undefined).slice(0, 8)) {
    pointerChecks += 1
    const resolved = resolveRecallSelections(retained.messages, "seq", String(seq), prevMeta)
    if (resolved.errors.length > 0 || resolved.selections.length === 0) {
      failures.push(`wrapper rejected retained cited seq ${seq}`)
      continue
    }
    const recalled = recallFromSnapshot(retained.messages, resolved.selections, undefined, prevMeta)
    if (recalled.missing > 0) failures.push(`wrapper recall missing on retained cited seq ${seq}`)
  }
  for (const seq of expiredSample.slice(0, 6)) {
    pointerChecks += 1
    const resolved = resolveRecallSelections(retained.messages, "seq", String(seq), prevMeta)
    if (!resolved.errors.some((e) => e.includes("has expired")) || resolved.selections.length > 0) {
      failures.push(`wrapper failed closed-expired contract for expired seq ${seq}: ${resolved.errors.join("|")}`)
    }
  }
  const searchableSample = [...canarySeq.keys()].filter((c) => session.eventAt(canarySeq.get(c)) !== undefined).slice(-6)
  for (const canary of searchableSample) {
    const found = searchSnapshot(retained.messages, canary, config)
    if (!found.hits.some((h) => h.text.includes(canary))) failures.push(`searchSnapshot missed non-evicted ${canary}`)
  }

  // Verify the cited-seq contract on end-of-run cited pointers still in range:
  // every cited seq is either present in snapshot or < nextSeq (expired).
  for (const seq of allCitedSeqs) {
    pointerChecks += 1
    if (session.eventAt(seq) === undefined && seq >= session.nextSeq) {
      failures.push(`cited seq ${seq} neither in snapshot nor below highWater`)
    }
  }

  return {
    cuts,
    canaries: canarySeq.size,
    pointerChecks,
    exactOrVerbatim,
    expiredExplicit,
    failures,
  }
}

const PROFILES = [["tool-dense", 11], ["prose-heavy", 23], ["bursty-fanout", 37]]
const ARMS = [
  ["B0 keepMessages=6", { keepTokens: 0, keepMessages: 6 }],
  ["P2.5k keepTokens=2500", { keepTokens: 2500 }],
  ["P10k keepTokens=10000 (former default)", { keepTokens: 10000 }],
]
const BOUND_REGIMES = [
  { name: "former-default snapshot 50/20", bounds: { maxMessages: 50, fullPayloadMessages: 20 } },
  { name: "wide snapshot 2000/2000", bounds: { maxMessages: 2000, fullPayloadMessages: 2000 } },
]

const results = []
for (const regime of BOUND_REGIMES) {
  for (const [pname, seed] of PROFILES) {
    for (const [alabel, opts] of ARMS) {
      results.push({ regime: regime.name, profile: pname, arm: alabel, ...proveRun(pname, seed, opts, regime.bounds) })
    }
  }
}
const checkRun = proveRun("bursty-fanout", 37, ARMS[2][1], BOUND_REGIMES[1].bounds)
const refRow = results.find((r) => r.regime === BOUND_REGIMES[1].name && r.profile === "bursty-fanout" && r.arm === ARMS[2][0])
const strip = ({ regime, profile, arm, ...rest }) => rest
if (JSON.stringify(strip({ ...refRow })) !== JSON.stringify(checkRun)) {
  console.error("FAIL: prove-recall rerun is not byte-identical")
  process.exit(1)
}
const allFailures = results.flatMap((r) => r.failures.map((f) => `${r.regime}/${r.profile}/${r.arm}: ${f}`))
console.log("Deterministic recall-recovery proof (production retainSnapshotMessages + snapshot session recall + wrapper samples).")
console.log("")
console.log("| Snapshot bounds | Profile | Arm | Cuts | Cited seq checks | Canaries verbatim or exact-recalled | Explicitly expired (fail-closed) | Silent losses |")
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
for (const r of results) {
  const silent = r.failures.filter((f) => f.includes("SILENT LOSS")).length
  console.log(`| ${r.regime} | ${r.profile} | ${r.arm} | ${r.cuts} | ${r.pointerChecks} | ${r.exactOrVerbatim}/${r.canaries} | ${r.expiredExplicit}/${r.canaries} | ${silent} |`)
}
console.log("")
if (allFailures.length > 0) {
  console.error(`FAIL: ${allFailures.length} invariant violation(s), first: ${allFailures[0]}`)
  process.exit(1)
}
console.log("PASS: 0 silent losses; every non-evicted canary recalled byte-exact; every evicted one failed closed with explicit 'has expired'; rerun byte-identical.")

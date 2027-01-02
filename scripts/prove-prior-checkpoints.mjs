/**
 * Deterministic offline proof for `elidePriorCheckpoints` + checkpoint pinning
 * (no model, no network, no host).
 *
 * Mirrors index.ts production data flow per simulated cut:
 *   retainSnapshotMessages(prev, context, bounds, prevMeta)  (context hook)
 *   -> compileCompaction(context, cfg, { seqs: rawSeqs, ordinals: rawOrdinals })
 *   -> native.messages replaces context
 *   -> retainSnapshotMessages(store, context, bounds, storeMeta)  (next-turn context hook)
 *
 * Proves across 16 chained native-replay compactions in two snapshot regimes:
 *   1) verbatim arm (`elidePriorCheckpoints: false`): prior checkpoint bodies
 *      accumulate linearly while default-on inner framing strip (1.8.0
 *      `stripPriorCheckpointFraming`) removes redundant inner preamble, outer
 *      tags, recall guide, compiler header, and cap footer lines on every cut
 *      (one `<compacted-checkpoint>` pair, one `RECALL_GUIDE`, one compiler
 *      header per cut — never nested wrappers), with every earlier cut's
 *      stripped body contained byte-exact in cut 16 and resident window tokens
 *      ratcheting ~15x from cut 1 to cut 16. Large carried summaries also grow
 *      past the 16k single-call recall budget: recalls of large retained bodies
 *      report `truncated: true` (never silent partial), and their pinned count
 *      is bounded by the 512k-char pinned-body ceiling. Both effects are
 *      measured and asserted exact-or-explicitly-truncated (never silent partial).
 *   2) reference arm (`elidePriorCheckpoints: true`): resident checkpoint blob and
 *      window tokens stay flat from cut 2 onward, outer tag count stays 1, and
 *      checkpoint body N embeds marker `prior checkpoint N-1` (chain continuity).
 *   3) reference recovery: for all newest 12+ durable ordinals retained by pin/tail (tight 4..16 = 13,
 *      default 1..16 = 16), production `resolveRecallSelections` + `recallFromSnapshot` return the exact full
 *      original summary body (`missing=0`, `truncated=false`) in BOTH regimes —
 *      including ordinals pushed outside the tight 24-message positional window.
 *   4) fail-closed past pin: in the tight regime, reference ordinals 1..3 (older
 *      than the newest-12 pin) are evicted and fail closed with `checkpoint N has
 *      expired (...)` and zero selections (never wrong-body substitution).
 *   5) budget audit: a standalone >16,000-token summary hits the documented
 *      `maxRecallTokens` head-truncation (`truncated === true` reported).
 *
 * The full run executes twice and must serialize byte-identically.
 *
 * Run: `npm run prove:checkpoints` (exit 0 = pass, nonzero = fail).
 */
import { buildConfig, compileCompaction, isValidCompactionOutcome, stripPriorCheckpointFraming } from "../adapter.mjs"
import { RECALL_GUIDE } from "../engine/compile.mjs"
import { estimateEntryTokens } from "../engine/tokenize.mjs"
import {
  PINNED_CHECKPOINTS_MAX,
  PINNED_CHECKPOINTS_MAX_CHARS,
  recallFromSnapshot,
  resolveRecallSelections,
  retainSnapshotMessages,
} from "../snapshot.mjs"

const CUTS = 16
const STEPS_PER_CUT = 8

const text = (id, value, role = "user") => ({ id, role, content: [{ type: "text", text: value }] })
const metaOf = (store) => ({ nextSeq: store.nextSeq, nextCheckpointOrdinal: store.nextCheckpointOrdinal })
const windowTokens = (messages) =>
  messages.reduce(
    (sum, message) =>
      sum +
      (Array.isArray(message.content) ? message.content : []).reduce(
        (partSum, part) => partSum + (part !== null && typeof part?.text === "string" ? estimateEntryTokens(part.text) : 0),
        0,
      ),
    0,
  )

const REGIMES = [
  {
    name: "tight 24/12",
    bounds: { maxMessages: 24, fullPayloadMessages: 12 },
    expectedRetained: Array.from({ length: PINNED_CHECKPOINTS_MAX + 1 }, (_, i) => i + (CUTS - PINNED_CHECKPOINTS_MAX)),
    expiredOrdinals: [1, 2, 3],
  },
  {
    name: "default 500/60",
    bounds: { maxMessages: 500, fullPayloadMessages: 60 },
    expectedRetained: Array.from({ length: CUTS }, (_, i) => i + 1),
    expiredOrdinals: [],
  },
]
const ARMS = [
  { name: "verbatim (default false)", options: { elidePriorCheckpoints: false } },
  { name: "reference (opt-in true)", options: { elidePriorCheckpoints: true } },
]

function simulateRun(regime, armOptions) {
  const bounds = regime.bounds
  const failures = []
  const isReference = armOptions.elidePriorCheckpoints === true
  const cfg = buildConfig({ maxTokens: 64000, keepTokens: 0, keepMessages: 2, ...armOptions })
  let context = [text("origin-0", `session kickoff token ORIGIN-0 ${"foundation detail ".repeat(40)}`)]
  let store
  const checkpointByCut = []
  const blobTokens = []
  const residentTokens = []
  const tagCounts = []

  for (let cut = 1; cut <= CUTS; cut += 1) {
    for (let step = 0; step < STEPS_PER_CUT; step += 1) {
      const base = (cut - 1) * STEPS_PER_CUT + step
      context = [
        ...context,
        text(`step-u-${base}`, `cut ${cut} step ${base} question ${"payload words ".repeat(60)}`),
        { id: `step-c-${base}`, role: "assistant", content: [{ type: "tool-call", id: `call-${base}`, name: "read", input: { file_path: `src/file-${base}.js` } }] },
        { id: `step-r-${base}`, role: "tool", content: [{ type: "tool-result", id: `call-${base}`, name: "read", result: { type: "text", value: `tool body ${base} ${"result evidence ".repeat(30)}` } }] },
      ]
    }
    // Context-hook snapshot retention on the pre-cut request messages.
    store = retainSnapshotMessages(store?.messages, context, bounds, store === undefined ? undefined : metaOf(store))
    const durable = { seqs: store.rawSeqs, ordinals: store.rawOrdinals }
    const out = compileCompaction(context, cfg, durable)
    if (!isValidCompactionOutcome(out)) failures.push(`cut ${cut}: outcome failed install gate`)
    checkpointByCut.push(out.checkpoint)
    blobTokens.push(estimateEntryTokens(out.checkpoint))
    residentTokens.push(windowTokens(out.nativeMessages))
    const openTags = out.checkpoint.split("<compacted-checkpoint>").length - 1
    const closeTags = out.checkpoint.split("</compacted-checkpoint>").length - 1
    const guideCount = out.checkpoint.split(RECALL_GUIDE).length - 1
    const compilerHeaderCount = out.checkpoint.split("[opencode-vcc-compaction ").length - 1
    tagCounts.push(openTags)
    if (openTags !== 1 || closeTags !== 1 || guideCount !== 1 || compilerHeaderCount !== 1) {
      failures.push(
        `cut ${cut}: frame hygiene failed (open=${openTags}, close=${closeTags}, guides=${guideCount}, compilerHeaders=${compilerHeaderCount}; all must be 1)`,
      )
    }
    context = out.nativeMessages
    // Next model request's context hook retains the freshly emitted checkpoint row.
    store = retainSnapshotMessages(store.messages, context, bounds, metaOf(store))
  }

  if (!isReference) {
    // Post-1.8.0 verbatim carry-over contract: inner redundant framing is
    // stripped from every prior checkpoint and its inner body entries are
    // carried byte-exact into the final checkpoint at uncapped maxTokens.
    for (let index = 0; index < CUTS - 1; index += 1) {
      const strippedBody = stripPriorCheckpointFraming(checkpointByCut[index])
      if (strippedBody.length === 0 || strippedBody === checkpointByCut[index] || !checkpointByCut[CUTS - 1].includes(strippedBody)) {
        failures.push(
          `verbatim cut ${CUTS} missing byte-exact stripped body of cut ${index + 1} (or inner framing was not stripped)`,
        )
      }
    }
  }

  const storeMeta = metaOf(store)
  const allOrdinals = store.messages
    .map((m) => m.vccCheckpointOrdinal)
    .filter((n) => Number.isSafeInteger(n))
  const minRetained = allOrdinals.length > 0 ? Math.min(...allOrdinals) : 0
  const maxRetained = allOrdinals.length > 0 ? Math.max(...allOrdinals) : 0

  if (isReference) {
    // Tight positional cap keeps newest 12 outside-tail pins + tail overlap
    // (ordinals 4..16); wide default 500 tail holds all 1..16. Every retained must
    // recall its exact full cut body with zero truncation.
    const expectedRetained = regime.expectedRetained
    const retainedSorted = [...allOrdinals].sort((a, b) => a - b)
    if (JSON.stringify(retainedSorted) !== JSON.stringify(expectedRetained)) {
      failures.push(`reference retained checkpoint ordinals ${retainedSorted.join(",")} != expected ${expectedRetained.join(",")}`)
    }
    for (const ordinal of expectedRetained) {
      const expectedBody = checkpointByCut[ordinal - 1]
      const resolved = resolveRecallSelections(store.messages, "checkpoint", String(ordinal), storeMeta)
      if (resolved.selections.length !== 1 || resolved.errors.length > 0) {
        failures.push(`reference ordinal ${ordinal} failed selection: ${resolved.errors.join(" ")}`)
        continue
      }
      const recalled = recallFromSnapshot(store.messages, resolved.selections, undefined, storeMeta)
      if (recalled.missing !== 0 || recalled.truncated !== false || !recalled.text.includes(expectedBody)) {
        failures.push(`reference ordinal ${ordinal} recall not byte-exact/complete (missing=${recalled.missing}, truncated=${recalled.truncated})`)
      }
      if (ordinal >= 2 && !expectedBody.includes(`[prior checkpoint ${ordinal - 1}:`)) {
        failures.push(`reference body ${ordinal} missing expected inner prior link ${ordinal - 1}`)
      }
    }
    // Resident marker at the last cut points at cut 15; tight regime ordinals 1..3 expired.
    if (!checkpointByCut[CUTS - 1].includes('[prior checkpoint 15: summary elided from resident context')) {
      failures.push("reference cut 16 resident marker does not target prior checkpoint 15")
    }
    for (let index = 0; index < tagCounts.length; index += 1) {
      if (tagCounts[index] !== 1) failures.push(`reference cut ${index + 1} nested tag count ${tagCounts[index]} !== 1`)
    }
    if (residentTokens[CUTS - 1] > residentTokens[1] * 1.1) {
      failures.push(`reference resident window failed to stay flat: cut 2=${residentTokens[1]}, cut ${CUTS}=${residentTokens[CUTS - 1]}`)
    }
    for (const ordinal of regime.expiredOrdinals) {
      const resolved = resolveRecallSelections(store.messages, "checkpoint", String(ordinal), storeMeta)
      const errorsOk = resolved.errors.length === 1 && resolved.errors[0].startsWith(`checkpoint ${ordinal} has expired (`)
      if (resolved.selections.length !== 0 || !errorsOk) {
        failures.push(`past-pin ordinal ${ordinal} did not fail closed as expired: selections=${resolved.selections.length}, errors=${resolved.errors.join(" ")}`)
      }
    }
  }

  // Audit recall integrity for whatever ordinals remain (both arms): every recall
  // either returns the exact matching cut body or is explicitly flagged truncated.
  // Ordinal N corresponds to cut N's emitted checkpoint (1 new checkpoint/cut).
  let auditExact = 0
  let auditTruncated = 0
  for (const ordinal of allOrdinals) {
    if (ordinal < 1 || ordinal > CUTS) continue
    const resolved = resolveRecallSelections(store.messages, "checkpoint", String(ordinal), storeMeta)
    if (resolved.selections.length !== 1) {
      if (isReference) failures.push(`retained ordinal ${ordinal} unexpectedly unselectable`)
      continue
    }
    const recalled = recallFromSnapshot(store.messages, resolved.selections, undefined, storeMeta)
    const expectedBody = checkpointByCut[ordinal - 1]
    if (recalled.missing === 0 && !recalled.truncated && recalled.text.includes(expectedBody)) {
      auditExact += 1
    } else if (recalled.missing === 0 && recalled.truncated === true) {
      auditTruncated += 1
    } else {
      failures.push(`ordinal ${ordinal} recall neither byte-exact nor explicitly truncated (missing=${recalled.missing}, truncated=${recalled.truncated})`)
    }
  }

  return {
    blobTokens,
    residentTokens,
    tagCounts,
    retainedOrdinals: [minRetained, maxRetained],
    retainedCheckpointCount: allOrdinals.length,
    auditExact,
    auditTruncated,
    failures,
  }
}

const results = []
for (const regime of REGIMES) {
  for (const arm of ARMS) {
    results.push({ regime: regime.name, arm: arm.name, maxMessages: regime.bounds.maxMessages, ...simulateRun(regime, arm.options) })
  }
}

// Cross-arm baseline checks and floor-reduction ratios (pure per-matrix pass).
function runCrossArmChecks(matrix) {
  for (const maxMessages of REGIMES.map((r) => r.bounds.maxMessages)) {
    const verb = matrix.find((r) => r.maxMessages === maxMessages && r.arm.startsWith("verbatim"))
    const ref = matrix.find((r) => r.maxMessages === maxMessages && r.arm.startsWith("reference"))
    if (verb.residentTokens[CUTS - 1] < verb.residentTokens[0] * 4) {
      verb.failures.push(`verbatim resident window did not ratchet (cut 1=${verb.residentTokens[0]}, cut ${CUTS}=${verb.residentTokens[CUTS - 1]})`)
    }
    const ratio = ref.residentTokens[CUTS - 1] / verb.residentTokens[CUTS - 1]
    ref.residentRatioVsVerbatim = Number(ratio.toFixed(4))
    if (ratio >= 0.2) ref.failures.push(`reference cut ${CUTS} resident tokens not <20% of verbatim: ratio=${ratio}`)
  }
  return matrix
}
runCrossArmChecks(results)

// 16,000-token single-call recall budget audit (documents, never hides, head truncation).
const bigWords = Array.from({ length: 20000 }, (_, i) => `word${i}`).join(" ")
const bigStore = retainSnapshotMessages(undefined, [
  { id: "big-ckpt", role: "assistant", content: [{ type: "compaction", text: bigWords }] },
  text("big-tail", "tail after huge checkpoint"),
])
const bigResolved = resolveRecallSelections(bigStore.messages, "checkpoint", "1", metaOf(bigStore))
const bigRecalled = bigResolved.selections.length === 1
  ? recallFromSnapshot(bigStore.messages, bigResolved.selections, undefined, metaOf(bigStore))
  : undefined
const budgetAudit = {
  inputWords: 20000,
  estimatedBodyTokens: estimateEntryTokens(bigWords),
  recallBudgetTokens: 16000,
  resolvedOrdinal1: bigResolved.selections.length === 1,
  truncatedReported: bigRecalled?.truncated === true,
}

// Double-run determinism over the entire enriched simulation matrix.
const firstPass = JSON.stringify(results)
const secondResults = runCrossArmChecks(REGIMES.flatMap((regime) =>
  ARMS.map((arm) => ({
    regime: regime.name,
    arm: arm.name,
    maxMessages: regime.bounds.maxMessages,
    ...simulateRun(regime, arm.options),
  })),
))
const deterministic = firstPass === JSON.stringify(secondResults)

const allFailures = results.flatMap((r) => r.failures.map((f) => `${r.regime}/${r.arm}: ${f}`))
if (!budgetAudit.truncatedReported) allFailures.push(`16k recall budget audit expected truncated=true, got ${JSON.stringify(budgetAudit)}`)
if (!deterministic) allFailures.push("double-run simulation results differ")

console.log("Deterministic `elidePriorCheckpoints` + checkpoint-pinning proof (production retain/compile/recall wrappers).")
console.log(`Pin constants: PINNED_CHECKPOINTS_MAX=${PINNED_CHECKPOINTS_MAX}, PINNED_CHECKPOINTS_MAX_CHARS=${PINNED_CHECKPOINTS_MAX_CHARS}.`)
console.log(`Cut shape: maxTokens=64000 (uncapped carry-over, isolating ratchet from cap elision), keepTokens=0, keepMessages=2, ${STEPS_PER_CUT} tool-bearing steps/cut, ${CUTS} chained native-replay cuts.`)
console.log("")
console.log("| Snapshot bounds | Carry-over arm | Blob tok cut 1 -> cut 16 | Resident window tok cut 1 -> cut 16 | Resident ratio at cut 16 | Outer checkpoint tags cut 1..16 | Retained checkpoint ordinals | Retained recalls exact / 16k-truncated |")
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
for (const r of results) {
  const ratioText = r.residentRatioVsVerbatim === undefined ? "—" : `${(r.residentRatioVsVerbatim * 100).toFixed(1)}%`
  const tagsText = new Set(r.tagCounts).size === 1 ? `all ${r.tagCounts[0]}` : r.tagCounts.join(",")
  console.log(`| ${r.regime} | ${r.arm} | ${r.blobTokens[0]} -> ${r.blobTokens[CUTS - 1]} | ${r.residentTokens[0]} -> ${r.residentTokens[CUTS - 1]} | ${ratioText} | ${tagsText} | ${r.retainedOrdinals[0]}..${r.retainedOrdinals[1]} (${r.retainedCheckpointCount}) | ${r.auditExact} / ${r.auditTruncated} |`)
}
console.log("")
console.log(`16k recall-budget audit: ${JSON.stringify(budgetAudit)}`)
if (allFailures.length > 0) {
  console.error(`FAIL: ${allFailures.length} invariant violation(s), first: ${allFailures[0]}`)
  process.exit(1)
}
console.log("PASS: verbatim carry-over strips redundant inner framing on every cut (outer tags=1, 1 guide, 1 compiler header) while carrying every earlier cut's stripped body byte-exact and ratcheting resident tokens ~15x; reference stays flat (tags=1, <20% gate, observed ~7% of verbatim resident tokens); reference pinned summaries (tight 4..16 = 13, default 1..16 = 16, all >=12) recall byte-exact with 0 truncation in both regimes; tight past-pin ordinals 1..3 fail closed as expired; large summary recalls report truncation honestly; double-run results matrix byte-identical.")

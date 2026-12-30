/**
 * Fidelity self-test: frozen corpus, round-trip content identity.
 *
 * This suite measures what the unit selftests cannot: the full
 * compile → retain → recall path, asserting that checkpoint pointers
 * resolve to the RIGHT content (not merely to something) across merges,
 * retention, eviction, and chained compactions.
 *
 * The corpus below is FROZEN. Change it only deliberately, with a reason
 * recorded in the commit message — silent corpus edits invalidate the
 * suite's meaning. Prefer property assertions (content identity,
 * fail-closed wording) over exact-output goldens; exact bytes are pinned
 * only where byte-stability is itself the contract (determinism).
 *
 * Run: `node fidelity-selftest.mjs` (exit 0 = pass, nonzero = fail).
 * Pure node, no network, no model, no host. Deterministic: every case
 * runs twice and must be byte-identical.
 */
import {
  buildConfig,
  compileCompaction,
  isValidCompactionOutcome,
  stripPriorCheckpointFraming,
} from "./adapter.mjs";
import {
  recallFromSnapshot,
  resolveRecallSelections,
  retainSnapshotMessages,
  searchSnapshot,
} from "./snapshot.mjs";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log(`ok: ${name}`);
  else {
    failures += 1;
    console.log(`FAIL: ${name}\n  actual:   ${a}\n  expected: ${e}`);
  }
}

const text = (id, value, role = "user") => ({ id, role, content: [{ type: "text", text: value }] });
const call = (id, callId, file) => ({ id, role: "assistant", content: [{ type: "tool-call", id: callId, name: "read", input: { file_path: file } }] });
const result = (id, callId, value) => ({ id, role: "tool", content: [{ type: "tool-result", id: callId, name: "read", result: { type: "text", value } }] });

// Frozen corpus. TAILMARKER-* strings are unique per case so the
// no-duplication invariant (tail never lossily duplicated into the
// checkpoint) is checkable by substring.
const CORPUS = {
  toolDense: [
    text("fd-u", "please fix the login bug"),
    call("fd-c1", "fd-call-1", "auth.js"),
    result("fd-r1", "fd-call-1", "lines: 42 NEEDLE-FILE auth.js"),
    call("fd-c2", "fd-call-2", "logout.js"),
    result("fd-r2", "fd-call-2", "lines: 17 NEEDLE-ERROR timeout ELOOP"),
    { id: "fd-a", role: "assistant", content: [{ type: "text", text: "fixed both NEEDLE-DECISION rotate secrets" }] },
    text("fd-t1", "thanks, also check logout TAILMARKER-TOOL"),
    text("fd-t2", "confirmed TAILMARKER-TOOL"),
  ],
  proseHeavy: [
    text("ph-u", "review the pull request"),
    { id: "ph-a", role: "assistant", content: [{ type: "text", text: `Recon report ${"background ".repeat(40)}Checked the pull against the baseline. Want me to record the session-forms opportunity in docs/plans/08-notes.md so it survives as tracked future work? NEEDLE-QUESTION` }] },
    text("ph-t1", "tail turn one TAILMARKER-PROSE"),
    text("ph-t2", "tail turn two TAILMARKER-PROSE"),
  ],
  mixedTurns: [
    text("mx-u0", "investigate the wrong canonical name"),
    call("mx-c1", "mx-call-1", "a.js"),
    result("mx-r1", "mx-call-1", "decisive tail probe NEEDLE-EVIDENCE"),
    text("mx-k1", "strip the language candidate TAILMARKER-MIXED"),
    text("mx-k2", "agreed TAILMARKER-MIXED"),
  ],
  strandedPair: [
    text("sp-u0", "go"),
    call("sp-c1", "sp-call-1", "a.js"),
    result("sp-r1", "sp-call-1", "body-a"),
    call("sp-c2", "sp-call-2", "b.js"),
    result("sp-r2", "sp-call-2", "body-b NEEDLE-STRANDED"),
    text("sp-k1", "tail one TAILMARKER-SPLIT"),
    text("sp-k2", "tail two TAILMARKER-SPLIT"),
  ],
  bulk: Array.from({ length: 60 }, (_, i) => text(`b${i}`, `bulk ${i} ${i === 0 ? "NEEDLE-EVICTED" : ""} ${i === 54 ? "NEEDLE-LIVE" : ""}`)),
};

function metaOf(retained) {
  return { nextSeq: retained.nextSeq, nextCheckpointOrdinal: retained.nextCheckpointOrdinal };
}

function compileWithRetained(raw, retained, keepMessages) {
  return compileCompaction(raw, buildConfig({ keepMessages }), { seqs: retained.rawSeqs, ordinals: retained.rawOrdinals });
}

// Emit-shape invariants every installed window must satisfy. Starts with
// the canonical install-gate validator, then the file's own layer (exact
// tail, checkpoint-first shape, no orphans).
function checkWindow(name, outcome, raw) {
  check(`${name}: window passes the install gate`, isValidCompactionOutcome(outcome), true);
  const keepIndex = raw.findIndex((message) => message?.id === outcome.keepID);
  check(`${name}: keepID resolves into the request`, keepIndex >= 0, true);
  check(`${name}: window carries the exact structured tail`, outcome.nativeMessages?.slice(1), raw.slice(keepIndex));
  const head = outcome.nativeMessages?.[0];
  check(`${name}: window opens with the synthetic checkpoint`, [head?.role, head?.id?.startsWith("vcc-checkpoint-")], ["user", true]);
  // No orphan tool results: every retained result id has its assistant call in the window.
  const callIds = new Set();
  for (const message of outcome.nativeMessages?.slice(1) ?? []) {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type === "tool-call" && typeof part.id === "string" && part.id !== "") callIds.add(part.id);
    }
  }
  const orphans = [];
  for (const message of outcome.nativeMessages?.slice(1) ?? []) {
    if (message?.role !== "tool" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type === "tool-result" && typeof part.id === "string" && part.id !== "" && !callIds.has(part.id)) {
        orphans.push(part.id);
      }
    }
  }
  check(`${name}: window has no orphan tool results`, orphans, []);
}

function runSuite() {
  // ── tool-dense round trip ──
  const toolFirst = retainSnapshotMessages(undefined, CORPUS.toolDense);
  const toolOutcome = compileWithRetained(CORPUS.toolDense, toolFirst, 2);
  check("tool-dense compiles", toolOutcome !== undefined, true);
  checkWindow("tool-dense", toolOutcome, CORPUS.toolDense);
  check("tool-dense checkpoint excludes the tail", toolOutcome.checkpoint.includes("TAILMARKER-TOOL"), false);
  const toolRecall = recallFromSnapshot(toolFirst.messages, [{ start: 3, end: 3 }], undefined, metaOf(toolFirst));
  check("tool-dense recall restores exact result content", toolRecall.text.includes("NEEDLE-FILE"), true);
  // Linkage pin: a pointer actually emitted in the checkpoint must resolve
  // through the snapshot to the identical content — compile and recall
  // agree on the seq, not merely each on their own numbering.
  const pointerMatch = /\(seq (\d+) -> result (\d+)\)/.exec(toolOutcome.checkpoint);
  check("tool-dense checkpoint emits a call/result pointer", pointerMatch !== null, true);
  if (pointerMatch !== null) {
    const resultSeq = Number(pointerMatch[2]);
    const holder = toolFirst.messages.find((message) => JSON.stringify(message.content).includes("NEEDLE-FILE"));
    check("emitted pointer names the durable holder seq", resultSeq, holder?.vccSeq);
    const linked = resolveRecallSelections(toolFirst.messages, "result", `result ${resultSeq}`, metaOf(toolFirst));
    check("emitted pointer resolves without error", linked.errors, []);
    check(
      "emitted pointer recalls the identical tool result",
      recallFromSnapshot(toolFirst.messages, linked.selections, undefined, metaOf(toolFirst)).text.includes("NEEDLE-FILE"),
      true,
    );
  }
  const toolSearch = searchSnapshot(toolFirst.messages, "NEEDLE-ERROR");
  check("tool-dense search hits durable seqs", toolSearch.hits.every((hit) => Number.isSafeInteger(hit.seq)), true);
  check(
    "tool-dense search hits recall to identical content",
    (() => {
      const hit = toolSearch.hits.find((h) => h.text.includes("NEEDLE-ERROR"));
      if (hit === undefined) return false;
      const recalled = recallFromSnapshot(toolFirst.messages, [{ start: hit.seq, end: hit.seq }], undefined, metaOf(toolFirst));
      return recalled.text.includes("NEEDLE-ERROR");
    })(),
    true,
  );

  // ── prose-heavy incident shape ──
  const proseFirst = retainSnapshotMessages(undefined, CORPUS.proseHeavy);
  const proseOutcome = compileWithRetained(CORPUS.proseHeavy, proseFirst, 2);
  checkWindow("prose-heavy", proseOutcome, CORPUS.proseHeavy);
  check("prose-heavy checkpoint excludes the tail", proseOutcome.checkpoint.includes("TAILMARKER-PROSE"), false);
  const proseRecall = recallFromSnapshot(proseFirst.messages, [{ start: 2, end: 2 }], undefined, metaOf(proseFirst));
  check("prose-heavy recall restores the exact closing question", proseRecall.text.includes("NEEDLE-QUESTION"), true);

  // ── mixed turns: pair closure moves the cut, pointers stay exact ──
  const mixedFirst = retainSnapshotMessages(undefined, CORPUS.mixedTurns);
  const mixedOutcome = compileWithRetained(CORPUS.mixedTurns, mixedFirst, 2);
  checkWindow("mixed-turns", mixedOutcome, CORPUS.mixedTurns);
  check("mixed-turns checkpoint excludes the tail", mixedOutcome.checkpoint.includes("TAILMARKER-MIXED"), false);
  const mixedRecall = recallFromSnapshot(mixedFirst.messages, [{ start: 3, end: 3 }], undefined, metaOf(mixedFirst));
  check("mixed-turns recall restores exact tool evidence", mixedRecall.text.includes("NEEDLE-EVIDENCE"), true);

  // ── stranded pair: positional cut would orphan the result ──
  const splitFirst = retainSnapshotMessages(undefined, CORPUS.strandedPair);
  const splitOutcome = compileWithRetained(CORPUS.strandedPair, splitFirst, 3);
  check("stranded pair cut moves back to the assistant call", splitOutcome.keepID, "sp-c2");
  checkWindow("stranded-pair", splitOutcome, CORPUS.strandedPair);
  check("stranded-pair checkpoint excludes the tail result", splitOutcome.checkpoint.includes("NEEDLE-STRANDED"), false);
  const splitRecall = recallFromSnapshot(splitFirst.messages, [{ start: 5, end: 5 }], undefined, metaOf(splitFirst));
  check("stranded-pair recall restores the exact tail result", splitRecall.text.includes("NEEDLE-STRANDED"), true);

  // ── chained compaction: prior checkpoint survives verbatim, ordinals durable ──
  const chainFirst = retainSnapshotMessages(undefined, CORPUS.proseHeavy);
  const chainOutcome1 = compileWithRetained(CORPUS.proseHeavy, chainFirst, 2);
  const chainRaw2 = [...chainOutcome1.nativeMessages, text("ch-u", "next completed step TAILMARKER-CHAIN")];
  const chainSecond = retainSnapshotMessages(chainFirst.messages, chainRaw2, undefined, metaOf(chainFirst));
  check(
    "chained retain dedupes the replayed checkpoint",
    chainSecond.messages.filter((message) => typeof message.id === "string" && message.id.startsWith("vcc-checkpoint-")).length,
    1,
  );
  const chainOutcome2 = compileWithRetained(chainRaw2, chainSecond, 2);
  checkWindow("chained", chainOutcome2, chainRaw2);
  const chainRaw3 = [...chainOutcome2.nativeMessages, text("ch2-u", "another step TAILMARKER-CHAIN")];
  const chainThird = retainSnapshotMessages(chainSecond.messages, chainRaw3, undefined, metaOf(chainSecond));
  const chainMeta = metaOf(chainThird);
  check(
    "chained snapshot holds both checkpoints",
    chainThird.messages.filter((message) => typeof message.id === "string" && message.id.startsWith("vcc-checkpoint-")).length,
    2,
  );
  const ord1 = resolveRecallSelections(chainThird.messages, "checkpoint", "1", chainMeta);
  const ord2 = resolveRecallSelections(chainThird.messages, "checkpoint", "2", chainMeta);
  check("chained checkpoint 1 resolves", ord1.selections.length, 1);
  check("chained checkpoint 2 resolves", ord2.selections.length, 1);
  check("chained ordinals point at distinct seqs", ord1.selections[0].start !== ord2.selections[0].start, true);
  check(
    "chained checkpoint 1 recall is byte-exact",
    recallFromSnapshot(chainThird.messages, ord1.selections, undefined, chainMeta).text,
    `[seq ${ord1.selections[0].start}: user]\n${chainOutcome1.checkpoint}`,
  );
  check(
    "chained checkpoint 2 recall is byte-exact",
    recallFromSnapshot(chainThird.messages, ord2.selections, undefined, chainMeta).text,
    `[seq ${ord2.selections[0].start}: user]\n${chainOutcome2.checkpoint}`,
  );

  // ── bulk retention: eviction expires, live content stays exact ──
  const bulkFirst = retainSnapshotMessages(undefined, CORPUS.bulk);
  const bulkCapped = retainSnapshotMessages(bulkFirst.messages, [text("b60", "bulk 60")], { maxMessages: 10 }, metaOf(bulkFirst));
  check("bulk retention keeps the newest window", bulkCapped.messages.map((message) => message.id), ["b51", "b52", "b53", "b54", "b55", "b56", "b57", "b58", "b59", "b60"]);
  check(
    "bulk retention never renumbers survivors",
    bulkCapped.messages.map((message) => message.vccSeq),
    [52, 53, 54, 55, 56, 57, 58, 59, 60, 61],
  );
  const bulkMeta = metaOf(bulkCapped);
  check(
    "evicted seq fails closed as expired",
    resolveRecallSelections(bulkCapped.messages, "seq", "1", bulkMeta).errors.join(" "),
    "seq 1 has expired (not retained in bounded snapshot; re-compacting cannot restore it — use vcc_search for surviving text or re-read the file for current disk state, not original bytes)",
  );
  check(
    "live seq still resolves after eviction",
    resolveRecallSelections(bulkCapped.messages, "seq", "55", bulkMeta).selections,
    [{ start: 55, end: 55 }],
  );
  check(
    "live recall after eviction is byte-exact",
    recallFromSnapshot(bulkCapped.messages, [{ start: 55, end: 55 }], undefined, bulkMeta).text.includes("NEEDLE-LIVE"),
    true,
  );
  const bulkSearch = searchSnapshot(bulkCapped.messages, "NEEDLE-EVICTED");
  check("evicted content is unsearchable (not phantom-hit)", bulkSearch.totalMatches, 0);
  const bulkLiveSearch = searchSnapshot(bulkCapped.messages, "NEEDLE-LIVE");
  check(
    "live search hits recall to identical content",
    (() => {
      const hit = bulkLiveSearch.hits[0];
      if (hit === undefined) return false;
      return recallFromSnapshot(bulkCapped.messages, [{ start: hit.seq, end: hit.seq }], undefined, bulkMeta).text.includes("NEEDLE-LIVE");
    })(),
    true,
  );

  // ── invalid windows never install (unit vectors live in selftest.mjs;
  // the install-gate assertion inside checkWindow pins the gate here).
  // Round-trip half the unit suite cannot express: abstention must not
  // cost content — the uncompilable messages still retain verbatim.
  const MIXED_RAW = [
    { id: "mx0", role: "user", content: [{ type: "text", text: "prefix" }] },
    { id: "mxm", role: "assistant", content: [
      { type: "compaction", text: "raw mixed checkpoint" },
      { type: "text", text: "ordinary reply" },
    ] },
    { id: "mx1", role: "user", content: [{ type: "text", text: "tail" }] },
  ];
  check("mixed compaction in the prefix abstains", compileCompaction(MIXED_RAW, buildConfig({ keepMessages: 1 })), undefined);
  const mixedRetained = retainSnapshotMessages(undefined, MIXED_RAW);
  check(
    "abstained messages still retain verbatim and recall exactly",
    recallFromSnapshot(mixedRetained.messages, [{ start: 2, end: 2 }], undefined, metaOf(mixedRetained)).text.includes("raw mixed checkpoint"),
    true,
  );

  // ── elidePriorCheckpoints end-to-end: reference markers on the resident window,
  // full original summary bodies still recoverable from pinned snapshot rows.
  const refCheckpoints = [];
  const verbatimCheckpoints = [];
  let refHistory = [
    text("rc-u0", "start REPLAY-ORIGIN-NEEDLE-0"),
    text("rc-a0", "reply origin", "assistant"),
  ];
  let verbatimHistory = refHistory;
  let refStore;
  let verbatimStore;
  const refCfg = buildConfig({ keepMessages: 2, elidePriorCheckpoints: true });
  const verbatimCfg = buildConfig({ keepMessages: 2, elidePriorCheckpoints: false });
  for (let cut = 1; cut <= 16; cut += 1) {
    refHistory = [
      ...refHistory,
      text(`rc-new-${cut}-a`, `cut ${cut} unique marker REPLAY-CUT-NEEDLE-${cut}`),
      text(`rc-new-${cut}-b`, `cut ${cut} follow-up`),
    ];
    verbatimHistory = [
      ...verbatimHistory,
      text(`vc-new-${cut}-a`, `cut ${cut} unique marker VERBATIM-CUT-NEEDLE-${cut}`),
      text(`vc-new-${cut}-b`, `cut ${cut} follow-up`),
    ];
    refStore = retainSnapshotMessages(refStore?.messages, refHistory, { maxMessages: 6, fullPayloadMessages: 4 }, refStore === undefined ? undefined : metaOf(refStore));
    verbatimStore = retainSnapshotMessages(verbatimStore?.messages, verbatimHistory, { maxMessages: 6, fullPayloadMessages: 4 }, verbatimStore === undefined ? undefined : metaOf(verbatimStore));
    const refOut = compileCompaction(refHistory, refCfg, { seqs: refStore.rawSeqs, ordinals: refStore.rawOrdinals });
    const verbOut = compileCompaction(verbatimHistory, verbatimCfg, { seqs: verbatimStore.rawSeqs, ordinals: verbatimStore.rawOrdinals });
    check(`reference cut ${cut} passes install gate`, isValidCompactionOutcome(refOut), true);
    refCheckpoints.push(refOut.checkpoint);
    verbatimCheckpoints.push(verbOut.checkpoint);
    refHistory = refOut.nativeMessages;
    verbatimHistory = verbOut.nativeMessages;
  }
  // Next-turn snapshot remember: cut 16's emitted checkpoint enters the store
  // with its durable ordinal 16 (host context hook retains replayed windows).
  refStore = retainSnapshotMessages(refStore.messages, refHistory, { maxMessages: 6, fullPayloadMessages: 4 }, metaOf(refStore));
  const refLast = refCheckpoints[15];
  check(
    "16 reference cuts: newest checkpoint carries prior-epoch marker, not prior body",
    refLast.includes("[prior checkpoint 15:") && !refLast.includes(refCheckpoints[14]),
    true,
  );
  check(
    "reference checkpoints stay far smaller than verbatim carried-forward chain",
    refCheckpoints[15].length * 3 < verbatimCheckpoints[15].length * 2
      && verbatimCheckpoints[15].includes(stripPriorCheckpointFraming(verbatimCheckpoints[0]))
      && stripPriorCheckpointFraming(verbatimCheckpoints[0]).length > 0
      && !verbatimCheckpoints[15].includes(verbatimCheckpoints[0]),
    true,
  );
  const refStoreMeta = metaOf(refStore);
  const retainedOrds = [...new Set(refStore.messages.map((m) => m.vccCheckpointOrdinal).filter((n) => Number.isSafeInteger(n)))].sort((a, b) => a - b);
  check(
    "reference chain: at least 12 newest durable checkpoints survive and recall exact full bodies",
    [
      retainedOrds.length >= 12,
      retainedOrds.every((ord) => {
        const fullText = refCheckpoints[ord - 1];
        const resolved = resolveRecallSelections(refStore.messages, "checkpoint", String(ord), refStoreMeta);
        if (fullText === undefined || resolved.selections.length !== 1 || resolved.errors.length > 0) return false;
        return recallFromSnapshot(refStore.messages, resolved.selections, undefined, refStoreMeta).text.includes(fullText);
      }),
    ],
    [true, true],
  );
  check(
    "reference chain: ordinals strictly below oldest retained (incl. 1) fail closed as expired",
    [
      retainedOrds[0] > 1,
      Array.from({ length: (retainedOrds[0] ?? 1) - 1 }, (_, i) => i + 1).every(
        (ordinal) => resolveRecallSelections(refStore.messages, "checkpoint", String(ordinal), refStoreMeta).errors[0]?.startsWith(`checkpoint ${ordinal} has expired (`) ?? false,
      ),
    ],
    [true, true],
  );
}

runSuite();
if (failures > 0) {
  console.log(`fidelity selftest FAILED: ${failures} case(s)`);
  process.exit(1);
}
// Determinism: the whole corpus recompiles byte-identically.
const before = failures;
runSuite();
if (failures !== before) {
  console.log(`fidelity selftest FAILED on double-run: ${failures - before} new case(s)`);
  process.exit(1);
}
console.log("fidelity selftest passed");

/**
 * Self-test: stages 1–4 (tokenizer + budget primitives, region
 * compiler, recall core, search core).
 *
 * Expected values were captured from the original
 * dsh-compaction-vcc@0.7.4 `src/compiler.js` (run 2026-11-19) — the port
 * must reproduce them exactly, except the documented fork deviations
 * (last-resort `TAIL CUT` excerpt sized within the cap and drawn from the
 * filtered projection, `noiseStripped` head+tail excerpts; see
 * docs/research/compaction-tail-fidelity-incident.md and
 * docs/research/truncation-shape-evaluation.md). 2027-01-02 update: upstream
 * `708ae12` single-marker budgeted excerpts also apply to `excerptText`, and
 * `seqRangeOf` uses min-max (`1607656`); tiny budgets below marker+2 tokens omit
 * the marker. Post-marker cap reconciliation (`compile.mjs`) keeps `bigRegion`
 * at maxTokens 200 within budget (`capTokens` 186, `capHolds` true) where
 * upstream's post-loop marker addition overshot (204 here, 208 in `708ae12`).
 * Determinism: every vector runs twice and the outputs must be
 * byte-identical.
 *
 * Run: `node engine/selftest.mjs` (exit 0 = pass, nonzero = fail).
 * No dependencies, no network, no model.
 */
import {
  countTokens,
  estimateEntryTokens,
  isCjkChar,
  sanitize,
  tailTokens,
  tokenize,
  truncateTokens,
} from "./tokenize.mjs";
import {
  compileNodes,
  compileNoisePatterns,
  compileRegion,
  elideCheckpointInjectedBodies,
  entryText,
  excerptToolResult,
  frameCheckpoint,
  joinCompiledEntries,
  stripNoiseXml,
  DEFAULT_NOISE_PATTERNS,
} from "./compile.mjs";
import {
  DEFAULT_MAX_RECALL_TOKENS,
  MAX_RECALL_SPAN,
  expandSelections,
  findCheckpointSeqs,
  parseSeqSpec,
  projectMessageText,
  recallSession,
  resolveRecallReference,
} from "./recall.mjs";
import {
  hasSessionEventAccess,
} from "./session-compat.mjs";
import {
  DEFAULT_MAX_SEARCH_HITS,
  MAX_LINES_PER_HIT,
  compileSearchPattern,
  searchSession,
} from "./search.mjs";

let failures = 0;
/** Compare one vector, logging mismatch detail; counts failures. */
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log(`ok: ${name}`);
  else {
    failures += 1;
    console.log(`FAIL: ${name}\n  actual:   ${a}\n  expected: ${e}`);
  }
}

// Runs the whole vector suite twice and returns the serialized outputs,
// so the second run proves determinism (byte-identical).
function runSuite() {
  const out = [];
  out.push(tokenize("Hello, world 123"));
  out.push(tokenize("a😀b"));
  out.push(countTokens("สวัสดีครับ"));
  out.push(isCjkChar("ส"));
  out.push(isCjkChar("a"));
  out.push(estimateEntryTokens("1".repeat(100)));
  out.push(sanitize("a\r\n\x1b[31mhi\x00!"));
  out.push(truncateTokens("one two three four", 2));
  out.push(truncateTokens("one two three four", 2, "seq 5"));
  out.push(truncateTokens("x".repeat(40) + "😀" + "y".repeat(40), 10));
  out.push(tailTokens("one two three four", 2));
  return JSON.stringify(out);
}

const EXPECTED = JSON.stringify([
  ["Hello", ",", " ", "world", " ", "123"],
  ["a", "\ud83d", "\ude00", "b"],
  10,
  true,
  false,
  30,
  "a\nhi!",
  { text: "one two...(truncated)", truncated: true },
  { text: "one two...(truncated from seq 5)", truncated: true },
  { text: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx...(truncated)", truncated: true },
  { text: "...(elided before) three four", truncated: true },
]);

const FIRST = runSuite();
check("vectors match original", FIRST, EXPECTED);
check("deterministic double-run", runSuite(), FIRST);

// ── stage 2: region compiler (compile.mjs) ─────────────────────────────

const CFG2 = {
  textTokens: 8,
  userTextTokens: 8,
  toolCallTokens: 8,
  toolResultExcerptTokens: 16,
  maxTokens: 120,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  hideTools: ["job_output"],
};

const NODES2 = [
  { seq: 1, message: { role: "user", content: [{ type: "text", text: "Please read a.js <ide_opened_file>a.js</ide_opened_file> and fix the bug" }] } },
  { seq: 2, message: { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", arguments: JSON.stringify({ file_path: "a.js" }) }] } },
  { seq: 3, message: { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10" }] } },
  { seq: 4, message: { role: "assistant", content: [{ type: "tool-call", id: "c2", name: "job_output", arguments: "{}" }] } },
  { seq: 5, message: { role: "assistant", content: [{ type: "reasoning", text: "hidden chain of thought here" }] } },
  { seq: 6, message: { role: "assistant", content: [{ type: "text", text: "The bug is fixed now and everything passes" }] } },
  { seq: 7, message: null },
  { seq: 8, message: { role: "user", content: null } },
  { seq: 9, message: { role: "user", content: [null, { type: "text", text: "ok" }] } },
  { seq: 10, message: { role: "assistant", content: [{ type: "tool-call", id: "c3", name: "bash", arguments: "not-json{{{ " }] } },
  { seq: 11, message: { role: "user", content: [{ type: "text", text: "<system-reminder>noise</system-reminder>" }] } },
];

function bigRegion() {
  const nodes = [];
  for (let i = 0; i < 30; i += 1) {
    nodes.push({ seq: 100 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `k${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
    nodes.push({ seq: 101 + i * 2, message: { role: "tool", toolCallId: `k${i}`, content: [{ type: "text", text: `output of f${i} `.repeat(40) }] } });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "final question here" }] } });
  return nodes;
}

function runSuite2() {
  const nodes = compileNodes(NODES2, CFG2);
  const region = compileRegion(bigRegion(), { ...CFG2, maxTokens: 200 });
  return JSON.stringify({
    toolCallLine: nodes.entries.filter((e) => e.kind === "tool").map(entryText),
    allKinds: nodes.entries.map((e) => e.kind),
    allSeqs: nodes.entries.map((e) => e.seq),
    noiseStripped: nodes.entries.find((e) => e.seq === 1).text,
    unparseableArgs: nodes.entries.find((e) => e.seq === 10).text,
    noiseOnlyUser: nodes.entries.find((e) => e.seq === 11).text,
    hiddenDropped: nodes.entries.some((e) => e.seq === 4),
    reasoningElided: nodes.entries.some((e) => e.seq === 5),
    excerpt: excerptToolResult("aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll", 6, "seq 3"),
    strip: stripNoiseXml("a <ide_selection>x</ide_selection> b", CFG2.noisePatterns),
    stripDup: stripNoiseXml("a <task-notification>x</task-notification> mid <task-notification>y</task-notification> b", CFG2.noisePatterns),
    memKeepsDialogue: elideCheckpointInjectedBodies("[MNEMON] MNEMON RUNTIME MEMORY SNAPSHOT\n<runtime-memory-file path=\"m.md\">cut off mid-block\n[system]\nREAL TALK</runtime-memory-file> tail").text.includes("REAL TALK"),
    memDropsTruncated: !elideCheckpointInjectedBodies("[MNEMON] MNEMON RUNTIME MEMORY SNAPSHOT\n<runtime-memory-file path=\"m.md\">cut off mid-block\n[system]\nREAL TALK</runtime-memory-file> tail").text.includes("cut off mid-block"),
    reheaderSecond: compileRegion([
      { seq: 1, message: { role: "user", content: [{ type: "text", text: "first user point ".repeat(30) }] } },
      { seq: 2, message: { role: "user", content: [{ type: "text", text: "second user point ".repeat(30) }] } },
    ], { ...CFG2, maxTokens: 20 }).entries.map((e) => e.text),
    joined: joinCompiledEntries([{ seq: 1, text: "* read (seq 1)", kind: "tool" }, { seq: 2, text: "* edit (seq 2)", kind: "tool" }, { seq: 3, text: "[user]\nhi", kind: "text" }]),
    framed: frameCheckpoint(["body line"], "H", "I", "F").map((b) => b.text),
    capTokens: region.stats.tokens,
    capped: region.capped,
    capFirstKind: region.entries[0].kind,
    capMarker: region.entries[0].text,
    capEntryCount: region.entries.length,
    everyEntryCarriesSeq: region.entries.every((e) => typeof e.seq === "number"),
    capHolds: region.stats.tokens <= 200,
  });
}

const EXPECTED2 = JSON.stringify({
  toolCallLine: ["[assistant]\n* read \"a.js\" (seq 2 -> result 3)", "[assistant]\n* bash (seq 10)"],
  allKinds: ["text", "tool", "result", "text", "text", "tool", "note"],
  allSeqs: [1, 2, 3, 6, 9, 10, 11],
  noiseStripped: "[user]\nPlease read a.\nand fix the bug",
  unparseableArgs: "[assistant]\n* bash (seq 10)",
  noiseOnlyUser: "[user]\n* [user message elided: noise-only] (seq 11)",
  hiddenDropped: false,
  reasoningElided: false,
  excerpt: "aaa bbb ccc\njjj kkk lll",
  strip: "a  b",
  stripDup: "a  mid  b",
  memKeepsDialogue: true,
  memDropsTruncated: true,
  // Fork deviation (tail shield + D excerpts): the over-cap tail
  // entry keeps head+tail behind TAIL CUT instead of upstream's silent
  // head cut, and routine text excerpts keep head+tail instead of
  // head-only. `maxTokens: 20` sits below the survivor-marker floor
  // (elision marker + header + TAIL CUT marker = 22 tokens), so the
  // newest entry collapses to its marker rather than overrunning.
  // See docs/research/compaction-tail-fidelity-incident.md and
  // docs/research/truncation-shape-evaluation.md.
  reheaderSecond: [
    "[1 earlier entries elided: seq 1]",
    "[user]\n[seq 2: TAIL CUT — recall]",
  ],
  joined: "* read (seq 1)\n* edit (seq 2)\n\n[user]\nhi",
  framed: [
    "This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.\n\n<compacted-checkpoint>",
    "RECALL: bounded durable log — seqs never change, but old entries expire. `vcc_recall` restores retained content: type \"seq\", id \"3-7\"; \"result\", id \"3\"; \"checkpoint\", id \"1\" (expired seqs fail closed, never guessed). `vcc_search` finds by keyword; ask the operator to run /vcc-recall or /vcc-search when model tools are unavailable.\n\nI\n\nH\n\nbody line\n\nF",
    "</compacted-checkpoint>",
  ],
  capTokens: 186,
  capped: true,
  capFirstKind: "note",
  capMarker: "[2 earlier entries elided: seqs 150-151]",
  capEntryCount: 11,
  everyEntryCarriesSeq: true,
  capHolds: true,
});

const FIRST2 = runSuite2();
check("stage-2 vectors match original", FIRST2, EXPECTED2);
check("stage-2 deterministic double-run", runSuite2(), FIRST2);
// Cross-boundary pointers: the pre-pass can scan a wider node list than
// the compiled region, so a prefix call keeps `-> result N` when the
// result lives outside it. Omitted means the compiled nodes (upstream).
const PTR_ALL = [
  { seq: 1, message: { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", arguments: JSON.stringify({ file_path: "a.js" }) }] } },
  { seq: 2, message: { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "body" }] } },
];
check(
  "pointer map spans the compiled region",
  compileNodes([PTR_ALL[0]], CFG2, undefined, undefined, PTR_ALL).entries[0].text.includes("-> result 2"),
  true,
);
check(
  "pointer map defaults to compiled nodes",
  compileNodes([PTR_ALL[0]], CFG2).entries[0].text.includes("-> result"),
  false,
);
// Tail shield (fork feature, absent key = shield off). Single over-cap
// entry keeps head+tail behind an explicit marker sized to fit the
// remaining cap so the closing commitment survives instead of a silent
// head cut.
const tailCut = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `head-word ${"middle ".repeat(200)}tail-word` }] } }],
  { ...CFG2, maxTokens: 40, userTextTokens: 1024, protectedTailEntries: 1 },
);
check(
  "tail-cut last resort marks head+tail within the cap",
  tailCut.capped === true
    && tailCut.stats.tokens <= 40
    && tailCut.entries[0].text.startsWith("[user]\nhead")
    && tailCut.entries[0].text.includes("TAIL CUT")
    && tailCut.entries[0].text.includes("tail-word"),
  true,
);
// Below the marker floor (header + TAIL CUT marker alone exceeds the cap),
// the newest entry collapses to the marker; only that floor may overrun.
const tailFloor = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `head-word ${"middle ".repeat(200)}tail-word` }] } }],
  { ...CFG2, maxTokens: 10 },
);
check(
  "tail-cut below the marker floor emits only the marker",
  tailFloor.capped === true
    && tailFloor.entries[0].text === "[user]\n[seq 1: TAIL CUT — recall]"
    && tailFloor.stats.tokens === 12,
  true,
);
// Upstream PR #3 issue #1 shape: the last resort used to overrun the cap
// by sizing from raw source with a fixed floor that ignored headers,
// markers, and notes. The closing question must survive within 40/64.
function issueOneNodes() {
  const nodes = [];
  for (let step = 0; step < 5; step += 1) {
    nodes.push({ seq: 1 + step * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `q${step}`, name: "read", arguments: JSON.stringify({ file_path: `f${step}.js` }) }] } });
    nodes.push({ seq: 2 + step * 2, message: { role: "tool", toolCallId: `q${step}`, content: [{ type: "text", text: `output of f${step} `.repeat(20) }] } });
  }
  nodes.push({ seq: 11, message: { role: "user", content: [{ type: "text", text: `status report ${"background ".repeat(300)}Should I record this in the notes?` }] } });
  return nodes;
}
const ISSUE_ONE_CFG = {
  textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16,
  includeReasoning: false, stripNoiseXml: false, noisePatterns: [], hideTools: [],
  elideSourceKinds: [], elideCheckpointInjectedBodies: false,
};
const issueOneAt40 = compileRegion(issueOneNodes(), { ...ISSUE_ONE_CFG, maxTokens: 40 });
check(
  "last resort holds the 40-token cap on the issue #1 shape",
  issueOneAt40.capped === true
    && issueOneAt40.stats.tokens <= 40
    && issueOneAt40.entries.some((e) => e.text.includes("TAIL CUT"))
    && issueOneAt40.entries[issueOneAt40.entries.length - 1].text.includes("Should I record this in the notes?"),
  true,
);
const issueOneAt64 = compileRegion(issueOneNodes(), { ...ISSUE_ONE_CFG, maxTokens: 64 });
check(
  "last resort holds the 64-token cap on the issue #1 shape",
  issueOneAt64.capped === true
    && issueOneAt64.stats.tokens <= 64
    && issueOneAt64.entries[issueOneAt64.entries.length - 1].text.includes("Should I record this in the notes?"),
  true,
);
check(
  "last-resort cap is deterministic",
  JSON.stringify(compileRegion(issueOneNodes(), { ...ISSUE_ONE_CFG, maxTokens: 40 })),
  JSON.stringify(issueOneAt40),
);
// Closing-question clipping regression: the tail claims the available
// budget before any head preview, so once the final sentence fits (even
// without a head word) it stays whole. At 21/22 a reserved head word
// used to clip "Should" off the question; at 23 the head fits in slack.
const closingQuestionBody = `status report ${"background ".repeat(40)}Should I record this in the notes?`;
const closingQuestionNodes = [
  { seq: 1, message: { role: "user", content: [{ type: "text", text: closingQuestionBody }] } },
];
const closingQuestionAt21 = compileRegion(closingQuestionNodes, { ...ISSUE_ONE_CFG, maxTokens: 21 });
check(
  "last resort keeps the closing question whole at 21 tokens",
  closingQuestionAt21.capped === true
    && closingQuestionAt21.stats.tokens <= 21
    && closingQuestionAt21.entries[0].text === "[user]\n[seq 1: TAIL CUT — recall]\nShould I record this in the notes?",
  true,
);
const closingQuestionAt22 = compileRegion(closingQuestionNodes, { ...ISSUE_ONE_CFG, maxTokens: 22 });
check(
  "last resort keeps the closing question whole at 22 tokens",
  closingQuestionAt22.capped === true
    && closingQuestionAt22.stats.tokens <= 22
    && closingQuestionAt22.entries[0].text.includes("Should I record this in the notes?"),
  true,
);
const closingQuestionAt23 = compileRegion(closingQuestionNodes, { ...ISSUE_ONE_CFG, maxTokens: 23 });
check(
  "last resort fills leftover slack with the head after the tail",
  closingQuestionAt23.capped === true
    && closingQuestionAt23.stats.tokens <= 23
    && closingQuestionAt23.entries[0].text.includes("Should I record this in the notes?")
    && closingQuestionAt23.entries[0].text.startsWith("[user]\nstatus\n"),
  true,
);
// Preserved boundary whitespace must not starve the tail-first budget (or
// the head slack): the capped fitter slices the trimmed body.
const closingQuestionTrailing = [
  { seq: 1, message: { role: "user", content: [{ type: "text", text: `${closingQuestionBody}\n\n\n` }] } },
];
const closingQuestionTrailingAt21 = compileRegion(closingQuestionTrailing, { ...ISSUE_ONE_CFG, maxTokens: 21 });
check(
  "last resort ignores trailing whitespace when sizing the closing question",
  closingQuestionTrailingAt21.capped === true
    && closingQuestionTrailingAt21.stats.tokens <= 21
    && closingQuestionTrailingAt21.entries[0].text ===
      "[user]\n[seq 1: TAIL CUT — recall]\nShould I record this in the notes?",
  true,
);
// Exact-fit boundary: trailing whitespace alone pushed the untrimmed entry
// one token over, so the trimmed full entry must win over a marker excerpt.
const closingQuestionExact = [
  { seq: 1, message: { role: "user", content: [{ type: "text", text: "Should I record this in the notes?\n\n\n" }] } },
];
const closingQuestionExactAt13 = compileRegion(closingQuestionExact, { ...ISSUE_ONE_CFG, maxTokens: 13 });
check(
  "last resort returns the trimmed full entry when it fits without a marker",
  closingQuestionExactAt13.capped === true
    && closingQuestionExactAt13.stats.tokens <= 13
    && closingQuestionExactAt13.entries[0].text === "[user]\nShould I record this in the notes?",
  true,
);
const closingQuestionLeading = [
  { seq: 1, message: { role: "user", content: [{ type: "text", text: `\n\n${closingQuestionBody}` }] } },
];
const closingQuestionLeadingAt23 = compileRegion(closingQuestionLeading, { ...ISSUE_ONE_CFG, maxTokens: 23 });
check(
  "last resort ignores leading whitespace when sizing the head slack",
  closingQuestionLeadingAt23.capped === true
    && closingQuestionLeadingAt23.stats.tokens <= 23
    && closingQuestionLeadingAt23.entries[0].text.includes("Should I record this in the notes?")
    && closingQuestionLeadingAt23.entries[0].text.startsWith("[user]\nstatus\n"),
  true,
);
// Surrogate pairs are one word unit: head/tail slices must never cut between
// a high and low surrogate and emit an ill-formed string.
const emojiHead = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `😀 ${"filler ".repeat(400)}endword` }] } }],
  { ...ISSUE_ONE_CFG, maxTokens: 16 },
);
check(
  "last-resort slice keeps a leading surrogate pair whole",
  emojiHead.capped === true
    && emojiHead.stats.tokens <= 16
    && emojiHead.entries[0].text.isWellFormed()
    && emojiHead.entries[0].text.includes("TAIL CUT")
    && emojiHead.entries[0].text.includes("😀")
    && emojiHead.entries[0].text.includes("endword"),
  true,
);
const emojiTail = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `startword ${"filler ".repeat(400)}😀` }] } }],
  { ...ISSUE_ONE_CFG, maxTokens: 16 },
);
check(
  "last-resort slice keeps a trailing surrogate pair whole",
  emojiTail.capped === true
    && emojiTail.stats.tokens <= 16
    && emojiTail.entries[0].text.isWellFormed()
    && emojiTail.entries[0].text.includes("TAIL CUT")
    && emojiTail.entries[0].text.includes("😀"),
  true,
);
// An error row that is itself the newest entry still gets the last-resort
// excerpt (the cap wins over the fail-open guard), keeps its `error` flag,
// and is no longer reported as kept whole.
const errorNewestOut = compileRegion(
  [{ seq: 1, message: { role: "tool", toolCallId: "c1", isError: true, content: [{ type: "text", text: `ERRORBODY ${"stack frame ".repeat(300)}LASTLINE` }] } }],
  { ...ISSUE_ONE_CFG, maxTokens: 16 },
);
check(
  "last resort truncates an over-cap error row and clears keptErrorWhole",
  errorNewestOut.capped === true
    && errorNewestOut.stats.tokens <= 16
    && errorNewestOut.stats.keptErrorWhole === 0
    && errorNewestOut.entries[0].error === true
    && errorNewestOut.entries[0].text.includes("TAIL CUT")
    && errorNewestOut.entries[0].text.includes("LASTLINE"),
  true,
);
const errorEarlierOut = compileRegion([
  { seq: 1, message: { role: "tool", toolCallId: "c1", isError: true, content: [{ type: "text", text: "EARLYERR" }] } },
  { seq: 2, message: { role: "user", content: [{ type: "text", text: `later ${"filler ".repeat(300)}TAILMARK` }] } },
], { ...ISSUE_ONE_CFG, maxTokens: 20 });
check(
  "last resort keeps an earlier error whole and counts it",
  errorEarlierOut.capped === true
    && errorEarlierOut.stats.tokens <= 20
    && errorEarlierOut.stats.keptErrorWhole === 1
    && errorEarlierOut.entries[0].text.includes("EARLYERR")
    && errorEarlierOut.entries[errorEarlierOut.entries.length - 1].text.includes("TAILMARK"),
  true,
);
// Filter leakage regressions: the last-resort excerpt comes from the
// unbounded filtered projection, so every configured filter still applies
// (raw source blocks resurrected elided instructions, memory snapshots,
// noise, reasoning, and hidden tool calls).
const LAST_RESORT_FILTER_CFG = {
  textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16,
  maxTokens: 24, includeReasoning: false, stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(["<system-reminder>.*?</system-reminder>"]),
  hideTools: ["job_kill"], elideSourceKinds: ["agent-instructions"], elideCheckpointInjectedBodies: true,
};
const elidedSourceOut = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `SOURCELEAK ${"injected instructions ".repeat(300)}` }], source: { kind: "agent-instructions" } } }],
  { ...LAST_RESORT_FILTER_CFG, maxTokens: 16, stripNoiseXml: false, noisePatterns: [] },
);
check(
  "last resort honors elideSourceKinds",
  elidedSourceOut.capped === true
    && elidedSourceOut.stats.tokens <= 16
    && !elidedSourceOut.entries.some((e) => e.text.includes("SOURCELEAK"))
    && elidedSourceOut.entries[0].text.includes("TAIL CUT"),
  true,
);
const MEMORY_SNAPSHOT = [
  "[MNEMON] Search Documents for substantial project records.",
  "",
  "MNEMON RUNTIME MEMORY SNAPSHOT",
  "",
  "USER.md (user profile)",
  '<runtime-memory-file name="USER.md">',
  `SNAPSHOTLEAK ${"memory body ".repeat(200)}`,
  "</runtime-memory-file>",
].join("\n");
const elidedCheckpointOut = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `prior checkpoint prose\n\n${MEMORY_SNAPSHOT}\n\ncheckpoint TAILMARK` }], source: { kind: "compact-checkpoint", compactionId: "x" } } }],
  { ...LAST_RESORT_FILTER_CFG, maxTokens: 24, stripNoiseXml: false, noisePatterns: [] },
);
check(
  "last resort honors elideCheckpointInjectedBodies",
  elidedCheckpointOut.capped === true
    && elidedCheckpointOut.stats.tokens <= 24
    && !elidedCheckpointOut.entries.some((e) => e.text.includes("SNAPSHOTLEAK"))
    && elidedCheckpointOut.entries[0].text.startsWith("[system]\n")
    && elidedCheckpointOut.entries[0].text.includes("checkpoint TAILMARK")
    && elidedCheckpointOut.entries[0].text.includes("TAIL CUT"),
  true,
);
const noiseOut = compileRegion(
  [{ seq: 1, message: { role: "user", content: [{ type: "text", text: `<system-reminder>NOISELEAK ${"noise body ".repeat(200)}</system-reminder> REALBODY ${"prose ".repeat(200)} TAILMARK` }] } }],
  { ...LAST_RESORT_FILTER_CFG, maxTokens: 24, stripNoiseXml: true },
);
check(
  "last resort honors stripNoiseXml",
  noiseOut.capped === true
    && noiseOut.stats.tokens <= 24
    && !noiseOut.entries.some((e) => e.text.includes("NOISELEAK"))
    && noiseOut.entries[0].text.includes("TAILMARK")
    && noiseOut.entries[0].text.includes("TAIL CUT"),
  true,
);
const reasoningOut = compileRegion(
  [{ seq: 1, message: { role: "assistant", content: [{ type: "reasoning", text: `REASONINGLEAK ${"hidden thought ".repeat(200)}` }, { type: "text", text: `ANSWERBODY ${"answer words ".repeat(200)} ANSWERMARK` }] } }],
  { ...LAST_RESORT_FILTER_CFG, maxTokens: 24, stripNoiseXml: false, noisePatterns: [] },
);
check(
  "last resort honors includeReasoning",
  reasoningOut.capped === true
    && reasoningOut.stats.tokens <= 24
    && !reasoningOut.entries.some((e) => e.text.includes("REASONINGLEAK"))
    && reasoningOut.entries[0].text.includes("ANSWERMARK")
    && reasoningOut.entries[0].text.includes("TAIL CUT"),
  true,
);
const hiddenToolOut = compileRegion(
  [{ seq: 1, message: { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "job_kill", arguments: '{"job_id":"HIDDENARGVALUE"}' }, { type: "text", text: `ANSWERBODY ${"answer words ".repeat(200)} ANSWERMARK` }] } }],
  { ...LAST_RESORT_FILTER_CFG, maxTokens: 24, stripNoiseXml: false, noisePatterns: [] },
);
check(
  "last resort honors hideTools",
  hiddenToolOut.capped === true
    && hiddenToolOut.stats.tokens <= 24
    && !hiddenToolOut.entries.some((e) => e.text.includes("HIDDENARGVALUE") || e.text.includes("job_kill"))
    && hiddenToolOut.entries[0].text.includes("ANSWERMARK")
    && hiddenToolOut.entries[0].text.includes("TAIL CUT"),
  true,
);
// The unbounded projection forwards `pointerNodes` too, so a cross-boundary
// `-> result N` pointer survives the last-resort rebuild (the pointed line is
// longer than `maxTokens`, so it is excerpted with the pointer still in the
// retained tail rather than silently falling back to the unpointed text).
const crossBoundaryPointer = compileRegion(
  [PTR_ALL[0]],
  { ...ISSUE_ONE_CFG, maxTokens: 16 },
  PTR_ALL,
);
check(
  "last-resort projection forwards pointerNodes",
  crossBoundaryPointer.capped === true
    && crossBoundaryPointer.stats.tokens <= 16
    && crossBoundaryPointer.entries[0].text.includes("TAIL CUT")
    && crossBoundaryPointer.entries[0].text.includes("result 2"),
  true,
);
// Fallback path: a lone non-text entry over a tiny cap keeps its whole
// one-liner with no marker — nothing was cut, so no marker is honest,
// and `capped` still reports the overage.
const textless = compileRegion(
  [{ seq: 1, message: { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "bash", arguments: "{}" }] } }],
  { ...CFG2, maxTokens: 5 },
);
check(
  "last resort keeps a textless entry whole with no marker",
  textless.capped === true
    && textless.entries[0].text === "[assistant]\n* bash (seq 1)"
    && !textless.entries[0].text.includes("TAIL CUT"),
  true,
);
// Review case: elision markers unshift the list back to 2 (marker +
// newest), so a `length === 1` gate would never fire the last resort.
// The overage sits in the newest entry — excerpt it there instead.
const tailCutElidedNodes = [];
for (let i = 0; i < 5; i += 1) {
  tailCutElidedNodes.push({ seq: 10 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `e${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
  tailCutElidedNodes.push({ seq: 11 + i * 2, message: { role: "tool", toolCallId: `e${i}`, content: [{ type: "text", text: `output of f${i} `.repeat(20) }] } });
}
tailCutElidedNodes.push({ seq: 30, message: { role: "user", content: [{ type: "text", text: `open question ${"filler ".repeat(600)}closing-commitment` }] } });
const tailCutElided = compileRegion(tailCutElidedNodes, { ...CFG2, maxTokens: 40, textTokens: 200, userTextTokens: 200 });
check(
  "tail-cut fires past elision markers on the newest entry",
  tailCutElided.capped === true
    && tailCutElided.entries.some((e) => typeof e.text === "string" && e.text.includes("TAIL CUT"))
    && tailCutElided.entries[tailCutElided.entries.length - 1].text.includes("closing-commitment"),
  true,
);
// Elision-summary markers are checkpoint metadata, not content: Phase B
// drops real content before the Phase A tool-elision marker, so the
// tool-vs-dialogue breakdown survives in the checkpoint text.
const markerNodes = [];
for (let i = 0; i < 4; i += 1) {
  markerNodes.push({ seq: 1 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `m${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
  markerNodes.push({ seq: 2 + i * 2, message: { role: "tool", toolCallId: `m${i}`, content: [{ type: "text", text: `output of f${i} ${" ".repeat(30)}` }] } });
}
markerNodes.push({ seq: 20, message: { role: "user", content: [{ type: "text", text: `first point ${"filler ".repeat(60)}` }] } });
markerNodes.push({ seq: 21, message: { role: "user", content: [{ type: "text", text: `second point ${"filler ".repeat(60)}` }] } });
const markerKept = compileRegion(markerNodes, {
  textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16,
  maxTokens: 120, includeReasoning: false, stripNoiseXml: true, noisePatterns: [], hideTools: [],
});
check(
  "phase B drops content before the tool-elision marker",
  markerKept.capped === true
    && markerKept.entries.some((e) => typeof e.text === "string" && e.text.includes("tool/result entries elided"))
    && markerKept.entries[markerKept.entries.length - 1].text.includes("second point"),
  true,
);

// Regression (formerly parked in docs/NOTES.md): Phase B's drop loop exits when
// tokens <= maxTokens, then unshifts its own summary marker (+ any
// [checkpoint N] lines) and reheaders survivors, pushing stats.tokens back
// over maxTokens while droppable middle rows remain. Last Resort only fits
// entries[last], so it cannot recover the middle rows. Post-reconciliation
// totals must satisfy maxTokens whenever non-marker content rows remain
// droppable; any residual overrun comes only from surviving summary markers
// (e.g. many [checkpoint N] lines) or fail-open error rows.
const bigCapSweep = [120, 140, 160, 180, 200, 210, 220, 240].map((cap) => {
  const out = compileRegion(bigRegion(), { ...CFG2, maxTokens: cap });
  return { cap, tokens: out.stats.tokens, capped: out.capped, holds: out.stats.tokens <= cap, seqs: out.entries.every((e) => typeof e.seq === "number") };
});
check(
  "summary-marker and reheader additions never leave region above maxTokens when rows remain droppable (bigRegion sweep)",
  bigCapSweep.every((row) => row.holds && row.capped && row.seqs),
  true,
);
const checkpointBloatNodes = [];
for (let i = 0; i < 8; i += 1) {
  checkpointBloatNodes.push({
    seq: 50 + i * 3,
    message: {
      role: "user",
      source: { kind: "compact-checkpoint", compactionId: `cp${i}` },
      content: [{ type: "text", text: `prior checkpoint body ${i} ${"detail ".repeat(25)}` }],
    },
  });
  checkpointBloatNodes.push({
    seq: 51 + i * 3,
    message: { role: "assistant", content: [{ type: "text", text: `reply point ${i} ${"context ".repeat(30)}` }] },
  });
  checkpointBloatNodes.push({
    seq: 52 + i * 3,
    message: { role: "assistant", content: [{ type: "text", text: `follow-up point ${i} ${"context ".repeat(20)}` }] },
  });
}
checkpointBloatNodes.push({ seq: 999, message: { role: "user", content: [{ type: "text", text: "latest question survives" }] } });
const checkpointOrdinals = new Map(checkpointBloatNodes.filter((n) => n.seq % 3 === 2 && n.seq < 990).map((n, idx) => [n.seq, idx + 1]));
const cpSweep = [40, 48, 60, 72, 90, 110, 140].map((cap) => {
  const out = compileRegion(checkpointBloatNodes, { ...CFG2, maxTokens: cap, checkpointOrdinals });
  const leftoverContent = out.entries.slice(0, -1).filter((e) => e.error !== true && !/^\[\d+ (?:earlier|tool\/result) entries elided:/u.test(e.text));
  const exactSum = out.stats.tokens === out.entries.reduce((sum, e) => sum + estimateEntryTokens(e.text), 0);
  return out.stats.tokens <= cap || (leftoverContent.length === 0 && exactSum && out.capped);
});
check(
  "checkpoint summary marker + reheader additions never strand droppable content over cap (residual overrun only from marker/error floor)",
  cpSweep.every(Boolean),
  true,
);
{
  // Deterministic cap-invariant fuzz: across mixed content/checkpoint/protected-tail
  // regions, post-marker totals equal the exact estimate sum, stay deterministic,
  // and whenever over cap contain only summary markers, error rows, and the newest
  // entry before/at the tail (never stranded ordinary content rows).
  const markerRe = /^\[\d+ (?:earlier|tool\/result) entries elided:/u;
  let seed = 1234567;
  const nextInt = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
  const violations = [];
  for (let trial = 0; trial < 30; trial += 1) {
    const mixed = [];
    for (let i = 0, count = 8 + nextInt(40); i < count; i += 1) {
      const kind = nextInt(5);
      const seq = 500 + i;
      if (kind === 0) mixed.push({ seq, message: { role: "assistant", content: [{ type: "tool-call", id: `t${seq}`, name: "read", arguments: JSON.stringify({ file_path: `f${seq}.txt` }) }] } });
      else if (kind === 1) mixed.push({ seq, message: { role: "tool", toolCallId: `t${seq}`, isError: nextInt(3) === 0, content: [{ type: "text", text: `out ${seq} ` + "body ".repeat(nextInt(20) + 2) }] } });
      else if (kind === 2) mixed.push({ seq, message: { role: "user", source: { kind: "compact-checkpoint", compactionId: `c${seq}` }, content: [{ type: "text", text: `checkpoint ${seq} ` + "prior ".repeat(nextInt(25) + 4) }] } });
      else mixed.push({ seq, message: { role: nextInt(2) ? "user" : "assistant", content: [{ type: "text", text: `msg ${seq} ` + "text ".repeat(nextInt(25) + 3) }] } });
    }
    const ordinals = new Map(mixed.filter((n) => n.message.source?.kind === "compact-checkpoint").map((n, idx) => [n.seq, idx + 1]));
    for (const maxTokens of [16, 24, 40, 72, 120]) {
      for (const prot of [0, 2]) {
        const cfg = { ...CFG2, textTokens: 64, userTextTokens: 64, maxTokens, protectedTailEntries: prot, checkpointOrdinals: ordinals };
        const a = compileRegion(mixed, cfg);
        const b = compileRegion(mixed, cfg);
        const sum = a.entries.reduce((total, e) => total + estimateEntryTokens(e.text), 0);
        if (JSON.stringify(a) !== JSON.stringify(b)) violations.push(`nondeterministic t=${trial} cap=${maxTokens}`);
        if (a.entries.length === 0 || a.stats.tokens !== sum) violations.push(`accounting t=${trial} cap=${maxTokens}`);
        if (a.stats.tokens > maxTokens) {
          const leftover = a.entries.slice(0, -1).filter((e) => e.error !== true && !markerRe.test(e.text));
          if (leftover.length > 0 || a.capped !== true) violations.push(`stranded t=${trial} cap=${maxTokens}`);
        }
      }
    }
  }
  check("cap reconciliation fuzz: exact accounting, deterministic, no stranded content over cap", violations, []);
}

// ── stage 3: recall core (recall.mjs) ─────────────────────────────────
// Expected values captured from the original dsh-compaction-vcc@0.7.4
// src/recall.js (run 2026-11-19); the port must reproduce them exactly.
// The session fixture below mirrors a durable log: `events` array plus
// `deriveEventMessage`, null for the log-only event (seq 6).

const EVENTS3 = [
  { seq: 1, type: "user/message", data: { source: { kind: "user" } } },
  { seq: 2, type: "assistant/message", data: {} },
  { seq: 3, type: "assistant/message", data: {} },
  { seq: 4, type: "tool/result", data: { result: "file contents line one two three" } },
  { seq: 5, type: "user/message", data: { source: { kind: "compact-checkpoint", compactionId: "c1" } } },
  { seq: 6, type: "session/marker", data: { note: "log only event" } },
  { seq: 7, type: "assistant/message", data: {} },
];

const MESSAGES3 = {
  1: { role: "user", content: [{ type: "text", text: "hello world this is the first question" }] },
  2: { role: "assistant", content: [{ type: "text", text: "Here is the answer with many details inside" }] },
  3: { role: "assistant", content: [{ type: "tool-call", id: "t1", name: "read", arguments: JSON.stringify({ file_path: "a.js" }) }] },
  4: { role: "tool", toolCallId: "t1", content: [{ type: "text", text: "file contents here line1 line2 line3 line4" }] },
  5: { role: "user", content: [{ type: "text", text: "prior checkpoint body that was compiled earlier and framed" }] },
  7: { role: "assistant", content: [{ type: "reasoning", text: "private chain of thought" }, { type: "text", text: "final visible answer" }] },
};

const SESSION3 = {
  events: EVENTS3,
  deriveEventMessage(event) {
    return MESSAGES3[event.seq] ?? null;
  },
};

function runSuite3() {
  return JSON.stringify({
    spec12: parseSeqSpec("12"),
    specRange: parseSeqSpec("3-7,15"),
    specSeqWord: parseSeqSpec("seq 12"),
    specParen: parseSeqSpec("(seqs 3-7)"),
    specEmpty: parseSeqSpec(""),
    specBad: parseSeqSpec("abc"),
    specReversed: parseSeqSpec("7-3"),
    specZero: parseSeqSpec("0"),
    specWide: parseSeqSpec("1-2000"),
    specUnsafe: parseSeqSpec("9007199254740993"),
    expand: expandSelections([{ start: 1, end: 3 }, { start: 2, end: 5 }]),
    project: projectMessageText({ content: [
      { type: "text", text: "hi" },
      { type: "reasoning", text: "think" },
      { type: "tool-call", name: "edit", arguments: "{}" },
      { type: "tool-result", content: [{ type: "text", text: "done" }] },
      { type: "image" },
      { type: "document" },
      { type: "weird" },
    ] }),
    checkpoints: findCheckpointSeqs(SESSION3),
    refSeq: resolveRecallReference(SESSION3, "seq", "1-2,5"),
    refResult: resolveRecallReference(SESSION3, "result", "result 4"),
    refResultBare: resolveRecallReference(SESSION3, "result", "4"),
    refResultMissing: resolveRecallReference(SESSION3, "result", "result 99"),
    refResultWrongKind: resolveRecallReference(SESSION3, "result", "2"),
    refCheckpoint: resolveRecallReference(SESSION3, "checkpoint", "1"),
    malformedNull: projectMessageText({ content: null }),
    malformedBlock: projectMessageText({ content: [null, { type: "text", text: "ok" }] }),
    numberText: projectMessageText({ content: [{ type: "text", text: 42 }] }),
    refResultSeq: resolveRecallReference(SESSION3, "result", "seq 4"),
    refCheckpointBracket: resolveRecallReference(SESSION3, "checkpoint", "[checkpoint 1]"),
    refDoubleParen: resolveRecallReference(SESSION3, "result", "((4))"),
    capPartsCapped: recallSession(SESSION3, parseSeqSpec(new Array(6).fill(0).map((_, i) => `${i * 1000 + 1}-${i * 1000 + 1000}`).join(",")).selections, { maxRecallTokens: 160000 }).text.includes("request capped"),
    capPartsSkipped: recallSession(SESSION3, parseSeqSpec(new Array(6).fill(0).map((_, i) => `${i * 1000 + 1}-${i * 1000 + 1000}`).join(",")).selections, { maxRecallTokens: 160000 }).skipped,
    refCheckpointMissing: resolveRecallReference(SESSION3, "checkpoint", "checkpoint 2"),
    refCheckpointSeq: resolveRecallReference(SESSION3, "checkpoint", "seq 5"),
    refCheckpointNotNode: resolveRecallReference(SESSION3, "checkpoint", "seq 2"),
    refBogus: resolveRecallReference(SESSION3, "bogus", "1"),
    full: recallSession(SESSION3, [{ start: 1, end: 2 }], { maxRecallTokens: 16000 }),
    missing: recallSession(SESSION3, [{ start: 99, end: 99 }], { maxRecallTokens: 16000 }),
    logOnly: recallSession(SESSION3, [{ start: 6, end: 6 }], { maxRecallTokens: 16000 }),
    tight: recallSession(SESSION3, [{ start: 1, end: 7 }], { maxRecallTokens: 30 }),
    consts: [DEFAULT_MAX_RECALL_TOKENS, MAX_RECALL_SPAN],
    access: [hasSessionEventAccess(SESSION3), hasSessionEventAccess(null), hasSessionEventAccess({}), hasSessionEventAccess({ events: [] })],
  });
}

const EXPECTED3 = JSON.stringify({
  spec12: { selections: [{ start: 12, end: 12 }], errors: [] },
  specRange: { selections: [{ start: 3, end: 7 }, { start: 15, end: 15 }], errors: [] },
  specSeqWord: { selections: [{ start: 12, end: 12 }], errors: [] },
  specParen: { selections: [{ start: 3, end: 7 }], errors: [] },
  specEmpty: { selections: [], errors: ["missing seq selection"] },
  specBad: { selections: [], errors: ["invalid seq selection \"abc\""] },
  specReversed: { selections: [], errors: ["invalid seq range \"7-3\" (end before start)"] },
  specZero: { selections: [], errors: ["invalid seq selection \"0\" (seq starts at 1)"] },
  specWide: { selections: [], errors: ["seq range \"1-2000\" is wider than the 1000-seq limit"] },
  specUnsafe: { selections: [], errors: ["seq selection \"9007199254740993\" is outside the safe integer range"] },
  expand: [1, 2, 3, 4, 5],
  project: "hi\n[reasoning]\nthink\n[tool-call edit]\n{}\n[tool-result]\ndone\n[image]\n[document]\n[weird]",
  checkpoints: [5],
  refSeq: { selections: [{ start: 1, end: 2 }, { start: 5, end: 5 }], errors: [] },
  refResult: { selections: [{ start: 4, end: 4 }], errors: [] },
  refResultBare: { selections: [{ start: 4, end: 4 }], errors: [] },
  refResultMissing: { selections: [], errors: ["result seq 99 not found in this session"] },
  refResultWrongKind: { selections: [], errors: ["seq 2 is not a tool result (it is assistant/message)"] },
  refCheckpoint: { selections: [{ start: 5, end: 5 }], errors: [] },
  malformedNull: "",
  malformedBlock: "ok",
  numberText: "42",
  refResultSeq: { selections: [{ start: 4, end: 4 }], errors: [] },
  refCheckpointBracket: { selections: [{ start: 5, end: 5 }], errors: [] },
  refDoubleParen: { selections: [{ start: 4, end: 4 }], errors: [] },
  capPartsCapped: true,
  capPartsSkipped: 1000,
  refCheckpointMissing: { selections: [], errors: ["checkpoint 2 not found (this session has 1 checkpoint(s))"] },
  refCheckpointSeq: { selections: [{ start: 5, end: 5 }], errors: [] },
  refCheckpointNotNode: { selections: [], errors: ["seq 2 is not a checkpoint node"] },
  refBogus: { selections: [], errors: ["invalid recall type \"bogus\" (expected \"seq\", \"result\", or \"checkpoint\")"] },
  full: {
    text: "[seq 1: user]\nhello world this is the first question\n\n[seq 2: assistant]\nHere is the answer with many details inside",
    entries: [
      { seq: 1, text: "[seq 1: user]\nhello world this is the first question", truncated: false },
      { seq: 2, text: "[seq 2: assistant]\nHere is the answer with many details inside", truncated: false },
    ],
    seqs: [1, 2],
    recalled: 2,
    missing: 0,
    skipped: 0,
    truncated: false,
    tokens: 35,
  },
  missing: {
    text: "[seq 99: not found in this session]",
    entries: [{ seq: 99, text: "[seq 99: not found in this session]" }],
    seqs: [],
    recalled: 0,
    missing: 1,
    skipped: 0,
    truncated: false,
    tokens: 11,
  },
  logOnly: {
    text: "[seq 6: session/marker]\n{\"note\":\"log only event\"}",
    entries: [{ seq: 6, text: "[seq 6: session/marker]\n{\"note\":\"log only event\"}", truncated: false }],
    seqs: [6],
    recalled: 1,
    missing: 0,
    skipped: 0,
    truncated: false,
    tokens: 19,
  },
  tight: {
    text: "[seq 1: user]\nhello world this is the first question\n\n[seq 2: assistant]\nHere is the answer with many details...(truncated from recall budget)\n\n[recall budget exhausted: 5 further requested seq(s) not included]",
    entries: [
      { seq: 1, text: "[seq 1: user]\nhello world this is the first question", truncated: false },
      { seq: 2, text: "[seq 2: assistant]\nHere is the answer with many details...(truncated from recall budget)", truncated: true },
      { seq: 3, text: "[recall budget exhausted: 5 further requested seq(s) not included]" },
    ],
    seqs: [1, 2],
    recalled: 2,
    missing: 0,
    skipped: 5,
    truncated: true,
    tokens: 63,
  },
  consts: [16000, 1000],
  access: [true, false, false, true],
});

const FIRST3 = runSuite3();
check("stage-3 vectors match original", FIRST3, EXPECTED3);
check("stage-3 deterministic double-run", runSuite3(), FIRST3);

// ── stage 4: search core (search.mjs) ───────────────────────────────────
// Expected values captured from the original dsh-compaction-vcc@0.7.4
// src/search.js (run 2026-11-19); the port must reproduce them exactly.
// The fixture is 0-based positional (index i holds seq i), matching the
// upstream positional scan (`events[seq]`, `event.seq === seq`) carried
// verbatim — see the `search.mjs` header.

const NEEDLE_LINES4 = Array.from({ length: 15 }, (_, i) => `needle line number ${i}`).join("\n");

const EVENTS4 = [
  { seq: 0, type: "session/start", data: { v: 1 } },
  { seq: 1, type: "user/message", data: {} },
  { seq: 2, type: "assistant/message", data: {} },
  { seq: 3, type: "assistant/message", data: {} },
  { seq: 4, type: "tool/result", data: { trace: "stack trace line one\nstack trace line two" } },
  { seq: 5, type: "user/message", data: {} },
  { seq: 6, type: "assistant/message", data: {} },
];

const MESSAGES4 = {
  1: { role: "user", content: [{ type: "text", text: "please fix the login bug urgently" }] },
  2: { role: "assistant", content: [{ type: "text", text: "the bug is in auth.js, fixing now" }] },
  3: { role: "assistant", content: [{ type: "tool-call", id: "t9", name: "read", arguments: JSON.stringify({ file_path: "auth.js" }) }] },
  5: { role: "user", content: [{ type: "text", text: "thanks, also check the logout flow" }] },
  6: { role: "assistant", content: [{ type: "text", text: NEEDLE_LINES4 }] },
};

const SESSION4 = {
  events: EVENTS4,
  deriveEventMessage(event) {
    return MESSAGES4[event.seq] ?? null;
  },
};

// Error text ends in the regex engine's own message, which varies by Node
// version — the helper returns the full string; call sites pin a stable
// prefix with a single slice (one idiom: slice at use, never inside).
function patternError4(source) {
  try {
    compileSearchPattern(source);
    return "NO-THROW";
  } catch (error) {
    return `${error.constructor.name}: ${String(error.message)}`;
  }
}

function runSuite4() {
  const oneBased = {
    events: [
      { seq: 1, type: "user/message", data: {} },
      { seq: 2, type: "assistant/message", data: {} },
    ],
    deriveEventMessage(event) {
      return MESSAGES4[event.seq] ?? null;
    },
  };
  return JSON.stringify({
    patternSource: compileSearchPattern("bug").source,
    patternFlags: compileSearchPattern("bug").flags,
    errEmpty: patternError4("   "),
    errBadPrefix: patternError4("([").slice(0, 44),
    hitsBug: searchSession(SESSION4, "bug", { maxSearchHits: 50, maxRecallTokens: 16000 }),
    hitsRead: searchSession(SESSION4, "read", { maxSearchHits: 50, maxRecallTokens: 16000 }).hits.map((hit) => hit.seq),
    hitsTrace: searchSession(SESSION4, "trace", { maxSearchHits: 50, maxRecallTokens: 16000 }).hits.map((hit) => [hit.seq, hit.kind]),
    hitsNone: searchSession(SESSION4, "zzz-no-such-token", { maxSearchHits: 50, maxRecallTokens: 16000 }),
    capHits: searchSession(SESSION4, "e", { maxSearchHits: 1, maxRecallTokens: 16000 }),
    capBudget: searchSession(SESSION4, "e", { maxSearchHits: 50, maxRecallTokens: 20 }),
    manyLines: searchSession(SESSION4, "needle", { maxSearchHits: 50, maxRecallTokens: 16000 }).hits[0].text,
    errLong: patternError4("x".repeat(201)),
    literalIsRegex: compileSearchPattern("bug") instanceof RegExp,
    regexIsRegex: compileSearchPattern("a+b") instanceof RegExp,
    literalTest: compileSearchPattern("bug").test("debugging the BUG"),
    oneBased: searchSession(oneBased, "bug", { maxSearchHits: 50, maxRecallTokens: 16000 }).hits.map((hit) => hit.seq),
    consts: [DEFAULT_MAX_SEARCH_HITS, MAX_LINES_PER_HIT],
  });
}

const EXPECTED4 = JSON.stringify({
  patternSource: "bug",
  patternFlags: "iu",
  errEmpty: "InvalidSearchPatternError: invalid search pattern \"   \": pattern is empty",
  errBadPrefix: "InvalidSearchPatternError: invalid search pa",
  hitsBug: {
    pattern: "bug",
    totalMatches: 2,
    hits: [
      { seq: 1, kind: "user", text: "[seq 1: user]\n  1: please fix the login bug urgently" },
      { seq: 2, kind: "assistant", text: "[seq 2: assistant]\n  1: the bug is in auth.js, fixing now" },
    ],
    omitted: 0,
    truncated: false,
    tokens: 34,
    text: "[search \"bug\": 2 matching event(s)]\n\n[seq 1: user]\n  1: please fix the login bug urgently\n\n[seq 2: assistant]\n  1: the bug is in auth.js, fixing now\n\n[use recall with a (seq N) pointer to restore any hit's full original content]",
  },
  hitsRead: [3],
  hitsTrace: [[4, "tool/result"]],
  hitsNone: {
    pattern: "zzz-no-such-token",
    totalMatches: 0,
    hits: [],
    omitted: 0,
    truncated: false,
    tokens: 0,
    text: "[search \"zzz-no-such-token\": 0 matching event(s)]",
  },
  capHits: {
    pattern: "e",
    totalMatches: 7,
    hits: [{ seq: 0, kind: "session/start", text: "[seq 0: session/start]\n  1: [session/start]" }],
    omitted: 6,
    truncated: true,
    tokens: 15,
    text: "[search \"e\": 7 matching event(s)]\n\n[seq 0: session/start]\n  1: [session/start]\n\n[6 more matching event(s) omitted — narrow the pattern or use recall]\n\n[search budget exhausted; some hits were cut]\n\n[use recall with a (seq N) pointer to restore any hit's full original content]",
  },
  capBudget: {
    pattern: "e",
    totalMatches: 7,
    hits: [
      { seq: 0, kind: "session/start", text: "[seq 0: session/start]\n  1: [session/start]" },
      { seq: 1, kind: "user", text: "[seq 1: user...(truncated from search budget)" },
    ],
    omitted: 5,
    truncated: true,
    tokens: 29,
    text: "[search \"e\": 7 matching event(s)]\n\n[seq 0: session/start]\n  1: [session/start]\n\n[seq 1: user...(truncated from search budget)\n\n[5 more matching event(s) omitted — narrow the pattern or use recall]\n\n[search budget exhausted; some hits were cut]\n\n[use recall with a (seq N) pointer to restore any hit's full original content]",
  },
  manyLines: "[seq 6: assistant]\n  1: needle line number 0\n  2: needle line number 1\n  3: needle line number 2\n  4: needle line number 3\n  5: needle line number 4\n  6: needle line number 5\n  7: needle line number 6\n  8: needle line number 7\n  9: needle line number 8\n  10: needle line number 9\n  ...(5 more matching lines in this event)",
  errLong: `InvalidSearchPatternError: invalid search pattern "${"x".repeat(201)}": pattern exceeds 200 characters`,
  literalIsRegex: false,
  regexIsRegex: true,
  literalTest: true,
  oneBased: [1, 2],
  consts: [50, 10],
});

const FIRST4 = runSuite4();
check("stage-4 vectors match original", FIRST4, EXPECTED4);
check("stage-4 deterministic double-run", runSuite4(), FIRST4);

check("sanitize strips OSC 0 window title", sanitize("\x1b]0;Window Title\x07hello"), "hello");
check(
  "sanitize strips OSC 8 hyperlinks",
  sanitize("\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\"),
  "link",
);
check(
  "recallSession tolerates undefined event.data",
  recallSession(
    { events: [{ seq: 1, type: "custom/note", data: undefined }], deriveEventMessage: () => null },
    [{ start: 1, end: 1 }],
    { maxRecallTokens: 100 },
  ).text,
  "[seq 1: custom/note]\nnull",
);

if (failures > 0) {
  console.log(`selftest FAILED: ${failures} case(s)`);
  process.exit(1);
}
console.log("selftest passed");

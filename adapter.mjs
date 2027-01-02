/**
 * Hook adapter: OpenCode `Message` values → VCC `CompileNode` values.
 *
 * Pure offline mapping plus compile (no Effect import or npm dependencies;
 * Node's built-in crypto plus `./engine/*`, so it unit-tests with plain node). The thin
 * Effect wiring lives in `index.ts`; everything decidable lives here.
 *
 * Vocabulary notes (verified against the v2.3.2 checkout):
 * - `ToolCallPart.input` is already parsed (unknown) upstream, while the
 *   compiler wants a raw JSON string (`parseToolArguments`) — stringify
 *   here, unparseable input falls back to name-only one-liners there.
 * - `ToolResultPart.result` is `{ type, value }`, not blocks — project to
 *   one text block per part (`projectResultValue`). The compiler's
 *   result-pointer pre-pass reads `message.toolCallId` (DSH shape), so the
 *   adapter copies the first non-empty tool-result part id onto the node
 *   message; OpenCode parts link by plain `id`. Multi-result messages expose
 *   every non-empty id via `toolCallIds` when multiple are present, all
 *   pointing to the same whole-message result seq.
 * - `CompactionPart` (a prior summary) becomes a synthesized user node
 *   with `source: { kind: "compact-checkpoint" }` — the shape the
 *   compiler's checkpoint branch matches. Transient effort may accompany it.
 *   Mixed text/tool/media and opaque/encrypted compactions abstain in the
 *   compiled prefix; raw-tail shapes stay exact. Effort parts and system-role
 *   messages are skipped (transient; documented).
 * - Message `metadata` is NOT projected (read-only stored metadata, never
 *   DSH `source` shapes).
 * - seqs are durable session-wide numbers supplied by the caller (snapshot
 *   `vccSeq`; gaps from drops/eviction are normal). Without them the compile
 *   falls back to 1-based positional ordinals over the adapted nodes
 *   (contiguous: skipped messages consume no seq) for legacy/test paths.
 *   The summary's `(seq N)` pointers name durable seqs; OpenCode-native
 *   recall (message / part IDs) is follow-up work, not this adapter.
 * - `keepID` must be a message id present in the request (the host splits
 *   history at `message.id === keepID`). The checkpoint compiles only the
 *   prefix older than the keep tail. The emitted native replacement window
 *   appends that exact request tail itself: native replay returns before the
 *   host reads keepID-derived recent text, so relying on metadata would drop
 *   the tail. The cut also moves backward to keep every retained tool result
 *   paired with its structured assistant call. When no id exists at/after the
 *   cut, or no provider-replayable tool-pair boundary exists,
 *   `compileCompaction` returns undefined and the hook abstains — the host
 *   falls back to model compaction. Never a broken summary.
 * - The emitted `summary` is a one-line label (the TUI renders only the
 *   summary, so the row collapses to one line instead of a multi-KB wall).
 *   The full checkpoint plus exact keep tail travels in `native.messages`
 *   and replays instead of the summary. `wrapCheckpointSummary` /
 *   `unwrapCheckpointSummary` remain
 *   for checkpoints persisted by older versions — `toNode` strips one
 *   wrapper layer on re-entry and reattaches the checkpoint source to a
 *   replayed native window (plain user message carrying the compiler's own
 *   `<compacted-checkpoint>` tags), so repeated compactions carry the prior
 *   checkpoint verbatim by default (or a compact `checkpoint N` recall
 *   pointer when `elidePriorCheckpoints: true`) instead of re-summarizing
 *   it — and a shape mismatch keeps the text verbatim (fail-safe, never a
 *   dropped checkpoint).
 */
import { createHash } from "node:crypto";
import {
  CHECKPOINT_CLOSE_TAG,
  CHECKPOINT_OPEN_TAG,
  CHECKPOINT_PREAMBLE,
  COMPILER_REV,
  RECALL_GUIDE,
  compileNoisePatterns,
  compileRegion,
  frameCheckpoint,
  isCheckpointSource,
} from "./engine/compile.mjs";
import { estimateEntryTokens } from "./engine/tokenize.mjs";

/** Upstream engine budgets plus plugin policy defaults (`keepTokens`, `maxTokensRatio`). */
export const DEFAULT_PLUGIN_CONFIG = Object.freeze({
  maxTokens: 8192,
  // Window-scaled checkpoint cap (default off): optional fraction in [0, 1)
  // of the active model's limit.context, resolved by index.ts via
  // resolveMaxTokens and floor-guarded so opt-in scaling never shrinks below
  // static maxTokens. Default 0 keeps static maxTokens (8192) and skips model
  // lookups; opt-in raises the cap on large windows.
  maxTokensRatio: 0,
  textTokens: 8192,
  userTextTokens: 16384,
  toolCallTokens: 128,
  toolResultExcerptTokens: 256,
  // Asymmetric cut (docs/research/asymmetric-cut-design.md): failures keep
  // a larger excerpt budget than successes (successes are one recall away,
  // failures are not). Default equals the success budget, so stock behavior
  // is byte-identical until the owner tunes it.
  toolErrorExcerptTokens: 256,
  // Pointer-only threshold for huge SUCCESS results (token count above
  // which the entry collapses to a recall pointer). Off by default
  // (Infinity) so stock behavior is byte-identical. Errors are never
  // pointer-collapsed — see the fail-open rule in the design doc.
  toolResultPointerTokens: Infinity,
  includeReasoning: false,
  hideTools: [],
  noisePatterns: [],
  // 4.1 (2026-12-03): engine knobs previously unreachable — buildConfig
  // never set them, so elision stayed off and tool vocabulary stayed
  // default. All optional opencode.jsonc options, guarded below (foreign
  // shapes fall back to these defaults, same as hideTools/noisePatterns).
  // Empty elideSourceKinds matches nothing (engine default); empty
  // toolArgTools falls back to the engine default tool list; {}
  // toolKeyFields keeps engine defaults. elideSourceKinds applies to nodes
  // carrying source.kind — latent until a producer sets one.
  elideSourceKinds: [],
  toolKeyFields: {},
  toolArgTools: [],
  // Defaults on (2026-12-03): re-injected spans collapse to recall
  // pointers (the harness re-injects them anyway). Explicit false opts
  // out; non-boolean garbage resolves to false — a mistyped opt-out
  // (e.g. the string "false") must never silently enable collapsing.
  elideCheckpointInjectedBodies: true,
  // Reference carry-over (opt-in): when true, prior checkpoint bodies in the
  // compiled prefix become one recall pointer line to durable checkpoint N
  // instead of verbatim carry-forward. Default false preserves verbatim
  // byte-identical carry-over. Recovery relies on snapshot checkpoint
  // retention (pinned newest PINNED_CHECKPOINTS_MAX rows + horizon limits).
  elidePriorCheckpoints: false,
  stripNoiseXml: true,
  keepMessages: 6,
  // Token-budgeted keep tail (keepID cut): positive integer token budget for
  // the newest request messages (estimated via estimateEntryTokens on
  // projected text). Default 2500; explicit 0 opts out to positional
  // keepMessages. buildConfig also disables the default when the user
  // explicitly sets a valid keepMessages without setting keepTokens.
  keepTokens: 2500,
  // Tail-coherence width (newest text entries shielded from cap downscaling and
  // elided last; also bounds the turn-aware keep-cut snap). 0 restores
  // legacy behavior (positional cut, uniform rescaling). Docs:
  // docs/research/compaction-tail-fidelity-incident.md.
  protectedTailEntries: 2,
  // Storage-write bounds (NOT compile knobs): how much history the
  // snapshot store retains across compactions. Distinct from
  // keepMessages (compile tail per summary). Tunable via options;
  // the module constants in snapshot.mjs mirror these defaults.
  snapshotMaxMessages: 500,
  snapshotFullPayloadMessages: 60,
  // Sessions kept in the hot snapshot cache (`seen` in index.ts); older
  // sessions re-read from storage on next access. Default 20: 10 months
  // of single-user history peaks at 19 distinct sessions/hour in 99.6%
  // of hours, and the over-cap hours are fire-and-forget subagent
  // bursts that are never revisited (eviction is free for exactly the
  // sessions that exceed it). Memory bound: default * ~450KB worst case.
  snapshotMaxSessions: 20,
});

/**
 * Project one OpenCode tool-result value to plain text for a text block.
 * @param result - `{ type, value }` tool-result value (may be absent).
 * @returns projected text (possibly empty).
 */
export function projectResultValue(result) {
  if (result === null || result === undefined) return "";
  if (typeof result !== "object") return String(result);
  const value = result.value;
  switch (result.type) {
    case "text":
      return typeof value === "string" ? value : String(value);
    case "error": {
      if (value === null || typeof value !== "object") return `[error] ${String(value)}`;
      // Host error results carry `{ error: { message, type } | string, content: [...] }`;
      // `String(value)` on that object yields "[object Object]".
      const err = value.error;
      const message =
        typeof err === "string"
          ? err
          : typeof err?.message === "string"
            ? err.message
            : typeof value.message === "string"
              ? value.message
              : "";
      const contentTexts = Array.isArray(value.content)
        ? value.content
            .map((block) =>
              block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string"
                ? block.text
                : "",
            )
            .filter((text) => text !== "")
        : [];
      const pieces = [];
      if (message !== "" && !contentTexts.some((text) => text.includes(message))) pieces.push(message);
      for (const text of contentTexts) {
        if (!pieces.some((piece) => piece.includes(text))) pieces.push(text);
      }
      if (pieces.length > 0) return `[error] ${pieces.join("\n")}`;
      try {
        return `[error] ${JSON.stringify(value)}`;
      } catch {
        return "[error] (unserializable error value)";
      }
    }
    case "content": {
      if (!Array.isArray(value)) return String(value);
      return value
        .map((block) => {
          if (block === null || block === undefined) return "";
          if (block.type === "text") return block.text ?? "";
          if (block.type === "file") return `[file ${block.name ?? block.uri ?? "attachment"}]`;
          return `[${String(block.type)}]`;
        })
        .filter((text) => text.length > 0)
        .join("\n");
    }
    default:
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
  }
}

/**
 * Stringify a tool-call input the same way everywhere (adapter + snapshot).
 * Absent input yields "" (never the literal "null").
 * @param input - raw tool-call input (string, JSON value, or absent).
 * @returns stringified arguments.
 */
export function stringifyToolInput(input) {
  if (input === undefined || input === null) return "";
  try {
    return typeof input === "string" ? input : JSON.stringify(input) ?? "";
  } catch {
    return "";
  }
}

/**
 * Classify a media part as image/document label (bytes never stored).
 * Accepts OpenCode parts (`part.media.*`) and cleaned snapshot parts
 * (`part.mediaType`).
 * @param part - media-ish part.
 * @returns "image" or "document".
 */
export function mediaLabel(part) {
  const mime = part?.media?.mediaType ?? part?.media?.mime ?? part?.mediaType ?? "";
  return typeof mime === "string" && mime.startsWith("image/") ? "image" : "document";
}

/**
 * Map one content part to a compiler block, or null to drop it.
 * @param part - OpenCode content part.
 * @returns compiler block or null.
 */
function toBlock(part) {
  if (part === null || part === undefined) return null;
  if (typeof part.type !== "string") return null;
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text ?? "" };
    case "reasoning":
      return { type: "reasoning", text: part.text ?? "" };
    case "tool-call": {
      return { type: "tool-call", id: part.id ?? "", name: part.name ?? "unknown", arguments: stringifyToolInput(part.input) };
    }
    case "tool-result":
      return { type: "text", text: projectResultValue(part.result) };
    case "media": {
      return { type: mediaLabel(part) };
    }
    case "compaction":
    case "effort":
      return null;
    default:
      // Deny-list, not allow-list, by deliberate choice (assessed
      // 2026-11-26 against dsh-live-compact's stale host-snapshot
      // lesson): unknown future part types flow into the checkpoint as
      // content instead of being silently dropped. Revisit only if
      // OpenCode adds a reprojected-context part type whose text must
      // not be snapshotted — an unknown part in a checkpoint is
      // visible and debuggable, a dropped one is not.
      return { type: String(part.type) };
  }
}

/**
 * Wrap one compiled checkpoint in a single HTML `<details>` layer (legacy
 * shape, kept for checkpoints persisted by older versions — see
 * `unwrapCheckpointSummary`). New outcomes emit the one-line label as the
 * summary and the bare checkpoint in `native.messages` instead.
 * @param body - framed checkpoint text.
 * @param label - single-line summary label (must be non-empty: the
 *   unwrapper rejects empty/multiline labels, so the round-trip is exact
 *   only for labels that satisfy this).
 * @returns wrapped text (inverse of `unwrapCheckpointSummary` for valid labels).
 */
export function wrapCheckpointSummary(body, label) {
  return `<details>\n<summary>${label}</summary>\n\n${body}\n\n</details>`;
}

/**
 * Strip one wrapper layer from a prior checkpoint on re-entry.
 * Accepts only our exact shape with a single-line label; anything else
 * (plain text, host-edited, mangled) passes through verbatim so a
 * checkpoint is never dropped or rewritten by a guess.
 * @param text - prior checkpoint body (possibly wrapped).
 * @returns inner body, or the input unchanged.
 */
export function unwrapCheckpointSummary(text) {
  if (typeof text !== "string") return text;
  const open = "<details>\n<summary>";
  const mid = "</summary>\n\n";
  const close = "\n\n</details>";
  if (!text.startsWith(open)) return text;
  const labelEnd = text.indexOf(mid, open.length);
  if (labelEnd === -1) return text;
  const label = text.slice(open.length, labelEnd);
  if (label.length === 0 || label.includes("\n")) return text;
  if (!text.endsWith(close)) return text;
  return text.slice(labelEnd + mid.length, text.length - close.length);
}

/**
 * Compiler header line marking a checkpoint the engine (any revision)
 * produced: `[opencode-vcc-compaction <rev>: N messages -> M entries]`
 * (pre-rename `[vcc-compaction ...]` shapes match too, so checkpoints
 * persisted by older builds still replay verbatim). The character classes
 * exclude `[` so repeated prefixes cannot overlap/backtrack quadratically;
 * one source serves both recognition and revision listing.
 */
const CHECKPOINT_HEADER_SOURCE =
  String.raw`\[(?:opencode-)?vcc-compaction[ \t]+([^:\]\[\n]+):[^\]\[\n]*\d+ messages -> \d+ entries\]`;
export const REPLAYED_CHECKPOINT_HEAD_RE = new RegExp(CHECKPOINT_HEADER_SOURCE);

/**
 * Compiler revisions named by checkpoint headers in `text` (trimmed).
 * Linear-time scan: excludes `[` in captures/payload so crafted repeated
 * prefixes cannot force quadratic rescans; bounded by `text` length.
 * @param text - message/checkpoint text.
 * @returns revision labels in order of appearance.
 */

export function checkpointHeaderRevisions(text) {
  if (typeof text !== "string") return [];
  return [...text.matchAll(new RegExp(CHECKPOINT_HEADER_SOURCE, "gu"))].map((match) => match[1].trim());
}

const STRIP_FRAME_HEAD = `${CHECKPOINT_PREAMBLE}\n\n${CHECKPOINT_OPEN_TAG}\n\n${RECALL_GUIDE}\n\n`;
const STRIP_FRAME_CLOSE = `\n\n${CHECKPOINT_CLOSE_TAG}`;
const STRIP_CAP_FOOTER_RE = /^\[cap enforced at \d+ entry tokens\]$/u;
const STRIP_FRAME_HEADER_RE = new RegExp(CHECKPOINT_HEADER_SOURCE, "u");

/**
 * Strip only a verified OpenCode checkpoint frame (outer tags, preamble,
 * RECALL_GUIDE, inner compiler header line, trailing cap footer lines) while
 * keeping every inner body entry verbatim. Adapts upstream 2.1.0's
 * stripPriorCheckpointFraming to this adapter's single-text-block flattened
 * checkpoint shape. Returns `text` unchanged on non-standard or malformed frames.
 * @param text - projected prior checkpoint text.
 * @returns stripped body text, or original text unchanged.
 */
export function stripPriorCheckpointFraming(text) {
  if (typeof text !== "string" || !text.startsWith(STRIP_FRAME_HEAD) || !text.endsWith(STRIP_FRAME_CLOSE)) {
    return text;
  }
  const inner = text.slice(STRIP_FRAME_HEAD.length, text.length - STRIP_FRAME_CLOSE.length);
  const firstNl = inner.indexOf("\n");
  const firstLine = firstNl === -1 ? inner : inner.slice(0, firstNl);
  const headerMatch = STRIP_FRAME_HEADER_RE.exec(firstLine);
  if (headerMatch === null || headerMatch[0] !== firstLine) return text;
  const rest = firstNl === -1 ? "" : inner.slice(firstNl);
  if (rest !== "" && !rest.startsWith("\n\n")) return text;
  const lines = rest === "" ? [] : rest.slice(2).split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  while (lines.length > 0 && STRIP_CAP_FOOTER_RE.test(lines[lines.length - 1])) {
    lines.pop();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  }
  return lines.join("\n");
}

/**
 * Whether an assistant message carries a compaction shape the adapter cannot
 * preserve as one checkpoint node. Effort is transient and may accompany a
 * sole non-empty text compaction. Mixed text/tool/media and opaque/encrypted
 * compactions require host fallback when they land in the compiled prefix;
 * the exact raw keep tail needs no such restriction.
 * @param message - request message.
 * @returns true for unsupported mixed or opaque compaction content.
 */
function hasUnsupportedCompaction(message) {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return false;
  const substantive = message.content.filter((part) => part !== null && part !== undefined && part.type !== "effort");
  if (!substantive.some((part) => part.type === "compaction")) return false;
  return !(substantive.length === 1
    && substantive[0].type === "compaction"
    && typeof substantive[0].text === "string"
    && substantive[0].text.length > 0);
}

/**
 * Map one request message to a compiler node, or null to skip it.
 * @param message - OpenCode request message (`{ id?, role, content }`).
 * @param seq - 1-based ordinal for this message.
 * @returns compile node or null.
 */
export function toNode(message, seq) {
  if (message === null || message === undefined) return null;
  if (!Array.isArray(message.content)) return null;
  if (message.role === "system") return null;
  if (message.role === "assistant") {
    const substantive = message.content.filter((block) => block !== null && block !== undefined && block.type !== "effort");
    if (substantive.length === 1 && substantive[0].type === "compaction") {
      const raw = substantive[0].text;
      const text = unwrapCheckpointSummary(raw);
      if (typeof text !== "string" || text.length === 0) return null;
      return { seq, message: { role: "user", content: [{ type: "text", text }], source: { kind: "compact-checkpoint" } } };
    }
  }
  const blocks = [];
  for (const part of message.content) {
    const block = toBlock(part);
    if (block !== null) blocks.push(block);
  }
  if (message.role === "assistant") {
    if (blocks.length === 0) return { seq, message: { role: "assistant", content: [] } };
    return { seq, message: { role: "assistant", content: blocks } };
  }
  if (message.role === "tool") {
    const results = message.content.filter((part) => part !== null && part !== undefined && part.type === "tool-result");
    const first = results.find((part) => typeof part.id === "string" && part.id !== "");
    const node = { seq, message: { role: "tool", content: blocks } };
    if (first !== undefined && typeof first.id === "string" && first.id !== "") node.message.toolCallId = first.id;
    const callIDs = results.filter((part) => typeof part.id === "string" && part.id !== "").map((part) => part.id);
    if (callIDs.length > 1) node.message.toolCallIds = callIDs;
    // Asymmetric cut: flag failure results on the structured `result.type`
    // signal (never the "[error] " text prefix — a user quoting an error
    // must not be mistaken for one). Absent on success so success-node
    // goldens stay byte-identical.
    if (
      message.content.some(
        (part) =>
          part !== null &&
          part !== undefined &&
          part.type === "tool-result" &&
          part.result !== null &&
          typeof part.result === "object" &&
          part.result.type === "error",
      )
    )
      node.message.isError = true;
    return node;
  }
  if (message.role === "user") {
    // Replayed native window: the host returns our checkpoint as an
    // ordinary user message (no `source`). Detect the compiler's own
    // `<compacted-checkpoint>` tag pair PLUS the compiler header line and
    // reattach the checkpoint source so the engine carries it verbatim
    // ([system] entry, dropped last) instead of re-chunking it as
    // ordinary user prose. Detection is on machine framing (tags + the
    // `[*-vcc-compaction ...: N messages -> M entries]` header, any rev),
    // never on prose: a user quoting the tags without a header stays
    // prose, and either way the full text is preserved, only the entry
    // framing differs. Excluded: host non-native `<conversation-checkpoint>`
    // wrappers (`<summary>` + dynamic `<recent-context>`), which contain our
    // tags inside `<summary>` — tagging the whole wrapper as a checkpoint
    // would freeze prior `<recent-context>` text into future checkpoints.
    if (
      blocks.length === 1 &&
      blocks[0].type === "text" &&
      typeof blocks[0].text === "string" &&
      !blocks[0].text.startsWith("<conversation-checkpoint>") &&
      blocks[0].text.includes("<compacted-checkpoint>") &&
      blocks[0].text.includes("</compacted-checkpoint>") &&
      checkpointHeaderRevisions(blocks[0].text).length > 0
    ) {
      return { seq, message: { role: "user", content: blocks, source: { kind: "compact-checkpoint" } } };
    }
    return { seq, message: { role: "user", content: blocks } };
  }
  return null;
}

/**
 * Token estimate of one request message for keep-tail budgeting. Uses the
 * same toNode projection as the compiler plus estimateInputTokens so block
 * token accounting stays single-sourced; every message costs >= 1.
 * @param message - request message.
 * @returns positive token estimate.
 */
function estimateKeepMessageTokens(message) {
  const node = toNode(message, 0);
  return Math.max(1, estimateInputTokens(node === null ? [] : [node]));
}

/**
 * Pick the keepID: id of the first tailed message (scan forward past
 * id-less messages from the cut point). When the cut lands on a
 * non-user role, snap backward to the nearest user-role message with an
 * id within `snapBound` positions, so the verbatim tail starts at a turn
 * boundary instead of mid-turn. Bounded so the tail grows by at most
 * `snapBound` messages; with no user row in reach (or bound 0) the
 * positional cut stands (legacy behavior).
 * @param messages - request messages in order.
 * @param keepMessages - how many trailing messages stay verbatim.
 * @param snapBound - max positions to look back for a turn boundary.
 * @param keepTokens - optional positive token budget for the trailing
 *   keep window (0/unset uses keepMessages; a budget walk reaching index 0
 *   falls back to positional keepMessages).
 * @returns the keepID, or undefined when no id exists at/after the cut.
 */
export function pickKeepID(messages, keepMessages, snapBound = 2, keepTokens = 0) {
  const list = Array.isArray(messages) ? messages : [];
  const keep = Number.isFinite(keepMessages) ? Math.max(1, Math.floor(keepMessages)) : DEFAULT_PLUGIN_CONFIG.keepMessages;
  let cut = Math.max(0, list.length - keep);
  if (Number.isFinite(keepTokens) && keepTokens > 0) {
    let used = 0;
    for (let index = list.length - 1; index >= 0; index -= 1) {
      used += estimateKeepMessageTokens(list[index]);
      cut = index;
      if (used >= keepTokens) break;
    }
    // If the token budget reaches the start of the list (`cut === 0`), keeping
    // 100% of history would leave no verbatim tail (`hasKeepTail` false) and
    // compile the whole session into the summary. Fall back to positional
    // keepMessages (non-empty tail when list.length > keep) for histories
    // whose total fits inside keepTokens
    // (caught by scripts/bench-retention.mjs on its ~5.8k-token fixture).
    if (cut === 0) cut = Math.max(0, list.length - keep);
  }
  let found = -1;
  for (let index = cut; index < list.length; index += 1) {
    const id = list[index]?.id;
    if (typeof id === "string" && id !== "") {
      found = index;
      break;
    }
  }
  if (found === -1) return undefined;
  const bound = Number.isInteger(snapBound) && snapBound > 0 ? snapBound : 0;
  if (bound > 0 && list[found]?.role !== "user") {
    for (let back = found - 1; back >= Math.max(0, found - bound); back -= 1) {
      const candidate = list[back];
      if (candidate?.role === "user" && typeof candidate.id === "string" && candidate.id !== "") return candidate.id;
    }
  }
  return list[found].id;
}

/** Positive finite number predicate shared by numeric option guards. */
function isPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Resolve user options (opencode.jsonc `{package, options}` object form)
 * against the upstream engine defaults. Unknown keys are ignored;
 * invalid values fall back to defaults. Invalid noise patterns throw
 * (fail fast at setup, never a silent no-strip).
 * @param options - `ctx.options` (possibly absent).
 * @returns full compiler config.
 */
export function buildConfig(options) {
  const input = options !== null && typeof options === "object" ? options : {};
  const num = (key) => (isPositiveNumber(input[key]) ? input[key] : DEFAULT_PLUGIN_CONFIG[key]);
  const hideTools = Array.isArray(input.hideTools)
    ? input.hideTools.filter((name) => typeof name === "string")
    : [];
  const noiseSources = Array.isArray(input.noisePatterns)
    ? input.noisePatterns.filter((source) => typeof source === "string")
    : [];
  // Keep-cut precedence: explicit valid keepTokens (integer >= 0) wins and
  // keepTokens: 0 opts out to positional keepMessages; otherwise an explicit
  // valid keepMessages (> 0) disables the default token budget so a user
  // asking for N messages is not silently given a token-budgeted cut. Neither
  // set -> default keepTokens applies (keepMessages stays as its fallback).
  const explicitKeepTokens = Number.isInteger(input.keepTokens) && input.keepTokens >= 0;
  const explicitKeepMessages = isPositiveNumber(input.keepMessages);
  const resolvedKeepTokens = explicitKeepTokens
    ? input.keepTokens
    : explicitKeepMessages
      ? 0
      : DEFAULT_PLUGIN_CONFIG.keepTokens;
  const elideSourceKinds = Array.isArray(input.elideSourceKinds)
    ? input.elideSourceKinds.filter((kind) => typeof kind === "string")
    : [];
  // Guard the 1.6 shape: a foreign toolKeyFields (string "..." spreads
  // chars as keys, array spreads indices) merges clean per-tool overrides.
  const toolKeyFields =
    input.toolKeyFields !== null && typeof input.toolKeyFields === "object" && !Array.isArray(input.toolKeyFields)
      ? Object.fromEntries(
          Object.entries(input.toolKeyFields).filter(
            ([name, field]) => typeof name === "string" && name.length > 0 && typeof field === "string" && field.length > 0,
          ),
        )
      : {};
  const toolArgTools = Array.isArray(input.toolArgTools)
    ? input.toolArgTools.filter((name) => typeof name === "string")
    : [];
  const ratio = input.maxTokensRatio;
  const resolvedRatio = typeof ratio === "number" && Number.isFinite(ratio) && ratio >= 0 && ratio < 1
    ? ratio
    : DEFAULT_PLUGIN_CONFIG.maxTokensRatio;
  return {
    maxTokens: num("maxTokens"),
    // Explicit 0 disables to static maxTokens; >= 0 (not > 0) accepts it.
    maxTokensRatio: resolvedRatio,
    textTokens: num("textTokens"),
    userTextTokens: num("userTextTokens"),
    toolCallTokens: num("toolCallTokens"),
    toolResultExcerptTokens: num("toolResultExcerptTokens"),
    toolErrorExcerptTokens: num("toolErrorExcerptTokens"),
    toolResultPointerTokens: num("toolResultPointerTokens"),
    includeReasoning: input.includeReasoning === true,
    hideTools,
    noisePatterns: compileNoisePatterns(noiseSources),
    elideSourceKinds,
    toolKeyFields,
    toolArgTools,
    elideCheckpointInjectedBodies: typeof input.elideCheckpointInjectedBodies === "boolean"
      ? input.elideCheckpointInjectedBodies
      : input.elideCheckpointInjectedBodies === undefined,
    elidePriorCheckpoints: input.elidePriorCheckpoints === true,
    stripNoiseXml: typeof input.stripNoiseXml === "boolean" ? input.stripNoiseXml : true,
    keepMessages: num("keepMessages"),
    keepTokens: resolvedKeepTokens,
    // 0 is valid here (disables the shield); only non-integers and
    // negatives fall back, unlike num() which also rejects 0.
    protectedTailEntries: Number.isInteger(input.protectedTailEntries) && input.protectedTailEntries >= 0
      ? input.protectedTailEntries
      : DEFAULT_PLUGIN_CONFIG.protectedTailEntries,
    snapshotMaxMessages: num("snapshotMaxMessages"),
    snapshotFullPayloadMessages: num("snapshotFullPayloadMessages"),
    snapshotMaxSessions: num("snapshotMaxSessions"),
  };
}

/**
 * Resolve the effective checkpoint `maxTokens` from a static config and an
 * optional model context-window size. Pure: never looks up host state itself.
 * Falls back to `config.maxTokens` whenever the ratio is off (or outside
 * `(0, 1)`) or `contextWindow` is missing/non-positive/non-finite. Otherwise
 * returns `max(base, floor(contextWindow * ratio))` — floor-guarded so ratio
 * scaling raises the cap on large windows without shrinking `base` on small ones.
 * @param config - resolved config from `buildConfig`.
 * @param contextWindow - model `limit.context`, when known.
 * @returns effective maxTokens budget.
 */
export function resolveMaxTokens(config, contextWindow) {
  const cfg = config !== null && typeof config === "object" ? config : {};
  const base = typeof cfg.maxTokens === "number" && Number.isFinite(cfg.maxTokens) && cfg.maxTokens > 0
    ? cfg.maxTokens
    : DEFAULT_PLUGIN_CONFIG.maxTokens;
  const ratio = cfg.maxTokensRatio;
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return base;
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return base;
  // Floor-guarded: ratio scaling only ever raises the static base budget, so
  // small context windows never get squeezed below a proven static cap.
  return Math.max(base, Math.floor(contextWindow * ratio));
}

/**
 * Stable hash of a resolved config for metadata stamping (lets later
 * sessions tell which engine rev + config produced a checkpoint).
 * Pure and dependency-free (FNV-1a over a normalized projection):
 * compiled `noisePatterns` RegExps hash by source + flags (they are not
 * JSON-stable) and non-finite numbers by name. Unhashable input
 * (circular, BigInt) hashes to `00000000` rather than throwing, so the
 * stamp can never veto a compaction.
 * @param config - resolved config from `buildConfig`.
 * @returns 8 lowercase hex chars; stable for equal configs.
 */
export function configHash(config) {
  const input = config !== null && typeof config === "object" ? config : {};
  let normalized;
  try {
    normalized = JSON.stringify(input, (_key, value) => {
      if (value instanceof RegExp) return `regexp:${value.source}/${value.flags}`;
      if (typeof value === "number" && !Number.isFinite(value)) return `nonfinite:${String(value)}`;
      return value;
    }) ?? "{}";
  } catch {
    return "00000000";
  }
  let hash = 0x811c9dc5;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Validate a compiled outcome before the hook installs it (the
 * validate-before-install discipline: never install an invalid summary).
 * The compiler is deterministic, so there is nothing a retry could fix —
 * an invalid outcome abstains straight to host fallback, exactly like
 * the id-less abstain path. Checks only what the host needs to take the
 * result: a non-blank one-line summary, a non-blank checkpoint, a non-empty
 * keepID, and a native replacement window whose first message carries that
 * exact checkpoint.
 * @param outcome - `compileCompaction` result (or anything else on failure paths).
 * @returns true when the outcome is safe to install as `event.result`.
 */
export function isValidCompactionOutcome(outcome) {
  if (outcome === null || outcome === undefined || typeof outcome !== "object") return false;
  if (typeof outcome.summary !== "string" || outcome.summary.trim().length === 0) return false;
  if (typeof outcome.checkpoint !== "string" || outcome.checkpoint.trim().length === 0) return false;
  if (typeof outcome.keepID !== "string" || outcome.keepID.trim() === "") return false;
  if (!Array.isArray(outcome.nativeMessages) || outcome.nativeMessages.length === 0) return false;
  const first = outcome.nativeMessages[0];
  return first?.role === "user"
    && Array.isArray(first.content)
    && first.content.length === 1
    && first.content[0]?.type === "text"
    && first.content[0].text === outcome.checkpoint;
}

/**
 * Ordinal map for dropped-checkpoint markers (4.2): the engine renders a
 * dropped prior checkpoint as `[checkpoint N]` when
 * `config.checkpointOrdinals` maps its seq, else `@ seq N`. Ordinals are
 * 1-based over checkpoint-source nodes in this compile (prior summaries and
 * replayed native windows — both shapes toNode tags `compact-checkpoint`).
 * Built per compile from the nodes at hand: never stored, never part of the
 * hashed config (per-request derivation, not user options).
 * @param nodes - adapted compile nodes (possibly absent).
 * @returns Map of checkpoint node seq → 1-based ordinal (empty when none).
 */
export function buildCheckpointOrdinals(nodes) {
  const ordinals = new Map();
  if (!Array.isArray(nodes)) return ordinals;
  let ordinal = 0;
  for (const node of nodes) {
    if (node === null || node === undefined) continue;
    if (!isCheckpointSource(node.message?.source)) continue;
    ordinal += 1;
    if (typeof node.seq === "number") ordinals.set(node.seq, ordinal);
  }
  return ordinals;
}

/**
 * Estimate the tokens of compiled prefix messages before compaction, using
 * the engine's own entry estimator over the mapped block content. Filtering
 * options (hideTools, noise stripping, reasoning elision) therefore count as
 * savings: this is the pre-cut request content, not the filtered projection.
 * The keep tail is excluded because it survives both sides of the cut; its
 * tokens cancel out of the saved ratio.
 * @param nodes - adapted prefix compile nodes.
 * @returns estimated pre-compaction tokens (0 when nothing is countable).
 */
function estimateInputTokens(nodes) {
  let total = 0;
  for (const node of nodes) {
    const content = node?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block === null || typeof block !== "object") continue;
      if (typeof block.text === "string") {
        total += estimateEntryTokens(block.text);
        continue;
      }
      if (block.type === "tool-call") {
        total += estimateEntryTokens(`${block.name ?? "unknown"} ${block.arguments ?? ""}`);
        continue;
      }
      if (typeof block.type === "string") total += estimateEntryTokens(block.type);
    }
  }
  return total;
}

/**
 * One-line reference marker replacing a prior checkpoint body under
 * `elidePriorCheckpoints: true`. Uses the durable checkpoint ordinal from
 * `ordinals` (same map handed to `compileRegion`, so marker numbering and
 * `checkpoint N` recall never diverge). Bracketed as `[prior checkpoint N: ...]`,
 * never bare `[checkpoint N]`, so snapshot active-branch pointer closure does
 * not treat it as a fork-seed dependency. Falls back to `@ seq <seq>` recall
 * by seq if an ordinal is absent. Never embeds prior body, so O(1) per summary.
 * @param node - prior checkpoint compile node.
 * @param ordinals - Map of checkpoint node seq → durable ordinal.
 * @returns single-line pointer marker text.
 */
function priorCheckpointPointerText(node, ordinals) {
  const ordinal = ordinals instanceof Map ? ordinals.get(node.seq) : undefined;
  if (Number.isSafeInteger(ordinal) && ordinal > 0) {
    return `[prior checkpoint ${ordinal}: summary elided from resident context — restore via vcc_recall type="checkpoint" id="${ordinal}" or /vcc-recall checkpoint ${ordinal}; (seq N) details resolve only while retained in the snapshot horizon]`;
  }
  return `[prior checkpoint @ seq ${node.seq}: summary elided from resident context — restore via vcc_recall type="seq" id="${node.seq}" or /vcc-recall ${node.seq}; (seq N) details resolve only while retained in the snapshot horizon]`;
}

/**
 * Compile one compaction request deterministically.
 *
 * The checkpoint covers the prefix older than the keep tail. `nativeMessages`
 * then appends the exact request messages from that cut: native replacement
 * windows replay instead of both the summary and keepID-derived recent text,
 * so the window must be self-contained. The tail is never duplicated into the
 * checkpoint, and no lossy truncated copy can shadow the original. keepID at
 * index 0 means the whole span is compiled (degenerate tiny-session case) and
 * no raw tail is appended a second time. Before adapting, the cut moves backward
 * far enough to include the identified assistant call for every retained tool
 * result; an orphan result or an id-less required call abstains instead of
 * constructing a provider-invalid window. Node seqs stay positional over the
 * whole span exactly as a full compile would number them, preserving recall
 * alignment while pair closure keeps identified calls and results together.
 * The keep-cut snap bound rides
 * `config.protectedTailEntries` (one knob for tail coherence: shield width and
 * snap reach move together; 0 disables both and restores legacy behavior).
 *
 * The `summary` is a one-line label: the TUI renders only the summary, so the
 * row collapses to one line. The synthetic checkpoint message carries a stable
 * content-derived id so replayed snapshots can deduplicate it; the exact tail
 * messages retain their original ids (including id-less tool results).
 * @param messages - request messages in order.
 * @param config - resolved config from `buildConfig`.
 * @param durable - optional `{ seqs, ordinals }` parallel to `messages`:
 *   durable session-wide seq per raw message (undefined for dropped
 *   messages) plus durable checkpoint ordinals. When omitted the compile
 *   falls back to positional numbering (legacy/test path).
 * @param options - optional `{ fullSpanSummary?: boolean }`. When true, compiles
 *   100% of `messages` into the checkpoint (`keepIndex` forced to 0, `tailTokens` 0,
 *   single-message `nativeMessages` = checkpoint only). Used by the hook on host
 *   background-precompute prefix slices where a static native keep tail would
 *   freeze at precompute time and leave later rows unbridged on host cache hits.
 * @returns `{ summary, checkpoint, nativeMessages, keepID, excerptedToolResults, stats, inputTokens, tailTokens, capped, vccRev, vccConfigHash }`,
 *   or undefined to abstain (no id at/after the cut, no provider-replayable
 *   tool-pair boundary, or unsupported mixed/opaque compaction in the compiled
 *   prefix — the hook must leave `result` unset). When `config.elidePriorCheckpoints`
 *   is true, prior checkpoint bodies in the compiled prefix are replaced by
 *   one-line recall pointers before compilation; `inputTokens` still measures
 *   the original (unreplaced) prefix per the cut-history savings contract.
 */
export function compileCompaction(messages, config = buildConfig({}), durable, options) {
  const fullSpanSummary = options !== null && typeof options === "object" && options.fullSpanSummary === true;
  const durableSeqs = Array.isArray(durable?.seqs) ? durable.seqs : undefined;
  const list = Array.isArray(messages) ? messages : [];
  let keepID = pickKeepID(list, config.keepMessages, config.protectedTailEntries, config.keepTokens);
  if (keepID === undefined) {
    if (!fullSpanSummary) return undefined;
    // fullSpanSummary compiles 100% into the checkpoint (keepIndex 0); keepID
    // is unused for a tail cut and only kept non-blank for outcome validation.
    // Slices right before an assistant anchor often end in id-less tool results
    // where a token-budgeted tail cut finds no id at/after the cut.
    const firstId = list.find((message) => typeof message?.id === "string" && message.id !== "")?.id;
    keepID = firstId ?? (list.length > 0 ? "full-span" : undefined);
  }
  if (keepID === undefined) return undefined;
  let keepIndex = fullSpanSummary ? 0 : list.findIndex((message) => message?.id === keepID);
  // A native window replays structured provider messages, not the flattened
  // recent-text used by summary compaction. It must not start with a tool
  // result whose assistant call survives only as prose in the checkpoint.
  // Index calls once, then walk backward so moving the cut earlier also checks
  // every newly included result in the same O(n) pass.
  const callIndexByID = new Map();
  for (const [index, message] of list.entries()) {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type === "tool-call" && typeof part.id === "string" && part.id !== "") {
        callIndexByID.set(part.id, index);
      }
    }
  }
  // Index zero compiles the whole span into prose and replays no raw tool
  // result, so pair closure is needed only for an actual structured tail.
  if (keepIndex > 0) {
    for (let index = list.length - 1; index >= keepIndex; index -= 1) {
      const message = list[index];
      if (message?.role !== "tool" || !Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (part?.type !== "tool-result" || typeof part.id !== "string" || part.id === "") continue;
        const callIndex = callIndexByID.get(part.id);
        // The input had no matching call that can be retained. Silently emitting
        // an orphan result can make the provider reject the next request.
        if (callIndex === undefined) return undefined;
        if (callIndex < keepIndex) {
          const call = list[callIndex];
          if (typeof call?.id !== "string" || call.id === "") return undefined;
          keepIndex = callIndex;
          keepID = call.id;
        }
      }
    }
  }
  const hasKeepTail = keepIndex > 0;
  // Unsupported compaction content is fatal only where the compiler would
  // drop or reinterpret it. The exact raw tail preserves every such part.
  const compiledMessageCount = hasKeepTail ? keepIndex : list.length;
  for (let index = 0; index < compiledMessageCount; index += 1) {
    if (hasUnsupportedCompaction(list[index])) return undefined;
  }
  // Adapt the full span so seqs stay positional (recall alignment) and
  // the pointer map sees tail results; split the prefix for compilation
  // by node count at the keep message (message slicing would miscount
  // skipped messages, whose seqs the checkpoint never uses).
  const nodes = [];
  let prefixCount = -1;
  for (const [index, message] of list.entries()) {
    if (index === keepIndex) prefixCount = nodes.length;
    const seq = durableSeqs !== undefined
      ? (Number.isSafeInteger(durableSeqs[index]) ? durableSeqs[index] : undefined)
      : nodes.length + 1;
    if (seq === undefined) continue;
    const node = toNode(message, seq);
    if (node !== null) nodes.push(node);
  }
  if (durableSeqs !== undefined && nodes.length === 0) return undefined;
  // Key the degenerate case off the message cut, not prefixCount: a non-zero
  // keepIndex can have zero adapted prefix nodes (for example, system-only
  // preamble), and must not fall back to compiling the keep tail as well.
  const prefixNodes = hasKeepTail ? nodes.slice(0, prefixCount) : nodes;
  // 4.2: ordinals ride a per-compile config copy — the stored hash stays
  // over user options alone (same history-shape independence as before).
  // Durable ordinals (snapshot vccCheckpointOrdinal) replace positional
  // counting when the caller supplies them, so evicted checkpoints keep
  // their numbers across retention.
  let ordinals;
  if (Array.isArray(durable?.ordinals)) {
    ordinals = new Map();
    for (let index = 0; index < list.length; index += 1) {
      const seq = Array.isArray(durableSeqs) ? durableSeqs[index] : undefined;
      const ordinal = durable.ordinals[index];
      if (Number.isSafeInteger(seq) && Number.isSafeInteger(ordinal) && ordinal > 0) {
        ordinals.set(seq, ordinal);
      }
    }
  } else {
    ordinals = buildCheckpointOrdinals(prefixNodes);
  }
  // elidePriorCheckpoints (opt-in): substitute one recall pointer line per prior
  // checkpoint node while keeping source.kind and seq so ordinal mapping,
  // entry kind ("checkpoint", elided late by cap), and dropped-checkpoint
  // markers stay on the engine's native checkpoint path. inputTokens below
  // still measures the original prefix (cut-history savings contract).
  const compilePrefixNodes = config.elidePriorCheckpoints === true
    ? prefixNodes.map((node) => {
        if (!isCheckpointSource(node.message?.source)) return node;
        return {
          ...node,
          message: { ...node.message, content: [{ type: "text", text: priorCheckpointPointerText(node, ordinals) }] },
        };
      })
    : prefixNodes.map((node) => {
        if (!isCheckpointSource(node.message?.source)) return node;
        const content = node.message?.content;
        if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text" || typeof content[0].text !== "string") {
          return node;
        }
        const stripped = stripPriorCheckpointFraming(content[0].text);
        if (stripped === content[0].text) return node;
        return { ...node, message: { ...node.message, content: [{ type: "text", text: stripped }] } };
      });
  const region = compileRegion(compilePrefixNodes, { ...config, checkpointOrdinals: ordinals }, nodes);
  // Wrapper-only body-loss telemetry (never alters checkpoint bytes): count
  // surviving post-cap tool-result entries that carry the middle-elision
  // marker (`...(elided from seq N)` at entry start for headerless continuations
  // or after a header line, on its own line). Counting entries here (rather than
  // regexing checkpoint text) excludes non-result (e.g. user-text) excerpts and
  // never double-counts multi-row entries. Tiny budgets omitting the marker are
  // not counted.
  const excerptedToolResults = region.entries.filter(
    (entry) => entry !== null && typeof entry === "object" && entry.kind === "result"
      && typeof entry.text === "string"
      && (entry.text.startsWith("...(elided from ") || entry.text.includes("\n...(elided from ")),
  ).length;
  const inputTokens = estimateInputTokens(prefixNodes);
  const tailTokens = estimateInputTokens(hasKeepTail ? nodes.slice(prefixCount) : []);
  const headerLine = `[opencode-vcc-compaction ${COMPILER_REV}: ${prefixNodes.length} messages -> ${region.entries.length} entries]`;
  const footerLine = region.capped === true
    ? [`[cap enforced at ${config.maxTokens} entry tokens]`]
    : undefined;
  const checkpoint = frameCheckpoint(region.entries, headerLine, undefined, footerLine)
    .map((block) => block.text)
    .join("\n\n");
  const summary = `compaction checkpoint: ${prefixNodes.length} messages -> ${region.entries.length} entries`;
  const nativeMessages = [
    {
      // Stable SHA-256 content identity lets snapshot merges deduplicate each
      // replay without inventing ids for the original tail messages. Equal
      // checkpoint content is semantically identical; distinct content gets a
      // collision-resistant id (the 32-bit config hash is not unique enough).
      id: `vcc-checkpoint-${createHash("sha256").update(checkpoint, "utf8").digest("hex")}`,
      role: "user",
      content: [{ type: "text", text: checkpoint }],
    },
    ...(hasKeepTail ? list.slice(keepIndex) : []),
  ];
  return {
    summary,
    checkpoint,
    nativeMessages,
    keepID,
    excerptedToolResults,
    stats: region.stats,
    inputTokens,
    tailTokens,
    capped: region.capped,
    vccRev: COMPILER_REV,
    vccConfigHash: configHash(config),
  };
}

/**
 * Same-session recall core, ported from dsh-compaction-vcc@0.7.4
 * `src/recall.js` (MIT: Copyright (c) 2026 TsFreddie,
 * Copyright (c) 2026 Tingfeng) — the lossless counterpart of the compiler:
 * checkpoint `(seq N)` pointers expand back into exact original content
 * from the append-only log.
 *
 * Faithful port with two documented deviations:
 * - Upstream imports are split across the sibling stages: compiler
 *   helpers from `./compile.mjs` (`isCheckpointSource`,
 *   `projectToolResultText`), budget primitives from `./tokenize.mjs`
 *   (`estimateEntryTokens`, `sanitize`, `truncateTokens`), session access
 *   from `./session-compat.mjs` (`sessionEventAt`, `sessionEvents`) —
 *   nothing re-defined here.
 * - DSH session-shape vocabulary (`eventAt`/`snapshotEvents`/`events`,
 *   `deriveEventMessage`, `tool/result` event types) is carried verbatim;
 *   the OpenCode adapter supplies the session-shaped value later
 *   (per `archive/plans/vcc-compiler.md` handoff).
 * - 2026-12-03 Batch B (engine-improvements plan): `projectMessageText`
 *   carries the `compile.mjs` null guards (one malformed message no longer
 *   aborts recall); `resolveRecallReference` accepts `seq N` results,
 *   `[...]` wrapping and repeated parens; `recallSession` caps total
 *   requested seqs (per-range caps never bounded part count).
 * - 2026-12-26: `recallSession` log-only fallback stringifies
 *   `event.data ?? null` so undefined-data events do not throw (parity
 *   with `engine/search.mjs`).
 *
 * Upstream semicolons kept verbatim, per the repo `.mjs` convention
 * (see `engine/compile.mjs` header).
 *
 * Everything below is deterministic and offline: same session + reference
 * always yields the same recalled text, with no model call.
 */
import { isCheckpointSource, projectToolResultText } from "./compile.mjs";
import {
  estimateEntryTokens,
  sanitize,
  truncateTokens,
} from "./tokenize.mjs";
import { sessionEventAt, sessionEvents } from "./session-compat.mjs";

/** Default total budget for one recall operation, in density-aware tokens. */
export const DEFAULT_MAX_RECALL_TOKENS = 16000;
/** Widest single range accepted from one selection, bounding expansion work. */
export const MAX_RECALL_SPAN = 1000;
/**
 * Widest total expansion accepted from one recall request. Per-range span
 * caps never bounded part count (`"1-1000,1001-2000,…"` expanded
 * unboundedly), so bound the whole request: the loop below stops here with
 * the requested seqs accounted as skipped, exactly like budget exhaustion.
 */
const MAX_REQUEST_SEQS = 5000;

/**
 * Parse one seq selection string into ordered inclusive ranges.
 *
 * Accepted forms per comma-separated part: `12`, `3-7`, `seq 12`,
 * `seqs 3-7`, with optional surrounding parentheses — so a model or human
 * can paste a checkpoint marker verbatim.
 * @param input - raw selection text.
 * @returns `{ selections, errors }`; errors are stable human-readable strings.
 */
export function parseSeqSpec(input) {
  const selections = [];
  const errors = [];
  const raw = String(input ?? "").trim();
  if (raw.length === 0) return { selections, errors: ["missing seq selection"] };
  for (const part of raw.split(",")) {
    let token = part.trim();
    if (token.length === 0) continue;
    token = token.replace(/^\((.*)\)$/u, "$1").trim();
    const match = /^(?:seqs?\s+)?(\d+)(?:\s*-\s*(\d+))?$/iu.exec(token);
    if (match === null) {
      errors.push(`invalid seq selection "${part}"`);
      continue;
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    // ⚠️ 2026-11-07 — reject anything outside the safe-integer range BEFORE any
    // arithmetic. A seq at or above 2^53 makes `seq += 1` a no-op in IEEE-754
    // (start + 1 === start), so `expandSelections`'s `for (seq = start; seq <=
    // end; seq += 1)` never terminates and freezes the host synchronously —
    // the tool call never returns and no timer can fire. Both bounds are
    // checked because an out-of-range `end` only needs the loop guard to be
    // true; the pathological case is start === end === 2^53.
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      errors.push(`seq selection "${part}" is outside the safe integer range`);
      continue;
    }
    if (start < 1) {
      errors.push(`invalid seq selection "${part}" (seq starts at 1)`);
      continue;
    }
    if (end < start) {
      errors.push(`invalid seq range "${part}" (end before start)`);
      continue;
    }
    if (end - start + 1 > MAX_RECALL_SPAN) {
      errors.push(`seq range "${part}" is wider than the ${MAX_RECALL_SPAN}-seq limit`);
      continue;
    }
    selections.push({ start, end });
  }
  return { selections, errors };
}

/**
 * Project one derived message into plain text, keeping everything: text,
 * reasoning, raw tool-call arguments, and nested tool-result content.
 * Recall is the lossless layer, so nothing is elided here except media,
 * which renders as labels (their bytes live in the attachment service).
 * @param message - derived message (`Session.deriveEventMessage` output).
 * @returns full plain-text projection.
 */
export function projectMessageText(message) {
  const parts = [];
  // 2026-12-03 (2.1): mirror the `compile.mjs` null guards — one malformed
  // `deriveEventMessage` result used to throw here and abort the whole recall.
  if (message === null || message === undefined || !Array.isArray(message.content)) return "";
  for (const block of message.content) {
    if (block === null || block === undefined) continue;
    switch (block.type) {
      case "text": {
        if (block.text === undefined || block.text === null) break;
        const text = sanitize(String(block.text));
        if (text.length > 0) parts.push(text);
        break;
      }
      case "reasoning": {
        if (block.text === undefined || block.text === null) break;
        const text = sanitize(String(block.text));
        if (text.length > 0) parts.push(`[reasoning]\n${text}`);
        break;
      }
      case "tool-call":
        parts.push(`[tool-call ${block.name ?? "unknown"}]\n${sanitize(block.arguments ?? "")}`);
        break;
      case "tool-result":
        parts.push(`[tool-result]\n${projectToolResultText(block.content ?? [])}`);
        break;
      case "image":
        parts.push("[image]");
        break;
      case "document":
        parts.push("[document]");
        break;
      default:
        parts.push(`[${String(block.type)}]`);
    }
  }
  return parts.join("\n");
}

/**
 * Expand ordered selections into a deduplicated ordered seq list.
 * @param selections - parsed inclusive ranges.
 * @returns unique seqs in first-appearance order.
 */
export function expandSelections(selections) {
  const seqs = [];
  const seen = new Set();
  for (const { start, end } of selections) {
    // ⚠️ 2026-11-07 — defensive guard. `parseSeqSpec` already rejects unsafe
    // integers, but this function is exported and reachable with a hand-built
    // selection array. Without the guard, `seq += 1` at 2^53 is a no-op and the
    // loop below never terminates (synchronous host freeze, unrecoverable
    // without a restart). Skipping the range is the only safe failure mode.
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
    for (let seq = start; seq <= end; seq += 1) {
      if (seen.has(seq)) continue;
      seen.add(seq);
      seqs.push(seq);
    }
  }
  return seqs;
}

/**
 * Collect the durable seqs of every landed compaction checkpoint node in one
 * session, oldest first. Each compaction replaces its span with exactly one
 * checkpoint node, so the ordinal (`1` = oldest) counts compactions.
 * @param session - session-shaped value with `eventAt()`/`snapshotEvents()` (or the legacy `events` array).
 * @returns checkpoint node seqs in chronological order.
 */
export function findCheckpointSeqs(session) {
  const seqs = [];
  for (const event of sessionEvents(session)) {
    if (event.type === "user/message" && isCheckpointSource(event.data?.source)) seqs.push(event.seq);
  }
  return seqs;
}

/**
 * Resolve one typed recall reference into inclusive seq ranges.
 *
 *   - `type: "seq"` — `id` is a seq selection: numbers/ranges with the
 *     checkpoint marker forms (`12`, `3-7,15`, `seq 12`, `seqs 3-7`).
 *   - `type: "result"` — `id` names a tool result: the `result N` pointer
 *     from a tool-call one-liner (`result 3`, `seq 3`, or bare `3`); the
 *     resolved seq must be a `tool/result` event.
 *   - `type: "checkpoint"` — `id` is a checkpoint ordinal (`1` = oldest,
 *     as in the `[checkpoint N]` elision marker) or a `seq N` pointer to a
 *     checkpoint node.
 *
 * @param session - session-shaped value with `events` and `deriveEventMessage`.
 * @param type - reference type: `seq`, `result`, or `checkpoint`.
 * @param id - type-dependent reference text.
 * @returns `{ selections, errors }`; errors are stable human-readable strings.
 */
export function resolveRecallReference(session, type, id) {
  const raw = String(id ?? "").trim();
  if (type === "seq") return parseSeqSpec(raw);
  if (type === "result") {
    // 2026-12-03 (2.4): accept what the guide shows the model — `seq N`
    // (call lines read `(seq 2 -> result 3)`) — plus any paren/bracket
    // wrapping. Error strings for genuinely invalid input stay identical.
    let token = raw.trim();
    for (;;) {
      const inner = /^\((.*)\)$/u.exec(token) ?? /^\[(.*)\]$/u.exec(token);
      if (inner === null) break;
      token = inner[1].trim();
    }
    token = token.replace(/^(?:result|seqs?)\s+/iu, "");
    const match = /^(\d+)$/u.exec(token);
    if (match === null) return { selections: [], errors: [`invalid result reference "${id}" (expected a seq like "3" or "result 3")`] };
    const seq = Number(match[1]);
    const event = sessionEventAt(session, seq);
    if (event === undefined || event.seq !== seq) return { selections: [], errors: [`result seq ${seq} not found in this session`] };
    if (event.type !== "tool/result") return { selections: [], errors: [`seq ${seq} is not a tool result (it is ${event.type})`] };
    return { selections: [{ start: seq, end: seq }], errors: [] };
  }
  if (type === "checkpoint") {
    // 2026-12-03 (2.4): elision markers render `[checkpoint N]`, so accept
    // brackets (and repeated parens) exactly as pasted.
    let token = raw.trim();
    for (;;) {
      const inner = /^\((.*)\)$/u.exec(token) ?? /^\[(.*)\]$/u.exec(token);
      if (inner === null) break;
      token = inner[1].trim();
    }
    const bySeq = /^seqs?\s+(\d+)$/iu.exec(token);
    if (bySeq !== null) {
      const seq = Number(bySeq[1]);
      const event = sessionEventAt(session, seq);
      if (event === undefined || event.seq !== seq) return { selections: [], errors: [`checkpoint seq ${seq} not found in this session`] };
      if (!isCheckpointSource(event.data?.source)) return { selections: [], errors: [`seq ${seq} is not a checkpoint node`] };
      return { selections: [{ start: seq, end: seq }], errors: [] };
    }
    const ordinal = token.replace(/^checkpoint\s+/iu, "");
    const match = /^(\d+)$/u.exec(ordinal);
    if (match === null) return { selections: [], errors: [`invalid checkpoint reference "${id}" (expected an ordinal like "1" or "checkpoint 1", or a "seq N" pointer)`] };
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || index < 1) return { selections: [], errors: [`invalid checkpoint ordinal "${id}"`] };
    const checkpointSeqs = findCheckpointSeqs(session);
    const seq = checkpointSeqs[index - 1];
    if (seq === undefined) return { selections: [], errors: [`checkpoint ${index} not found (this session has ${checkpointSeqs.length} checkpoint(s))`] };
    return { selections: [{ start: seq, end: seq }], errors: [] };
  }
  return { selections: [], errors: [`invalid recall type "${String(type)}" (expected "seq", "result", or "checkpoint")`] };
}

/**
 * Recall the full original content of the requested seqs from one session's
 * durable log. Message events project through `deriveEventMessage`; log-only
 * events render as a labeled data dump. The total output is bounded by
 * `config.maxRecallTokens`; a cut appends a provenance marker and remaining
 * requested seqs are accounted in `skipped`.
 * @param session - session-shaped value with `events` and `deriveEventMessage`.
 * @param selections - parsed inclusive ranges.
 * @param config - `{ maxRecallTokens }`.
 * @returns `{ text, entries, seqs, recalled, missing, skipped, truncated, tokens }`.
 */
export function recallSession(session, selections, config) {
  const maxRecallTokens = config.maxRecallTokens;
  const requested = expandSelections(selections);
  const entries = [];
  const seqs = [];
  let budget = maxRecallTokens;
  let truncated = false;
  let missing = 0;
  let skipped = 0;
  for (let index = 0; index < requested.length; index += 1) {
    const seq = requested[index];
    // 2026-12-03 (2.5): total-request bound (see `MAX_REQUEST_SEQS`).
    if (index >= MAX_REQUEST_SEQS) {
      skipped = requested.length - index;
      truncated = true;
      entries.push({ seq: requested[requested.length - skipped], text: `[recall request capped: showing first ${index} of ${requested.length} requested seq(s)]` });
      break;
    }
    if (budget <= 0) {
      skipped = requested.length - index;
      truncated = true;
      break;
    }
    const event = sessionEventAt(session, seq);
    if (event === undefined || event.seq !== seq) {
      missing += 1;
      entries.push({ seq, text: `[seq ${seq}: not found in this session]` });
      continue;
    }
    const message = typeof session.deriveEventMessage === "function" ? session.deriveEventMessage(event) : null;
    const body = message !== null
      ? `[seq ${seq}: ${message.role}]\n${projectMessageText(message)}`
      : `[seq ${seq}: ${event.type}]\n${JSON.stringify(event.data ?? null).slice(0, maxRecallTokens * 4)}`;
    const kept = truncateTokens(body, budget, "recall budget");
    budget -= estimateEntryTokens(kept.text);
    if (kept.truncated) truncated = true;
    entries.push({ seq, text: kept.text, truncated: kept.truncated });
    seqs.push(seq);
  }
  if (skipped > 0) {
    entries.push({ seq: requested[requested.length - skipped], text: `[recall budget exhausted: ${skipped} further requested seq(s) not included]` });
  }
  return {
    text: entries.map((entry) => entry.text).join("\n\n"),
    entries,
    seqs,
    recalled: seqs.length,
    missing,
    skipped,
    truncated,
    tokens: entries.reduce((total, entry) => total + estimateEntryTokens(entry.text), 0)
  };
}

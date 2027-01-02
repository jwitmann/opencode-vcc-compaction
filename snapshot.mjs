/**
 * Snapshot store for vcc- commands: cleaned raw messages + session view.
 *
 * Why cleaned raw (not projected nodes): `toNode` bakes in config
 * (`includeReasoning`, `hideTools`) and elides for compile budgets. Recall
 * is the lossless counterpart, so the snapshot keeps full text, reasoning,
 * raw tool-call input, and full tool-result values for the known part
 * vocabulary — stripping only transport bloat (`cache`, `metadata`,
 * `providerMetadata`) and media bytes (recall renders media as labels
 * anyway, via the shared `mediaLabel` helper); unknown future part types
 * are label-only. Readers re-project through `toNode` for seq assignment, so
 * recall/search seqs are by construction identical to checkpoint
 * `(seq N)` pointers. `cleanPart` intentionally mirrors `toBlock`
 * (adapter.mjs): lossless store vs lossy compile projection — do not
 * "unify" them; shared tables (`stringifyToolInput`, `mediaLabel`,
 * `projectResultValue`) are imported, the keep/drop rules differ on purpose.
 *
 * System messages are dropped at write time (transient preamble, never
 * compiled, never sequenced). Effort parts are dropped (transient effort
 * updates; compile keeps the message shell with empty content so seqs
 * still align).
 *
 * Event shape: `{ seq, type, data: { message, source? } }` where `seq` is
 * the 1-based ordinal over `toNode`-kept messages (skipped messages consume
 * no seq — same rule as the checkpoint header). Types: user messages get
 * `user/message`, assistant `assistant/message`, tool `tool/result` (so
 * `result N` refs resolve), and synthesized checkpoints `user/message`
 * with `source: { kind: "compact-checkpoint" }` (so `findCheckpointSeqs`
 * and `checkpoint N` refs work).
 *
 * Search note: the vendored `searchSession` used to scan positionally
 * (`events[seq]` with `event.seq === seq`, 0-based), which could never
 * match 1-based seqs. The engine now iterates `sessionEvents` directly
 * and reads `event.seq`, so durable (possibly gapped) seqs work. The
 * index-0 hole `searchSnapshot` leaves is defense-in-depth under that
 * direct-iteration scan — no phantom hit, no stolen hit-slot or budget.
 * Same hits, honest seqs.
 *
 * The session log is append-only across compactions: `remember` merges
 * each fresh snapshot with the stored prefix (request-order union on continuous
 * full-window refreshes so the tail cap keeps true newest rows even when the
 * request exceeds `maxMessages`; `mergeSnapshotMessages` prev-first union when
 * any prior item left the request), then retains newest-wins (`capSnapshotMessages`,
 * `ageSnapshotPayloads`) so the per-turn rewrite stays O(bound) —
 * the 1MB tripwire keeps meaning "exceptional". In-place edits to
 * middle messages are not detected by design.
 *
 * Imports come from `./engine/` (the shipped reference engine).
 */

import { checkpointHeaderRevisions, mediaLabel, projectResultValue, stringifyToolInput, toNode } from "./adapter.mjs";
import { COMPILER_REV } from "./engine/compile.mjs";
import {
  DEFAULT_MAX_RECALL_TOKENS,
  expandSelections,
  parseSeqSpec,
  projectMessageText,
  recallSession,
  resolveRecallReference,
} from "./engine/recall.mjs";
import {
  DEFAULT_MAX_SEARCH_HITS,
  MAX_LINES_PER_HIT,
  compileSearchPattern,
} from "./engine/search.mjs";
import { estimateEntryTokens, sanitize, truncateTokens } from "./engine/tokenize.mjs";

/** Re-exported so command wiring imports only `snapshot.mjs`, never `./engine/` directly. */
export { COMPILER_REV };

export const SNAPSHOT_VERSION = 2;

/** Storage key prefix; full key is `${SNAPSHOT_KEY_PREFIX}${sessionID}`. */
export const SNAPSHOT_KEY_PREFIX = "vcc-snapshot/";

/**
 * Strip one content part to its storable core.
 * @param part - OpenCode content part.
 * @returns cleaned part, or null to drop.
 */
export function cleanPart(part) {
  if (part === null || part === undefined) return null;
  if (typeof part.type !== "string") return null;
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text ?? "" };
    case "reasoning":
      return { type: "reasoning", text: part.text ?? "" };
    case "tool-call":
      return {
        type: "tool-call",
        id: typeof part.id === "string" ? part.id : "",
        name: typeof part.name === "string" ? part.name : "unknown",
        ...(part.input === undefined ? {} : { input: part.input }),
      };
    case "tool-result":
      return {
        type: "tool-result",
        id: typeof part.id === "string" ? part.id : "",
        name: typeof part.name === "string" ? part.name : "unknown",
        result: part.result ?? null,
      };
    case "media": {
      const mime = part.media?.mediaType ?? part.media?.mime ?? "";
      return {
        type: "media",
        mediaType: typeof mime === "string" ? mime : "",
      };
    }
    case "compaction":
      return typeof part.text === "string" && part.text.length > 0
        ? { type: "compaction", text: part.text }
        : null;
    case "effort":
      return null;
    default:
      return { type: String(part.type) };
  }
}

/**
 * Strip one request message to its storable core. System role and
 * empty/invalid content are dropped (never compiled, never sequenced).
 * @param message - OpenCode request message.
 * @returns cleaned message, or null to drop.
 */
export function cleanMessage(message) {
  if (message === null || message === undefined) return null;
  if (!Array.isArray(message.content)) return null;
  if (message.role === "system") return null;
  const id = typeof message.id === "string" && message.id !== "" ? message.id : undefined;
  if (message.role === "assistant") {
    const live = message.content.filter(
      (block) => block !== null && block !== undefined,
    );
    if (live.length === 1 && live[0]?.type === "compaction") {
      const text = live[0].text;
      if (typeof text !== "string" || text.length === 0) return null;
      return {
        ...(id === undefined ? {} : { id }),
        role: "assistant",
        content: [{ type: "compaction", text }],
      };
    }
    const content = [];
    for (const part of message.content) {
      const cleaned = cleanPart(part);
      if (cleaned !== null) content.push(cleaned);
    }
    return {
      ...(id === undefined ? {} : { id }),
      role: "assistant",
      content,
    };
  }
  const content = [];
  for (const part of message.content) {
    const cleaned = cleanPart(part);
    if (cleaned !== null) content.push(cleaned);
  }
  // Mirror toNode: user/tool shells are kept even when empty (they consume a
  // seq on the compile side); only system/empty-invalid messages are dropped.
  return {
    ...(id === undefined ? {} : { id }),
    role: message.role,
    content,
  };
}

/**
 * Build a snapshot from request messages.
 * @param messages - request messages in order.
 * @returns `{ version, messages, count, lastID }`.
 */
export function buildSnapshot(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const cleaned = [];
  for (const message of list) {
    const kept = cleanMessage(message);
    if (kept !== null) cleaned.push(kept);
  }
  // Fresh logs number from 1 so standalone builds (tests, first writes)
  // share the durable namespace; checkpoints take ordinals in order.
  const assigned = assignDurableIds(cleaned, new Map(), 1, 1);
  return {
    version: SNAPSHOT_VERSION,
    messages: assigned.messages,
    count: assigned.messages.length,
    lastID: lastMessageID(assigned.messages),
    nextSeq: assigned.nextSeq,
    nextCheckpointOrdinal: assigned.nextCheckpointOrdinal,
  };
}

/**
 * Newest message id in a cleaned list (shared by build/retain paths so
 * the meta computation never forks).
 * @param cleaned - cleaned snapshot messages in order.
 * @returns last id, or undefined when no message carries one.
 */
export function lastMessageID(cleaned) {
  if (!Array.isArray(cleaned)) return undefined;
  for (let index = cleaned.length - 1; index >= 0; index -= 1) {
    const id = cleaned[index] !== null && typeof cleaned[index] === "object" ? cleaned[index].id : undefined;
    if (typeof id === "string" && id !== "") return id;
  }
  return undefined;
}

/**
 * Retention bounds. Measured across 31 live snapshots: ~4-9KB/message
 * (median ~5KB, tool-result JSON + reasoning), ~3-4 messages/turn.
 * K=50 newest-wins caps the envelope at ~450KB worst case (~250KB
 * typical) — 2x under the 1MB tripwire — with a ~12-17 turn horizon
 * (>= 1 full compaction interval at every budget scale observed).
 * Full payloads survive only on the newest 20 (bulk lives in recent
 * turns); older tool-result values age out to a marker, keeping the
 * words (tool names, inputs, summary prose) while dropping the bulk.
 */
export const SNAPSHOT_MAX_MESSAGES = 500;

/** Newest messages keeping full tool-result payloads; older ones age out. */
export const SNAPSHOT_FULL_PAYLOAD_MESSAGES = 60;

/** Maximum checkpoint rows pinned outside the positional snapshot cap. */
export const PINNED_CHECKPOINTS_MAX = 12;

/** Aggregate char ceiling across pinned checkpoint bodies (512k chars). */
export const PINNED_CHECKPOINTS_MAX_CHARS = 512000;

/** Non-empty `tool-result` part ids from a cleaned tool message, or `[]`. */
function toolResultPartIDs(message) {
  if (message === null || typeof message !== "object") return [];
  if (message.role !== "tool" || !Array.isArray(message.content)) return [];
  const callIDs = [];
  for (const part of message.content) {
    if (part !== null && typeof part === "object" && part.type === "tool-result"
      && typeof part.id === "string" && part.id !== "") {
      callIDs.push(part.id);
    }
  }
  return callIDs;
}

/**
 * Stable merge identity for messages whose host message id is absent.
 * Tool results use every call-result part id (a result is immutable once
 * completed); recognized checkpoints use their adapted text (the same
 * checkpoint replayed without an id is the same semantic event). Ordinary
 * id-less text has no safe identity: repeated operator prose may be
 * intentional, so it continues to append.
 * @param message - cleaned message.
 * @returns identity string, host message id, or null when none is safe.
 */
function snapshotMergeIdentity(message) {
  if (message === null || typeof message !== "object") return null;
  if (typeof message.id === "string" && message.id !== "") return `message:${message.id}`;
  const callIDs = toolResultPartIDs(message);
  if (callIDs.length > 0) return `tool-results:${JSON.stringify(callIDs)}`;
  const node = toNode(message, 1);
  if (node?.message?.source?.kind === "compact-checkpoint") {
    return `checkpoint:${JSON.stringify(node.message.content)}`;
  }
  return null;
}

/**
 * Merge a fresh cleaned snapshot with the previously stored one so the
 * prefix survives compactions (append-mode). Id-union: previous order,
 * then unseen new — one path, no anchor, so post-compaction checkpoints
 * landing before old ids, duplicate ids, and reordered contexts all
 * resolve to the same correct union. Id-less tool results dedupe by call
 * identity, recognized checkpoints by adapted content; other id-less messages
 * append when ids exist to dedupe with. With no ids on either side the merge
 * is pure duplication, so newest-wins. Pure: never mutates inputs.
 * @param previousMessages - stored cleaned messages (or undefined).
 * @param nextMessages - freshly cleaned messages in order.
 * @returns merged cleaned messages in order (uncapped; caller retains).
 */
export function mergeSnapshotMessages(previousMessages, nextMessages) {
  const prev = Array.isArray(previousMessages) ? previousMessages : [];
  const next = Array.isArray(nextMessages) ? nextMessages : [];
  if (prev.length === 0) return next.slice();
  if (next.length === 0) return prev.slice();
  const seenIdentities = new Set();
  let prevIDs = 0;
  for (const message of prev) {
    if (message !== null && typeof message === "object" && typeof message.id === "string" && message.id !== "") prevIDs += 1;
    const identity = snapshotMergeIdentity(message);
    if (identity !== null) seenIdentities.add(identity);
  }
  if (prevIDs === 0 && !next.some((message) => message !== null && typeof message === "object" && typeof message.id === "string" && message.id !== "")) {
    return next.slice();
  }
  const merged = [...prev];
  for (const message of next) {
    const identity = snapshotMergeIdentity(message);
    if (identity === null || !seenIdentities.has(identity)) {
      merged.push(message);
      if (identity !== null) seenIdentities.add(identity);
    }
  }
  return merged;
}

/** Whether `value` is a positive safe integer. */
function safePositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * Valid parent snapshot write timestamp, or undefined for an invalid envelope
 * field. Shared by the seed planner and the latest-boundary proof so both
 * reject the same malformed parent envelope.
 * @param value - raw parent snapshot envelope.
 * @returns finite non-negative epoch millis, or undefined.
 */
export function snapshotWrittenAt(value) {
  if (value === null || typeof value !== "object") return undefined;
  const writtenAt = value.writtenAt;
  return typeof writtenAt === "number" && Number.isFinite(writtenAt) && writtenAt >= 0 ? writtenAt : undefined;
}

/**
 * Compute the full-parent fork high-water from every retained parent message
 * (never a filtered subset), preferring stored counters but clamping them
 * above the maximum observed durable seq/checkpoint ordinal.
 * @param parentStored - raw parent `vcc-snapshot/<id>` value.
 * @returns `{ status: "ready", nextSeq, nextCheckpointOrdinal }` or
 *   `{ status: "unavailable", reason }`.
 */
function parentForkHighWaterOf(parentStored) {
  if (parentStored === null || typeof parentStored !== "object"
    || !Array.isArray(parentStored.messages) || parentStored.messages.length === 0) {
    return { status: "unavailable", reason: "parent snapshot malformed" };
  }
  let maxSeq = 0;
  let maxOrdinal = 0;
  for (const message of parentStored.messages) {
    if (message === null || typeof message !== "object" || !safePositiveInt(message.vccSeq)) {
      return { status: "unavailable", reason: "parent snapshot lacks durable seqs" };
    }
    if (message.vccSeq > maxSeq) maxSeq = message.vccSeq;
    if (safePositiveInt(message.vccCheckpointOrdinal) && message.vccCheckpointOrdinal > maxOrdinal) {
      maxOrdinal = message.vccCheckpointOrdinal;
    }
  }
  let nextSeq = safePositiveInt(parentStored.nextSeq) ? parentStored.nextSeq : maxSeq + 1;
  if (nextSeq <= maxSeq) nextSeq = maxSeq + 1;
  let nextOrdinal = safePositiveInt(parentStored.nextCheckpointOrdinal)
    ? parentStored.nextCheckpointOrdinal
    : maxOrdinal + 1;
  if (nextOrdinal <= maxOrdinal) nextOrdinal = maxOrdinal + 1;
  if (!Number.isSafeInteger(nextSeq) || !Number.isSafeInteger(nextOrdinal)) {
    return { status: "unavailable", reason: "parent counters unsafe" };
  }
  return { status: "ready", nextSeq, nextCheckpointOrdinal: nextOrdinal };
}

/**
 * Full-parent fork high-water for the latest-boundary filtered retry, or null
 * when the parent envelope has no safe durable counters.
 * @param parentStored - raw parent `vcc-snapshot/<id>` value.
 * @returns `{ nextSeq, nextCheckpointOrdinal }` or null.
 */
export function forkParentHighWater(parentStored) {
  const highWater = parentForkHighWaterOf(parentStored);
  return highWater.status === "ready"
    ? { nextSeq: highWater.nextSeq, nextCheckpointOrdinal: highWater.nextCheckpointOrdinal }
    : null;
}

/**
 * Plan the namespace seed for a fork child from its parent's stored
 * snapshot. Pure (no storage/Effect): the caller reads the parent envelope
 * and handles the unavailable fallback. A ready plan carries the parent
 * entries at/before the fork boundary (by durable seq, `before` exclusive /
 * `through` inclusive) plus the **full** parent high-water counters, so the
 * child's new entries start strictly above every parent-assigned number.
 * Any unavailable shape returns graceful quarantine to the caller: legacy
 * parent without durable seqs, missing/malformed boundary, duplicate id,
 * read-failure sentinel, untrusted/quarantined lineage, or unsafe counters.
 * A boundary absent from the snapshot is still usable when the caller proves
 * it lies after the snapshot write (`options.boundaryBeyondSnapshot`); the
 * full retained parent then needs no trim, and a finite non-negative parent
 * `writtenAt` is required (otherwise the plan is unavailable with
 * `"parent snapshot write time missing"`).
 * @typedef {{ status: "unavailable", reason: string, refuseNumberedRecall?: boolean }} ForkSeedUnavailable
 * @typedef {{ status: "ready", messages: unknown[], namespace: string, nextSeq: number, nextCheckpointOrdinal: number }} ForkSeedReady
 * @param {unknown} parentStored - raw parent `vcc-snapshot/<id>` value.
 * @param {unknown} boundary - fork boundary `{ type: "before"|"through", messageID }`.
 * @param {string} [expectedNamespace] - namespace token observed in the child's
 *   inherited compaction metadata; when present it must equal the parent's
 *   namespace for seeding to be proven safe.
 * @param {{ boundaryBeyondSnapshot?: boolean }} [options] - optional caller proof `{ boundaryBeyondSnapshot: true }`,
 *   which requires parent `writtenAt` as finite non-negative epoch millis.
 * @returns {ForkSeedUnavailable | ForkSeedReady} `{ status: "unavailable", reason, refuseNumberedRecall? }` or
 *   `{ status: "ready", messages, namespace, nextSeq, nextCheckpointOrdinal }`.
 */
export function planForkSeed(parentStored, boundary, expectedNamespace, options) {
  const unavailable = (reason) => ({ status: "unavailable", reason });
  if (boundary === null || typeof boundary !== "object") return unavailable("invalid boundary");
  const type = boundary.type;
  const messageID = boundary.messageID;
  if ((type !== "before" && type !== "through") || typeof messageID !== "string" || messageID === "") {
    return unavailable("invalid boundary");
  }
  if (parentStored === undefined || parentStored === null) return unavailable("parent snapshot absent");
  if (typeof parentStored === "object" && parentStored.__vccReadFailed === true) {
    return unavailable("parent snapshot read failed");
  }
  if (typeof parentStored !== "object" || !Array.isArray(parentStored.messages) || parentStored.messages.length === 0) {
    return unavailable("parent snapshot malformed");
  }
  const lineage = parentStored.lineage;
  if (lineage === undefined) {
    // Legacy/pre-provenance snapshots have no origin token; absent lineage
    // is not proof that destination numbering matches inherited pointers.
    return unavailable("parent snapshot namespace missing");
  }
  if (lineage === null || typeof lineage !== "object") {
    return unavailable("parent snapshot lineage malformed");
  }
  if (lineage.numberedRecall === false) {
    return { status: "unavailable", reason: "parent snapshot numbered recall refused", refuseNumberedRecall: true };
  }
  // Only a root snapshot or one seeded from a trusted root carries a
  // namespace token. Quarantined/untrusted parents (e.g. recreated locally
  // after transfer with unrelated seqs) are never seeded from.
  if ((lineage.kind !== "root" && lineage.kind !== "seeded")
    || typeof lineage.namespace !== "string" || lineage.namespace === "") {
    return unavailable("parent snapshot lineage untrusted");
  }
  if (expectedNamespace !== undefined && expectedNamespace !== lineage.namespace) {
    return unavailable("parent snapshot namespace mismatch");
  }
  const highWater = parentForkHighWaterOf(parentStored);
  if (highWater.status !== "ready") return unavailable(highWater.reason);
  const messages = parentStored.messages;
  let boundaryEntry;
  let boundaryMatches = 0;
  for (const message of messages) {
    if (message.id === messageID) {
      boundaryMatches += 1;
      boundaryEntry = message;
    }
  }
  if (boundaryMatches > 1) return unavailable("boundary message id not unique");
  const boundaryBeyondSnapshot = boundaryMatches === 0 && options?.boundaryBeyondSnapshot === true;
  if (boundaryMatches === 0 && !boundaryBeyondSnapshot) return unavailable("boundary message not retained");
  // The caller's proof relies on the parent write time; reject envelopes
  // without one instead of accepting an unverified post-snapshot boundary.
  if (boundaryBeyondSnapshot && snapshotWrittenAt(parentStored) === undefined) {
    return unavailable("parent snapshot write time missing");
  }
  let trimmed = messages;
  if (!boundaryBeyondSnapshot) {
    const cut = boundaryEntry.vccSeq;
    trimmed = messages.filter((message) => (type === "before" ? message.vccSeq < cut : message.vccSeq <= cut));
  }
  return {
    status: "ready",
    messages: trimmed,
    namespace: lineage.namespace,
    nextSeq: highWater.nextSeq,
    nextCheckpointOrdinal: highWater.nextCheckpointOrdinal,
  };
}

const seedMatchJson = (value) => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

const seedPartMatchKey = (part) => {
  if (part === null || typeof part !== "object") return [null];
  switch (part.type) {
    case "text":
    case "reasoning":
    case "compaction":
      return [part.type, part.text ?? ""];
    case "tool-call":
      return [part.type, part.id ?? "", part.name ?? "unknown", seedMatchJson(part.input)];
    case "tool-result":
      // Payload differs when the stored copy was aged while the fresh copy is
      // full; call id + name still identify the same result.
      return [part.type, part.id ?? "", part.name ?? "unknown"];
    case "media":
      return [part.type, part.mediaType ?? ""];
    default:
      return [String(part.type)];
  }
};

const seedMessageMatchKey = (message) => {
  if (message === null || typeof message !== "object") return JSON.stringify([null]);
  const content = Array.isArray(message.content) ? message.content : [];
  return JSON.stringify([message.role ?? "", content.map(seedPartMatchKey)]);
};

/**
 * Re-key seeded parent snapshot entries to the child's fresh hook message ids.
 *
 * Host fork projection copies rows with new ids (`<event>_<seq>`), while the
 * seeded parent snapshot carries the parent's ids. Without re-keying, the
 * first child merge treats both as new identities and duplicates every
 * copied row (fresh seqs; under cap pressure the seeded rows can be evicted).
 * Match seed entries to cleaned fresh messages in order by content
 * fingerprint (id and tool-result payload excluded, so aged parent payloads
 * still match full fresh ones) and copy the fresh id onto matched seed
 * entries, preserving inherited vccSeq/vccCheckpointOrdinal and content.
 * Unmatched seed entries (parent prefix not copied to the child) stay intact;
 * unmatched fresh messages (new child turns) keep fresh numbering.
 * @param seedMessages - trimmed parent snapshot messages from planForkSeed.
 * @param freshMessages - child hook request messages (raw or cleaned).
 * @returns new seed message list with matched child ids; never mutates inputs.
 */
export function rekeySeedMessages(seedMessages, freshMessages) {
  const seeds = Array.isArray(seedMessages) ? seedMessages : [];
  if (seeds.length === 0) return [];
  const fresh = [];
  for (const raw of Array.isArray(freshMessages) ? freshMessages : []) {
    const cleaned = cleanMessage(raw);
    if (cleaned !== null) fresh.push(cleaned);
  }
  if (fresh.length === 0) return seeds.slice();
  const seedKeys = seeds.map(seedMessageMatchKey);
  const freshKeys = fresh.map(seedMessageMatchKey);
  const seedKeySet = new Set(seedKeys);
  const candidateKeys = [];
  const candidateFreshIndexes = [];
  for (let index = 0; index < fresh.length; index += 1) {
    if (!seedKeySet.has(freshKeys[index])) continue;
    candidateKeys.push(freshKeys[index]);
    candidateFreshIndexes.push(index);
  }
  if (candidateKeys.length === 0) return seeds.slice();
  const n = seedKeys.length;
  const m = candidateKeys.length;
  const pairs = [];
  if (n * m > 4_000_000) {
    // Bound worst-case cold-start CPU: ordered greedy alignment for huge lists.
    let nextCandidate = 0;
    for (let seedIndex = 0; seedIndex < n; seedIndex += 1) {
      while (nextCandidate < m && candidateKeys[nextCandidate] !== seedKeys[seedIndex]) nextCandidate += 1;
      if (nextCandidate >= m) break;
      pairs.push([seedIndex, nextCandidate]);
      nextCandidate += 1;
    }
  } else {
    const width = m + 1;
    const table = new Int32Array((n + 1) * width);
    for (let seedIndex = n - 1; seedIndex >= 0; seedIndex -= 1) {
      for (let candidateIndex = m - 1; candidateIndex >= 0; candidateIndex -= 1) {
        table[seedIndex * width + candidateIndex] = seedKeys[seedIndex] === candidateKeys[candidateIndex]
          ? table[(seedIndex + 1) * width + candidateIndex + 1] + 1
          : Math.max(
              table[(seedIndex + 1) * width + candidateIndex],
              table[seedIndex * width + candidateIndex + 1],
            );
      }
    }
    let seedIndex = 0;
    let candidateIndex = 0;
    while (seedIndex < n && candidateIndex < m) {
      if (seedKeys[seedIndex] === candidateKeys[candidateIndex]) {
        pairs.push([seedIndex, candidateIndex]);
        seedIndex += 1;
        candidateIndex += 1;
      } else if (table[(seedIndex + 1) * width + candidateIndex] >= table[seedIndex * width + candidateIndex + 1]) {
        seedIndex += 1;
      } else {
        candidateIndex += 1;
      }
    }
  }
  const adapted = seeds.slice();
  for (const [seedIndex, candidateIndex] of pairs) {
    const seed = seeds[seedIndex];
    const match = fresh[candidateFreshIndexes[candidateIndex]];
    const freshId = match !== null && typeof match === "object" ? match.id : undefined;
    if (seed === null || typeof seed !== "object" || typeof freshId !== "string" || freshId === "") continue;
    if (seed.id !== freshId) adapted[seedIndex] = { ...seed, id: freshId };
  }
  return adapted;
}

/** Checkpoint text carried by one request message, or "" when not a VCC checkpoint. */
function checkpointTextOf(message) {
  if (message === null || typeof message !== "object") return "";
  let node;
  try {
    node = toNode(message, 1);
  } catch {
    return "";
  }
  if (node?.message?.source?.kind !== "compact-checkpoint") return "";
  const content = Array.isArray(node.message.content) ? node.message.content : [];
  let text = "";
  let hasText = false;
  for (const block of content) {
    if (block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      text += `${block.text}\n`;
      hasText = true;
    }
  }
  return hasText ? text : "";
}

/** Checkpoint compiler revisions this scanner knows how to bound. */
const KNOWN_CHECKPOINT_REVS = new Set([
  COMPILER_REV,
  "vcc-compiler-debug-2",
  "vcc-compiler-debug-3",
  "vcc-compiler-debug-4",
  "vcc-compiler-debug-5",
  "vcc-compiler-debug-6",
  // Frozen literal stays recognized after COMPILER_REV moves on.
  "vcc-compiler-debug-7",
]);

/** Practical upper bound for inherited reference reservation (far above real sessions). */
const MAX_QUARANTINE_REFERENCE = 1_000_000_000;

/** Whether `number` is a safe inherited pointer reference within the reservation bound. */
function safePointerReference(number) {
  return Number.isSafeInteger(number) && number >= 0 && number <= MAX_QUARANTINE_REFERENCE;
}

/** Practical upper bound for inherited checkpoint text scanned (1,024,000 chars). */
export const MAX_CHECKPOINT_TEXT_CHARS = 4000 * 256;

/** Frozen checkpoint pointer forms scanned for reservation and active-branch seeding. */
const CHECKPOINT_POINTER_PATTERNS = [
  { re: /\bseqs?\s+(\d+)(?:\s*-\s*(\d+))?/giu, target: "seq", range: true },
  { re: /\bresult\s+(\d+)/giu, target: "seq", range: false },
  { re: /\bcheckpoint\s+(\d+)/giu, target: "ordinal", range: false },
];

/**
 * Normalize every frozen checkpoint pointer match in text, preserving
 * validity separately so callers can choose fail-closed vs conservative
 * policy for malformed or out-of-range references.
 * @param text - checkpoint text to scan.
 * @returns pointer references in match order (`target`, parsed `start`,
 *   optional range `end`, and safe-bounds `valid`).
 */
function checkpointPointerReferences(text) {
  const references = [];
  for (const pattern of CHECKPOINT_POINTER_PATTERNS) {
    for (const match of text.matchAll(pattern.re)) {
      const start = Number(match[1]);
      const hasEnd = pattern.range && match[2] !== undefined;
      const end = hasEnd ? Number(match[2]) : undefined;
      const valid = safePointerReference(start)
        && (!hasEnd || safePointerReference(end));
      references.push({ target: pattern.target, start, end, valid });
    }
  }
  return references;
}

/**
 * Scan inherited request messages for a recognized VCC checkpoint carrying
 * numbered recall pointers, so a cold session with no parent snapshot can
 * reserve its counters above every inherited reference. Only checkpoint
 * message content is scanned (never ordinary prose). Bounded means known
 * frozen pointer forms (`seq N`, `seqs A-B`, `result N`, `checkpoint N`)
 * were found and every number is safely reservable; the caller starts the
 * child at `baseSeq`/`baseOrdinal`. Unbounded means a compiler revision is
 * unknown to this build, a reference is malformed/too large to reserve
 * safely, or the checkpoint text is too large to bound; the caller must
 * disable numbered recall rather than guess.
 * @param messages - raw request messages in order.
 * @returns `{ status: "none", checkpointPresent? }`, `{ status: "bounded",
 *   maxSeq, maxOrdinal, baseSeq, baseOrdinal }`, or `{ status: "unbounded", reason }`.
 */
export function scanInheritedCheckpointReferences(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const checkpointTexts = [];
  let text = "";
  for (const message of list) {
    const part = checkpointTextOf(message);
    if (part === "") continue;
    text += part;
    if (text.length > MAX_CHECKPOINT_TEXT_CHARS) return { status: "unbounded", reason: "checkpoint text too large to bound" };
    checkpointTexts.push(part);
  }
  if (text === "") return { status: "none" };
  for (const part of checkpointTexts) {
    const revisions = checkpointHeaderRevisions(part);
    if (revisions.length === 0) {
      return { status: "unbounded", reason: "checkpoint compiler revision missing or unrecognized" };
    }
    for (const rev of revisions) {
      if (!KNOWN_CHECKPOINT_REVS.has(rev)) {
        return { status: "unbounded", reason: "unrecognized checkpoint compiler revision" };
      }
    }
  }
  let maxSeq = 0;
  let maxOrdinal = 0;
  let found = false;
  for (const reference of checkpointPointerReferences(text)) {
    found = true;
    if (!reference.valid) {
      return { status: "unbounded", reason: "reference exceeds safe integer range" };
    }
    if (reference.target === "seq") {
      if (reference.start > maxSeq) maxSeq = reference.start;
      if (reference.end !== undefined && reference.end > maxSeq) maxSeq = reference.end;
    } else if (reference.target === "ordinal" && reference.start > maxOrdinal) {
      maxOrdinal = reference.start;
    }
  }
  if (!found || (maxSeq === 0 && maxOrdinal === 0)) {
    return { status: "none", checkpointPresent: true };
  }
  const baseSeq = maxSeq + 1;
  const baseOrdinal = maxOrdinal + 1;
  if (!Number.isSafeInteger(baseSeq) || !Number.isSafeInteger(baseOrdinal)) {
    return { status: "unbounded", reason: "reserved base exceeds safe integer range" };
  }
  return { status: "bounded", maxSeq, maxOrdinal, baseSeq, baseOrdinal };
}

/** Compiler-emitted seq-pointer syntaxes safe for active-branch closure. */
const ACTIVE_SEQ_POINTER_PATTERNS = [
  // Tool-call / media-ish `* ... (seq N -> result M)` or `* ... (seq N)` lines.
  { re: /^\* [^\n]*\(seq (\d+)(?: -> result (\d+))?\)[ \t]*\r?$/gmu, result: true },
  // Media rows emitted as `[image] (seq N)` / `[document] (seq N)` / unknown labels.
  { re: /^\[[A-Za-z][A-Za-z0-9_-]*\] \(seq (\d+)\)[ \t]*\r?$/gmu },
  // Elided-source note exact suffix.
  { re: / collapsed to pointer \(seq (\d+), was \d+ chars\) — recall to restore; re-injected after next compaction\]/gu },
  // Truncated / elided excerpt markers.
  { re: /\.\.\.\((?:elided from|elided before|truncated from) seq (\d+)\)/gu },
  // Tail-cut marker.
  { re: /\[seq (\d+): TAIL CUT — recall\]/gu },
  // Single-entry elision marker; numeric ranges are deliberately excluded.
  { re: /\[\d+ (?:tool\/result entries|earlier entries) elided: seq (\d+)\]/gu },
  // Result-pointer collapsed row.
  { re: /\[success output elided to pointer \(result (\d+)\)\]/gu },
];

/** Compiler-emitted checkpoint-pointer syntaxes safe for active-branch closure. */
const ACTIVE_CHECKPOINT_ORDINAL_PATTERN = /\[checkpoint (\d+)\]/gu;
const ACTIVE_CHECKPOINT_SEQ_PATTERN = /\[checkpoint @ seq (\d+)\]/gu;

/**
 * Extract only explicit compiler-emitted pointer syntaxes from one active
 * checkpoint. Numeric ranges and bare words (`seq N`, `result N`) are ignored:
 * a retained reverted entry inside a range gap must not be re-seeded, and
 * ordinary checkpoint prose is never a pointer.
 * @param text - checkpoint text to scan.
 * @returns `{ seqs, ordinals }` sets of bounded pointer targets.
 */
function activeCheckpointPointerTargets(text) {
  const seqs = new Set();
  const ordinals = new Set();
  const addSeq = (raw) => {
    const number = Number(raw);
    if (raw !== undefined && safePointerReference(number)) seqs.add(number);
  };
  const addOrdinal = (raw) => {
    const number = Number(raw);
    if (raw !== undefined && safePointerReference(number)) ordinals.add(number);
  };
  for (const pattern of ACTIVE_SEQ_POINTER_PATTERNS) {
    for (const match of text.matchAll(pattern.re)) {
      addSeq(match[1]);
      if (pattern.result === true) addSeq(match[2]);
    }
  }
  for (const match of text.matchAll(ACTIVE_CHECKPOINT_SEQ_PATTERN)) addSeq(match[1]);
  for (const match of text.matchAll(ACTIVE_CHECKPOINT_ORDINAL_PATTERN)) addOrdinal(match[1]);
  return { seqs, ordinals };
}

/**
 * Restrict a parent fork seed to entries proven on the parent's current
 * active branch: entries directly present in the host active context (host
 * message id or active tool-result ids) plus exact compiler-emitted pointer
 * targets of active checkpoint entries. Numeric-range pointers never pull
 * entries only proven by a gap, so reverted-branch entries retained in the
 * append-only parent snapshot are not copied into the child; the caller keeps
 * the full parent high-water.
 * @param parentMessages - cleaned parent snapshot messages.
 * @param activeMessageIDs - iterable of parent active-context message ids.
 * @param activePartIDs - iterable of parent active-context content-part ids.
 * @returns selected parent messages in original snapshot order.
 */
export function activeSeedMessages(parentMessages, activeMessageIDs, activePartIDs) {
  const messages = Array.isArray(parentMessages) ? parentMessages : [];
  const activeIDs = new Set();
  if (activeMessageIDs !== null && typeof activeMessageIDs === "object"
    && typeof activeMessageIDs[Symbol.iterator] === "function") {
    for (const id of activeMessageIDs) {
      if (typeof id === "string" && id !== "") activeIDs.add(id);
    }
  }
  const activeParts = new Set();
  if (activePartIDs !== null && typeof activePartIDs === "object"
    && typeof activePartIDs[Symbol.iterator] === "function") {
    for (const id of activePartIDs) {
      if (typeof id === "string" && id !== "") activeParts.add(id);
    }
  }
  const selected = new Set();
  const checkpoints = [];
  const seqs = new Set();
  const ordinals = new Set();
  const scanned = new Set();
  const include = (message) => {
    if (message === null || typeof message !== "object" || selected.has(message)) return false;
    selected.add(message);
    if (isCheckpointMessage(message)) checkpoints.push(message);
    return true;
  };
  for (const message of messages) {
    if (message === null || typeof message !== "object") continue;
    if (typeof message.id === "string" && message.id !== "") {
      if (activeIDs.has(message.id)) include(message);
      continue;
    }
    const callIDs = toolResultPartIDs(message);
    if (callIDs.length > 0 && callIDs.every((id) => activeParts.has(id))) include(message);
  }
  let added = true;
  while (added) {
    added = false;
    while (checkpoints.length > 0) {
      const checkpoint = checkpoints.pop();
      if (scanned.has(checkpoint)) continue;
      scanned.add(checkpoint);
      const text = checkpointTextOf(checkpoint);
      if (text === "") continue;
      const targets = activeCheckpointPointerTargets(text);
      for (const target of targets.seqs) seqs.add(target);
      for (const target of targets.ordinals) ordinals.add(target);
    }
    for (const message of messages) {
      if (message === null || typeof message !== "object" || selected.has(message)) continue;
      const seq = message.vccSeq;
      if (Number.isSafeInteger(seq) && seqs.has(seq)) {
        if (include(message)) added = true;
        continue;
      }
      const ordinal = message.vccCheckpointOrdinal;
      if (Number.isSafeInteger(ordinal) && ordinals.has(ordinal)) {
        if (include(message)) added = true;
      }
    }
  }
  return messages.filter((message) => selected.has(message));
}

/**
 * Newest-wins message cap (the O(n²) ceiling: per-turn rewrite stays
 * O(bound), so the 1MB tripwire keeps meaning "exceptional"), plus pinning
 * of up to PINNED_CHECKPOINTS_MAX checkpoint rows OUTSIDE that positional
 * slice (checkpoints inside the tail already survive positionally). Char
 * budget PINNED_CHECKPOINTS_MAX_CHARS counts only pinned outside-tail body
 * text. The newest checkpoint outside the tail is always pinned even when
 * it alone exceeds that ceiling, so an existing outside-tail checkpoint is
 * never left unpinned. Pinned rows are the newest contiguous suffix of
 * outside-tail checkpoints (no ordinal holes) and stay in input order.
 * Pure: never mutates the input.
 * @param messages - cleaned messages in order (checkpoints carry vccCheckpointOrdinal).
 * @param max - positional cap (defaults to `SNAPSHOT_MAX_MESSAGES`).
 * @returns newest `max` positional messages plus pinned checkpoint rows (a copy).
 */
export function capSnapshotMessages(messages, max = SNAPSHOT_MAX_MESSAGES) {
  const list = Array.isArray(messages) ? messages : [];
  const limit =
    typeof max === "number" && Number.isFinite(max) && max >= 0 ? Math.floor(max) : SNAPSHOT_MAX_MESSAGES;
  if (list.length <= limit) return list.slice();
  const start = list.length - limit;
  const keep = new Set();
  for (let index = start; index < list.length; index += 1) keep.add(index);
  let pinnedCount = 0;
  let pinnedChars = 0;
  for (let index = start - 1; index >= 0; index -= 1) {
    if (pinnedCount >= PINNED_CHECKPOINTS_MAX) break;
    const message = list[index];
    const ordinal = message !== null && typeof message === "object" ? message.vccCheckpointOrdinal : undefined;
    if (!Number.isSafeInteger(ordinal) || ordinal <= 0) continue;
    let chars = 0;
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part !== null && typeof part === "object" && typeof part.text === "string") chars += part.text.length;
      }
    }
    if (pinnedCount > 0 && pinnedChars + chars > PINNED_CHECKPOINTS_MAX_CHARS) break;
    pinnedChars += chars;
    pinnedCount += 1;
    keep.add(index);
  }
  const result = [];
  for (const [index, message] of list.entries()) {
    if (keep.has(index)) result.push(message);
  }
  return result;
}

/**
 * Age out tool-result payloads past the newest-message horizon. Older
 * results keep `{ type, id, name }` plus an `aged: true` flag with a null
 * result (renders as empty via `projectResultValue`, matches no search —
 * the words already live in tool names, inputs, and summary prose).
 * Pure: never mutates the input; already-aged parts pass through.
 * @param messages - cleaned messages in order.
 * @param keepFull - newest count keeping full payloads.
 * @returns messages with aged payloads outside the horizon.
 */
export function ageSnapshotPayloads(messages, keepFull = SNAPSHOT_FULL_PAYLOAD_MESSAGES) {
  const list = Array.isArray(messages) ? messages : [];
  const keep =
    typeof keepFull === "number" && Number.isFinite(keepFull) && keepFull >= 0
      ? Math.floor(keepFull)
      : SNAPSHOT_FULL_PAYLOAD_MESSAGES;
  const cutoff = list.length - keep;
  return list.map((message, index) => {
    if (index >= cutoff || message === null || typeof message !== "object" || !Array.isArray(message.content)) {
      return message;
    }
    let changed = false;
    const content = message.content.map((part) => {
      if (
        part !== null &&
        typeof part === "object" &&
        part.type === "tool-result" &&
        part.result !== null &&
        part.result !== undefined &&
        part.aged !== true
      ) {
        changed = true;
        return { ...part, result: null, aged: true };
      }
      return part;
    });
    return changed ? { ...message, content } : message;
  });
}

/**
 * Whether a cleaned message is a checkpoint (synthesized prior summary or
 * replayed native window).
 */
function isCheckpointMessage(message) {
  if (message === null || typeof message !== "object" || !Array.isArray(message.content)) return false;
  try {
    return toNode(message, 1)?.message?.source?.kind === "compact-checkpoint";
  } catch {
    return false;
  }
}

/**
 * Assign durable session-wide seqs (and checkpoint ordinals) to a merged
 * list. Previously sequenced messages keep their ids; new messages take the
 * next counters. Null-identity messages always take fresh seqs (each
 * occurrence is distinct). Pure except for counter increments returned to
 * the caller: never mutates inputs.
 * @param merged - merged cleaned messages in order (unsequenced fresh ok).
 * @param prevByIdentity - Map identity -> { vccSeq, vccCheckpointOrdinal }.
 * @param nextSeq - first free durable seq.
 * @param nextCheckpointOrdinal - first free checkpoint ordinal.
 * @returns `{ messages, nextSeq, nextCheckpointOrdinal }` with sequenced copies.
 */
function assignDurableIds(merged, prevByIdentity, nextSeq, nextCheckpointOrdinal) {
  const seen = new Map(prevByIdentity);
  let seq = nextSeq;
  let ordinal = nextCheckpointOrdinal;
  const messages = merged.map((message) => {
    if (message !== null && typeof message === "object"
      && Number.isSafeInteger(message.vccSeq) && message.vccSeq > 0) {
      const identity = snapshotMergeIdentity(message);
      if (identity !== null && !seen.has(identity)) {
        seen.set(identity, {
          vccSeq: message.vccSeq,
          vccCheckpointOrdinal: Number.isSafeInteger(message.vccCheckpointOrdinal) ? message.vccCheckpointOrdinal : undefined,
        });
      }
      if (message.vccSeq >= seq) seq = message.vccSeq + 1;
      if (Number.isSafeInteger(message.vccCheckpointOrdinal) && message.vccCheckpointOrdinal >= ordinal) {
        ordinal = message.vccCheckpointOrdinal + 1;
      }
      return message;
    }
    const identity = snapshotMergeIdentity(message);
    if (identity !== null && seen.has(identity)) {
      const prior = seen.get(identity);
      return { ...message, vccSeq: prior.vccSeq, ...(prior.vccCheckpointOrdinal === undefined ? {} : { vccCheckpointOrdinal: prior.vccCheckpointOrdinal }) };
    }
    const checkpoint = isCheckpointMessage(message);
    const assigned = {
      ...message,
      vccSeq: seq,
      ...(checkpoint ? { vccCheckpointOrdinal: ordinal } : {}),
    };
    if (identity !== null) seen.set(identity, { vccSeq: seq, vccCheckpointOrdinal: checkpoint ? ordinal : undefined });
    seq += 1;
    if (checkpoint) ordinal += 1;
    return assigned;
  });
  return { messages, nextSeq: seq, nextCheckpointOrdinal: ordinal };
}

/**
 * Collect durable identity state from previously stored messages.
 * @param previousMessages - stored cleaned messages (or undefined).
 * @returns `{ byIdentity, nextSeq, nextCheckpointOrdinal }`.
 */
function previousDurableState(previousMessages) {
  const byIdentity = new Map();
  let nextSeq = 1;
  let nextOrdinal = 1;
  if (!Array.isArray(previousMessages)) return { byIdentity, nextSeq, nextCheckpointOrdinal: nextOrdinal };
  for (const message of previousMessages) {
    if (message === null || typeof message !== "object") continue;
    const seq = message.vccSeq;
    if (Number.isSafeInteger(seq) && seq > 0) {
      if (seq >= nextSeq) nextSeq = seq + 1;
      const ord = message.vccCheckpointOrdinal;
      const hasOrd = Number.isSafeInteger(ord) && ord > 0;
      if (hasOrd && ord >= nextOrdinal) nextOrdinal = ord + 1;
      const identity = snapshotMergeIdentity(message);
      if (identity !== null && !byIdentity.has(identity)) {
        byIdentity.set(identity, { vccSeq: seq, vccCheckpointOrdinal: hasOrd ? ord : undefined });
      }
    }
  }
  // Migrate v1 envelopes (no durable ids): assign in current order so
  // content is preserved; old positional checkpoint pointers then miss
  // rather than resolve to the wrong event (fail closed via legacy flag).
  if (nextSeq === 1 && previousMessages.length > 0) {
    // Assign lazily in the caller via assignDurableIds (fresh counters).
  }
  return { byIdentity, nextSeq, nextCheckpointOrdinal: nextOrdinal };
}

/**
 * Compose one retained snapshot: clean, merge with the stored prefix,
 * cap, age, and assign durable session-wide seqs. The single composition
 * point the wiring calls, so the bound can never be bypassed by a future
 * caller. Retention drops old messages but never renumbers or reuses ids.
 * @param previousMessages - stored cleaned messages (or undefined).
 * @param messages - raw request messages in order.
 * @param bounds - optional `{ maxMessages, fullPayloadMessages }`
 *   (defaults mirror `buildConfig`: 50 / 20).
 * @param previousMeta - optional `{ nextSeq, nextCheckpointOrdinal }` from
 *   the stored envelope (v1 envelopes omit both and migrate from observed ids).
 * @returns `{ version, messages, count, lastID, nextSeq, nextCheckpointOrdinal,
 *   requestSeqs, requestCheckpointOrdinals }`. `requestSeqs` aligns with the
 *   cleaned fresh messages in order (undefined entries never occur: clean
 *   drops are excluded upstream); `requestCheckpointOrdinals` parallels it.
 */
export function retainSnapshotMessages(previousMessages, messages, bounds, previousMeta) {
  const scope = bounds !== null && typeof bounds === "object" ? bounds : {};
  const rawList = Array.isArray(messages) ? messages : [];
  // Clean here rather than via buildSnapshot: fresh messages must enter
  // unsequenced so identity reuse assigns the stored durable seqs instead
  // of keeping a conflicting positional numbering.
  const snap = { messages: (() => {
    const cleaned = [];
    for (const message of rawList) {
      const kept = cleanMessage(message);
      if (kept !== null) cleaned.push(kept);
    }
    return cleaned;
  })() };
  const prev = Array.isArray(previousMessages) ? previousMessages : [];
  const meta = previousMeta !== null && typeof previousMeta === "object" ? previousMeta : {};
  const state = previousDurableState(prev);
  let nextSeq = Number.isSafeInteger(meta.nextSeq) && meta.nextSeq > 0 ? meta.nextSeq : state.nextSeq;
  let nextOrdinal = Number.isSafeInteger(meta.nextCheckpointOrdinal) && meta.nextCheckpointOrdinal > 0
    ? meta.nextCheckpointOrdinal
    : state.nextCheckpointOrdinal;
  // Migrate any unsequenced stored messages first (v1 envelopes), in stored
  // order, so fresh assignments below never collide with them.
  const prevSequenced = assignDurableIds(prev, state.byIdentity, nextSeq, nextOrdinal);
  nextSeq = prevSequenced.nextSeq;
  nextOrdinal = prevSequenced.nextCheckpointOrdinal;
  // Fresh messages take durable ids next (identity reuse, else fresh
  // counters), so the compile step can number its nodes identically.
  const freshSequenced = assignDurableIds(
    snap.messages,
    new Map([
      ...state.byIdentity,
      ...prevSequenced.messages.flatMap((message) => {
        const identity = snapshotMergeIdentity(message);
        return identity === null ? [] : [[identity, {
          vccSeq: message.vccSeq,
          vccCheckpointOrdinal: message.vccCheckpointOrdinal,
        }]];
      }),
    ]),
    nextSeq,
    nextOrdinal,
  );
  nextSeq = freshSequenced.nextSeq;
  nextOrdinal = freshSequenced.nextCheckpointOrdinal;
  const requestSeqs = freshSequenced.messages.map((message) => message.vccSeq);
  const requestCheckpointOrdinals = freshSequenced.messages.map((message) => message.vccCheckpointOrdinal);
  // Two distinct merge orders:
  // 1) Continuous-window refresh — every retained `prev` item (all non-null
  //    identities, all still present in `next`) is still in the host request:
  //    `next` is still the full linear context window (possibly longer than the
  //    `maxMessages` cap), so `next` order is authoritative for the union.
  //    Iterating `next` order with `prev` copies for shared identities means the
  //    tail cap keeps the true newest slice and surviving `vccSeq`s never churn.
  // 2) Any `prev` item left `next` (compaction cut, fork window, replaced row) or
  //    rows without a merge identity exist: use legacy prev-first `mergeSnapshotMessages`
  //    verbatim so append-across-compactions prefix order stays pinned.
  //    Last-wins map matches `freshSequenced`'s `new Map(prevSequenced...)` so a
  //    shared identity's `prev` copy always carries the same `vccSeq` as `rawSeqs`.
  const prevByIdentity = new Map();
  let prevAllIdentified = prevSequenced.messages.length > 0;
  for (const message of prevSequenced.messages) {
    const identity = snapshotMergeIdentity(message);
    if (identity === null) prevAllIdentified = false;
    else prevByIdentity.set(identity, message);
  }
  const nextIdentities = new Set();
  let nextAllIdentified = true;
  for (const message of freshSequenced.messages) {
    const identity = snapshotMergeIdentity(message);
    if (identity === null) nextAllIdentified = false;
    else nextIdentities.add(identity);
  }
  const continuousWindow =
    prevAllIdentified && nextAllIdentified && freshSequenced.messages.length > 0 &&
    prevSequenced.messages.every((message) => nextIdentities.has(snapshotMergeIdentity(message)));
  let merged;
  if (continuousWindow) {
    merged = [];
    const emitted = new Set();
    for (const message of freshSequenced.messages) {
      const identity = snapshotMergeIdentity(message);
      if (emitted.has(identity)) continue;
      emitted.add(identity);
      merged.push(prevByIdentity.get(identity) ?? message);
    }
  } else {
    merged = mergeSnapshotMessages(prevSequenced.messages, freshSequenced.messages);
  }
  const aged = ageSnapshotPayloads(capSnapshotMessages(merged, scope.maxMessages), scope.fullPayloadMessages);
  const lastID = lastMessageID(aged);
  // Align durable ids back to the raw request order (undefined for messages
  // cleaning drops, e.g. system rows), so the compiler can number its nodes
  // with the same seqs the snapshot just assigned.
  const rawSeqs = [];
  const rawOrdinals = [];
  let freshCursor = 0;
  for (const raw of rawList) {
    const cleaned = cleanMessage(raw);
    if (cleaned === null) {
      rawSeqs.push(undefined);
      rawOrdinals.push(undefined);
      continue;
    }
    rawSeqs.push(requestSeqs[freshCursor]);
    rawOrdinals.push(requestCheckpointOrdinals[freshCursor]);
    freshCursor += 1;
  }
  return {
    version: SNAPSHOT_VERSION,
    messages: aged,
    count: aged.length,
    ...(lastID === undefined ? {} : { lastID }),
    nextSeq,
    nextCheckpointOrdinal: nextOrdinal,
    requestSeqs,
    requestCheckpointOrdinals,
    rawSeqs,
    rawOrdinals,
  };
}

/**
 * Parse a `/vcc-recall` invocation into a typed recall reference.
 * Strips a leading `/vcc-recall` command prefix when present.
 * @param text - raw invocation prompt text.
 * @returns `{ type, id }`, or `{ error }` with usage text.
 */
export function parseRecallArgs(text) {
  const raw = String(text ?? "").replace(/^\s*\/vcc-recall\b/iu, "").trim();
  if (raw.length === 0) return { error: "usage: /vcc-recall <seq selection> | result <ref> | checkpoint <ref> (e.g. `/vcc-recall 3-7`, `/vcc-recall result 3`, `/vcc-recall checkpoint 1`)" };
  const lowered = raw.toLowerCase();
  if (lowered === "result" || lowered.startsWith("result ")) {
    const id = raw.slice(6).trim();
    if (id.length === 0) return { error: "usage: /vcc-recall result <seq> (e.g. `/vcc-recall result 3`)" };
    return { type: "result", id };
  }
  if (lowered === "checkpoint" || lowered.startsWith("checkpoint ")) {
    const id = raw.slice(10).trim();
    if (id.length === 0) return { error: "usage: /vcc-recall checkpoint <ordinal|seq> (e.g. `/vcc-recall checkpoint 1`)" };
    return { type: "checkpoint", id };
  }
  return { type: "seq", id: raw };
}

/**
 * Resolve a parsed recall reference against snapshot messages.
 * Thin wrapper over engine `resolveRecallReference` (via
 * `makeSnapshotSession`) so command wiring imports only `snapshot.mjs`.
 * @param cleanedMessages - snapshot `messages`.
 * @param type - reference type: `seq`, `result`, or `checkpoint`.
 * @param id - type-dependent reference text.
 * @param meta - stored snapshot metadata: `nextSeq`, `nextCheckpointOrdinal`,
 *   and optional `lineage` (`{ kind, numberedRecall?, baseSeq?, baseOrdinal? }`)
 *   used for bounded-expiry checks and refusal of inherited unnumbered history.
 * @returns `{ selections, errors }`.
 */
const MAX_RECALL_REF_CHARS = 4000;
const MAX_RECALL_SEQ_WIDTH = 6000;
const EXPIRED_RECEIPT_NOTE = "not retained in bounded snapshot; re-compacting cannot restore it — use vcc_search for surviving text or re-read the file for current disk state, not original bytes";

function expiredSeqReceipt(expired) {
  if (expired.length === 1) return `seq ${expired[0]} has expired (${EXPIRED_RECEIPT_NOTE})`;
  const list = expired.length <= 12
    ? expired.join(", ")
    : `${expired.slice(0, 12).join(", ")}, ... (+${expired.length - 12} more)`;
  return `seqs ${list} have expired (${EXPIRED_RECEIPT_NOTE})`;
}

export function resolveRecallSelections(cleanedMessages, type, id, meta) {
  // Bound reference text before any parsing: recall ids reach this wrapper
  // from model-controlled tool input as well as slash commands, and the
  // engine's paren/bracket strip loops re-scan per layer (quadratic).
  // The 4000-char bound keeps every pinned vector green.
  const idText = typeof id === "string" ? id : String(id ?? "");
  if (idText.length > MAX_RECALL_REF_CHARS) {
    return { selections: [], errors: [`recall reference too long (limit ${MAX_RECALL_REF_CHARS} characters; narrow the reference)`] };
  }
  const lineage = meta !== null && typeof meta === "object" && meta.lineage !== null && typeof meta.lineage === "object"
    ? meta.lineage
    : undefined;
  if (lineage?.numberedRecall === false) {
    return {
      selections: [],
      errors: ["inherited history without a resolvable numbering lineage: numbered recall disabled — use /vcc-search"],
    };
  }
  const session = makeSnapshotSession(cleanedMessages, meta);
  if (session.legacy) {
    return {
      selections: [],
      errors: ["legacy snapshot without durable seqs: content is preserved and searchable, but positional recall is unavailable (re-compact to migrate)"],
    };
  }
  // Durable checkpoint ordinals: resolve `checkpoint N` against the stored
  // ordinal, not the retained position. Evicted ordinals fail closed.
  if (type === "checkpoint") {
    const raw = String(id ?? "").trim();
    const ordinalMatch = /^(?:checkpoint\s+)?(\d+)$/iu.exec(raw.replace(/^[([]+|[)\]]+$/gu, "").trim());
    const seqMatch = /^seqs?\s+(\d+)$/iu.exec(raw.replace(/^[([]+|[)\]]+$/gu, "").trim());
    if (ordinalMatch !== null && seqMatch === null) {
      const ordinal = Number(ordinalMatch[1]);
      if (Number.isSafeInteger(ordinal) && ordinal >= 1) {
        const events = session.snapshotEvents();
        const hit = events.find((event) => event?.data?.source?.checkpointOrdinal === ordinal);
        if (hit !== undefined) return { selections: [{ start: hit.seq, end: hit.seq }], errors: [] };
        const highOrdinal = (() => {
          let high = 0;
          for (const event of events) {
            const ord = event?.data?.source?.checkpointOrdinal;
            if (Number.isSafeInteger(ord) && ord > high) high = ord;
          }
          const metaOrd = meta !== null && typeof meta === "object" ? meta.nextCheckpointOrdinal : undefined;
          if (Number.isSafeInteger(metaOrd) && metaOrd - 1 > high) high = metaOrd - 1;
          return high;
        })();
        if (ordinal <= highOrdinal) {
          return { selections: [], errors: [`checkpoint ${ordinal} has expired (${EXPIRED_RECEIPT_NOTE})`] };
        }
        return { selections: [], errors: [`checkpoint ${ordinal} not found (this session has ${events.filter((e) => e?.data?.source?.checkpointOrdinal !== undefined).length} checkpoint(s))`] };
      }
    }
  }
  if (type === "seq") {
    const rawText = idText;
    // parseSeqSpec caps each range at 1000 seqs but not the range count,
    // and expandSelections materializes the full list before recallSession
    // applies its own request cap — so cap total width here.
    const parsed = parseSeqSpec(rawText);
    if (parsed.errors.length > 0) return parsed;
    let total = 0;
    for (const { start, end } of parsed.selections) {
      total += end - start + 1;
      if (total > MAX_RECALL_SEQ_WIDTH) {
        return { selections: [], errors: [`seq selection requests more than ${MAX_RECALL_SEQ_WIDTH} seqs (narrow the range)`] };
      }
    }
    const wanted = expandSelections(parsed.selections);
    const expired = wanted.filter((seq) => session.eventAt(seq) === undefined && seq < session.nextSeq);
    if (expired.length > 0) {
      return {
        selections: [],
        errors: [expiredSeqReceipt(expired)],
      };
    }
    return parsed;
  }
  const resolved = resolveRecallReference(session, type, id);
  if (resolved.selections.length === 0) {
    // Convert silent misses into explicit expired errors when the seq lies
    // below the durable high-water mark (evicted by bounded retention).
    const expired = [];
    for (const error of resolved.errors) {
      const match = /seq (\d+)/iu.exec(String(error));
      if (match === null) continue;
      const seq = Number(match[1]);
      if (Number.isSafeInteger(seq) && seq >= 1 && seq < session.nextSeq && session.eventAt(seq) === undefined) {
        expired.push(seq);
      }
    }
    if (expired.length > 0) {
      return {
        selections: [],
        errors: [expiredSeqReceipt(expired)],
      };
    }
  }
  return resolved;
}

/**
 * Strip a `/vcc-search` command prefix, returning the raw pattern.
 * @param text - raw invocation prompt text.
 * @returns `{ pattern }`, or `{ error }` with usage text.
 */
export function parseSearchArgs(text) {
  const pattern = String(text ?? "").replace(/^\s*\/vcc-search\b/iu, "").trim();
  if (pattern.length === 0) return { error: "usage: /vcc-search <keyword-or-regex> (e.g. `/vcc-search login`)" };
  return { pattern };
}

/**
 * Per-session compaction switch: `/vcc-compaction on|off` (bare reports
 * state). Stored under `SWITCH_KEY_PREFIX + sessionID` as
 * `{ version, enabled, writtenAt }` — a separate key from the snapshot
 * envelope (mirroring `WATCH_STATS_KEY_PREFIX`), so the switch works
 * before any snapshot exists and never changes the snapshot shape.
 * Absent/empty/garbage reads mean ON (fail open = current behavior).
 * The compaction hook resolves the effective switch through
 * `resolveSwitchInheritance`: a child session without its own key inherits
 * the nearest explicit ancestor state (subagent children cannot set one;
 * fork children resolve their parent through `info.fork.sessionID`).
 */
export const SWITCH_VERSION = 1;

/** Storage key prefix; full key is `${SWITCH_KEY_PREFIX}${sessionID}`. */
export const SWITCH_KEY_PREFIX = "vcc-switch/";

/**
 * Full storage key for a session's compaction switch.
 * @param sessionID - session id.
 * @returns key under `SWITCH_KEY_PREFIX` (never the snapshot key).
 */
export function switchKey(sessionID) {
  return `${SWITCH_KEY_PREFIX}${sessionID}`;
}

/**
 * Parse a `/vcc-compaction` invocation.
 * @param text - raw invocation prompt text.
 * @returns `{ action: "on" | "off" | "query" }`, or `{ error }` with usage text.
 */
export function parseSwitchArgs(text) {
  const raw = String(text ?? "").replace(/^\s*\/vcc-compaction\b/iu, "").trim().toLowerCase();
  if (raw === "") return { action: "query" };
  if (raw === "on") return { action: "on" };
  if (raw === "off") return { action: "off" };
  return { error: "usage: /vcc-compaction [on|off] (bare reports state)" };
}

/**
 * Explicit compaction-switch value stored for one session: true/false for a
 * well-formed `{ enabled }` envelope, undefined when absent/empty/malformed/
 * unreadable (fail-soft, same degradation rules as `classifySwitchStore`).
 * @param stored - raw `ctx.storage.get` value (or the read-failure sentinel).
 * @returns explicit `enabled` value, or undefined when there is none.
 */
export function explicitSwitchState(stored) {
  if (stored === undefined || stored === null || typeof stored !== "object") return undefined;
  if (stored.__vccReadFailed === true) return undefined;
  if (stored.enabled === true) return true;
  if (stored.enabled === false) return false;
  return undefined;
}

/**
 * Resolve the effective compaction switch from a session's own stored switch
 * followed by its ancestors' stored switches (nearest parent first).
 *
 * - The first explicit key decides: own `/vcc-compaction on|off` wins, else
 *   the nearest explicit ancestor (subagent children have no command surface
 *   to set their own key, so a parent's off must reach them).
 * - No explicit key anywhere defaults ON.
 * - A failed read (sentinel) fails open to ON, same rule as an unreadable
 *   own switch: an unreadable chain never silently disables compaction.
 * @param localStored - raw own switch storage value (or undefined).
 * @param ancestorStored - raw ancestor switch values, nearest parent first
 * (or undefined/non-array; treated as no ancestors).
 * @returns effective enabled state (boolean; always true unless explicit off).
 */
export function resolveSwitchInheritance(localStored, ancestorStored) {
  const candidates = [localStored, ...(Array.isArray(ancestorStored) ? ancestorStored : [])];
  for (const stored of candidates) {
    if (stored !== null && typeof stored === "object" && stored.__vccReadFailed === true) return true;
    const state = explicitSwitchState(stored);
    if (state !== undefined) return state;
  }
  return true;
}

/**
 * Classify a switch-key storage read for command/hook wiring.
 * @param stored - raw `ctx.storage.get` value (or the read-failure sentinel).
 * @returns `{ status: "failed" }`, or `{ status: "ready", enabled }`
 * (absent/empty/garbage reads resolve enabled=true: the switch defaults
 * ON and every failure path keeps current behavior).
 */
export function classifySwitchStore(stored) {
  if (stored !== undefined && stored !== null && stored.__vccReadFailed === true) return { status: "failed" };
  return { status: "ready", enabled: explicitSwitchState(stored) !== false };
}

/**
 * Per-session cut history: one entry per installed compaction outcome.
 * Stored under `CUT_HISTORY_KEY_PREFIX + sessionID` as
 * `{ version, cuts: [...], totals: { cuts, inputTokens, outputTokens } }`
 * (`cuts` newest-first and bounded; `totals` cumulative across the whole
 * session so trimming old entries never loses the session tally). It is a
 * separate key from the snapshot envelope (mirroring `SWITCH_KEY_PREFIX`),
 * so history works before any snapshot exists and never changes the
 * snapshot shape. Absent/empty/garbage reads mean "no recorded cuts"
 * (fail-soft, like every other store reader).
 */
export const CUT_HISTORY_VERSION = 2;

/** Storage key prefix; full key is `${CUT_HISTORY_KEY_PREFIX}${sessionID}`. */
export const CUT_HISTORY_KEY_PREFIX = "vcc-cuts/";

/** Max retained cut entries per session (newest-first; oldest drops). */
export const CUT_HISTORY_MAX_ENTRIES = 10;

/** Max cut entries rendered by `/vcc-status` (newest-first). */
export const CUT_HISTORY_STATUS_ENTRIES = 3;

/**
 * Full storage key for a session's cut history.
 * @param sessionID - session id.
 * @returns key under `CUT_HISTORY_KEY_PREFIX` (never the snapshot key).
 */
export function cutHistoryKey(sessionID) {
  return `${CUT_HISTORY_KEY_PREFIX}${sessionID}`;
}

/** Finite non-negative number, or undefined for garbage. */
function finiteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Filter stored cuts to object entries (the one cut-list reader rule). */
function cutEntries(cuts) {
  return Array.isArray(cuts) ? cuts.filter((cut) => cut !== null && typeof cut === "object") : [];
}

/**
 * Token contribution of one cut to the cumulative session tally: a positive
 * pre-cut estimate and a non-negative post-cut estimate, else undefined
 * (legacy or malformed entries count as cuts but add nothing to the sums).
 * @param cut - cut-entry object.
 * @returns `{ inputTokens, outputTokens }`, or undefined.
 */
function tallyContribution(cut) {
  const input = finiteNonNegative(cut?.inputTokens);
  const output = finiteNonNegative(cut?.tokens);
  if (input === undefined || input <= 0 || output === undefined) return undefined;
  return { inputTokens: input, outputTokens: output };
}

/**
 * Sum the session tally from whatever cuts are present (fallback for legacy
 * envelopes without `totals`, and for malformed totals).
 * @param cuts - already-filtered cut-entry objects.
 * @returns `{ cuts, inputTokens, outputTokens }`.
 */
function sumCutTotals(cuts) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const cut of cuts) {
    const contribution = tallyContribution(cut);
    if (contribution === undefined) continue;
    inputTokens += contribution.inputTokens;
    outputTokens += contribution.outputTokens;
  }
  return { cuts: cuts.length, inputTokens, outputTokens };
}

/**
 * Normalize a stored cumulative tally, falling back to summing the retained
 * cuts when the envelope has no usable totals. The retained list can never
 * outnumber the cumulative count, so clamp up on malformed input.
 * @param cuts - already-filtered cut-entry objects.
 * @param totals - stored `totals` value (or anything foreign).
 * @returns normalized `{ cuts, inputTokens, outputTokens }`.
 */
function normalizeCutTotals(cuts, totals) {
  const derived = sumCutTotals(cuts);
  const stored = totals !== null && typeof totals === "object" ? totals : undefined;
  const count = stored ? finiteNonNegative(stored.cuts) : undefined;
  const inputTokens = stored ? finiteNonNegative(stored.inputTokens) : undefined;
  const outputTokens = stored ? finiteNonNegative(stored.outputTokens) : undefined;
  if (count !== undefined && inputTokens !== undefined && outputTokens !== undefined) {
    return { cuts: Math.max(Math.floor(count), derived.cuts), inputTokens, outputTokens };
  }
  return derived;
}

/**
 * Percentage saved from pre-cut tokens to post-cut tokens, clamped to
 * `[0, 100]`. Undefined when the pre-cut estimate is unavailable (legacy
 * entries, empty prefix, malformed data); a non-shrinking cut reads 0.
 * @param inputTokens - pre-cut token estimate.
 * @param outputTokens - post-cut token estimate.
 * @returns percent in `[0, 100]`, or undefined.
 */
function savedPercent(inputTokens, outputTokens) {
  const input = finiteNonNegative(inputTokens);
  const output = finiteNonNegative(outputTokens);
  if (input === undefined || output === undefined || input <= 0) return undefined;
  const percent = ((input - output) / input) * 100;
  if (!Number.isFinite(percent)) return undefined;
  return Math.min(100, Math.max(0, percent));
}

/**
 * Fold one installed compaction outcome into the stored cut history.
 * Pure; malformed previous history folds from empty (fail-soft, like
 * every other store fold). Entry fields degrade individually, so a
 * stats-less foreign outcome still records its keepID and timestamp.
 * @param previous - stored history value (or undefined on first cut).
 * @param entry - `{ at, keepID, rev, configHash, inputMessages, inputTokens, tailTokens, tokens, entries, capped, keptErrorWhole }`
 *   plus optional non-negative integer body-loss telemetry fields
 *   (`excerptedToolResults`, `elidedToolRows`, `elidedRows`, `toolResults`,
 *   `agedResultHandlesInCheckpoint`), omitted from stored cuts when invalid.
 * @returns `{ history, changed }`: changed is always true (every cut appends).
 */
export function recordCutHistory(previous, entry) {
  const stored = previous !== null && typeof previous === "object" ? previous : undefined;
  const kept = cutEntries(stored?.cuts);
  const source = entry !== null && typeof entry === "object" ? entry : {};
  const numberOr = (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  const textOr = (value, fallback) => (typeof value === "string" && value !== "" ? value : fallback);
  const cut = {
    at: numberOr(source.at, 0),
    keepID: textOr(source.keepID, "(none)"),
    rev: textOr(source.rev, "?"),
    configHash: textOr(source.configHash, "?"),
    inputMessages: numberOr(source.inputMessages, -1),
    inputTokens: numberOr(source.inputTokens, -1),
    tailTokens: numberOr(source.tailTokens, -1),
    tokens: numberOr(source.tokens, -1),
    entries: numberOr(source.entries, -1),
    capped: source.capped === true,
    keptErrorWhole: numberOr(source.keptErrorWhole, 0),
  };
  for (const key of ["excerptedToolResults", "elidedToolRows", "elidedRows", "toolResults", "agedResultHandlesInCheckpoint"]) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      cut[key] = Math.floor(value);
    }
  }
  const cuts = [cut, ...kept].slice(0, CUT_HISTORY_MAX_ENTRIES);
  const previousTotals = normalizeCutTotals(kept, stored?.totals);
  const contribution = tallyContribution(cut);
  const totals = {
    cuts: previousTotals.cuts + 1,
    inputTokens: previousTotals.inputTokens + (contribution === undefined ? 0 : contribution.inputTokens),
    outputTokens: previousTotals.outputTokens + (contribution === undefined ? 0 : contribution.outputTokens),
  };
  return { history: { version: CUT_HISTORY_VERSION, cuts, totals }, changed: true };
}

/**
 * Classify a cut-history storage read for command wiring.
 * Never emits null: a failed read is `{ status: "failed" }`, and null at
 * the format layer (`formatCutHistoryLines`) means failed — never pass
 * raw storage straight to format.
 * @param stored - raw `ctx.storage.get` value (or the read-failure sentinel).
 * @returns `{ status: "failed" }`, or `{ status: "ready", cuts, totals }`
 * (newest-first array, empty when nothing is recorded yet; normalized
 * cumulative session tally).
 */
export function classifyCutHistory(stored) {
  if (stored !== undefined && stored !== null && stored.__vccReadFailed === true) return { status: "failed" };
  const envelope = stored !== null && typeof stored === "object" ? stored : undefined;
  const cuts = cutEntries(envelope?.cuts);
  return { status: "ready", cuts, totals: normalizeCutTotals(cuts, envelope?.totals) };
}

/**
 * Render an age fragment (`Ns ago` / `Nm ago` / `(unknown age)`).
 * Pure; shared by the snapshot and cut-history status lines so the two
 * never drift. Callers decide what counts as a known timestamp.
 * @param at - epoch ms (or anything foreign).
 * @param now - current epoch ms (for age computation; caller supplies).
 * @returns age text.
 */
export function formatAge(at, now) {
  if (typeof at === "number" && Number.isFinite(at) && typeof now === "number" && Number.isFinite(now)) {
    const seconds = Math.max(0, Math.floor((now - at) / 1000));
    return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
  }
  return "(unknown age)";
}

/**
 * Compute per-cut body-loss telemetry (wrapper-only, deterministic, LLM-free).
 * Numeric compile-stat fields degrade individually to `-1` when unavailable;
 * `agedResultHandlesInCheckpoint` is `-1` unless both `checkpoint` is a string
 * and `cleanedMessages` is an array. Counts distinct `result N` seq refs in the
 * checkpoint (paren or bracket `(result N)` / `[result N]` and
 * `(seq S -> result N)` forms — never bare prose) whose snapshot tool-result
 * part is already aged (`aged: true` or `result: null`). Never throws.
 * @param checkpoint - compiled checkpoint text.
 * @param stats - `compileCompaction` outcome `stats` (`toolResults`, `elidedToolRows`, `elidedRows`).
 * @param excerptedToolResults - `compileCompaction` outcome `excerptedToolResults`.
 * @param cleanedMessages - retained snapshot `messages` array (with `vccSeq` and aged tool parts).
 * @returns `{ excerptedToolResults, elidedToolRows, elidedRows, toolResults, agedResultHandlesInCheckpoint }`.
 */
export function computeCutBodyTelemetry(checkpoint, stats, excerptedToolResults, cleanedMessages) {
  try {
    const nonNeg = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : -1);
    const s = stats !== null && typeof stats === "object" ? stats : {};
    const excerpted = nonNeg(excerptedToolResults);
    const toolResults = nonNeg(s.toolResults);
    const elidedToolRows = nonNeg(s.elidedToolRows);
    const elidedRows = nonNeg(s.elidedRows);
    let agedResultHandlesInCheckpoint = -1;
    if (typeof checkpoint === "string" && Array.isArray(cleanedMessages)) {
      const agedSeqs = new Set();
      for (const m of cleanedMessages) {
        if (m === null || typeof m !== "object" || !Number.isSafeInteger(m.vccSeq) || !Array.isArray(m.content)) continue;
        const hasAgedResult = m.content.some(
          (p) => p !== null && typeof p === "object" && p.type === "tool-result" && (p.aged === true || p.result === null),
        );
        if (hasAgedResult) agedSeqs.add(m.vccSeq);
      }
      const found = new Set();
      const re = /[([]\s*(?:seq\s+\d+\s*->\s*)?result\s+(\d+)\s*[)\]]/gu;
      let match = re.exec(checkpoint);
      while (match !== null) {
        const n = Number(match[1]);
        if (Number.isSafeInteger(n) && agedSeqs.has(n)) found.add(n);
        match = re.exec(checkpoint);
      }
      agedResultHandlesInCheckpoint = found.size;
    }
    return { excerptedToolResults: excerpted, elidedToolRows, elidedRows, toolResults, agedResultHandlesInCheckpoint };
  } catch {
    return { excerptedToolResults: -1, elidedToolRows: -1, elidedRows: -1, toolResults: -1, agedResultHandlesInCheckpoint: -1 };
  }
}

/**
 * Render cut-history lines for `/vcc-status` (newest-first, bounded to
 * `CUT_HISTORY_STATUS_ENTRIES`). Pure; never throws on malformed entries
 * (non-objects are filtered for hand-written shapes; fields degrade at
 * record time).
 * @param cuts - `classifyCutHistory` outcome's `cuts` (or anything foreign);
 * null renders a read-failed line so a failed read never looks like
 * "no cuts yet". Omitted keeps the historical shape byte-identical.
 * @param now - current epoch ms (for age computation).
 * @param totals - optional cumulative session tally (`classifyCutHistory`
 * outcome's `totals`); omitted derives from `cuts` (legacy callers).
 * @returns status lines: one header plus one line per rendered cut.
 */
export function formatCutHistoryLines(cuts, now, totals) {
  if (cuts === null) return ["cuts: read failed, try again in a moment"];
  const list = cutEntries(cuts);
  if (list.length === 0) return ["cuts: none recorded yet"];
  const summary = normalizeCutTotals(list, totals);
  const sessionPercent = savedPercent(summary.inputTokens, summary.outputTokens);
  const roundedSessionPercent = sessionPercent === undefined
    ? undefined
    : (summary.outputTokens > 0 ? Math.min(99, Math.round(sessionPercent)) : Math.round(sessionPercent));
  const header = sessionPercent === undefined
    ? `cuts: ${summary.cuts} recorded`
    : `cuts: ${summary.cuts} recorded, ${roundedSessionPercent}% saved this session`;
  const lines = [header];
  for (const cut of list.slice(0, CUT_HISTORY_STATUS_ENTRIES)) {
    const age = cut.at > 0 ? formatAge(cut.at, now) : "(unknown age)";
    const from = typeof cut.inputMessages === "number" && cut.inputMessages >= 0 ? `${cut.inputMessages} msgs` : "? msgs";
    const to = typeof cut.entries === "number" && cut.entries >= 0 ? `${cut.entries} entries` : "? entries";
    const percent = savedPercent(cut.inputTokens, cut.tokens);
    const saved = percent === undefined ? "" : `, ${percent.toFixed(1)}% saved`;
    const tailBudget = typeof cut.tailTokens === "number" && Number.isFinite(cut.tailTokens) && cut.tailTokens >= 0 ? `, tail ${cut.tailTokens} tok` : "";
    const tail = cut.capped === true ? "capped" : "ok";
    const kept = typeof cut.keptErrorWhole === "number" && cut.keptErrorWhole > 0 ? `, kept ${cut.keptErrorWhole} error row(s) whole` : "";
    const nonNegInt = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
    const exTool = nonNegInt(cut.excerptedToolResults);
    const elTool = nonNegInt(cut.elidedToolRows);
    const agedRefs = nonNegInt(cut.agedResultHandlesInCheckpoint);
    const bodyLoss = (exTool === undefined ? "" : `, result-excerpted ${exTool}`)
      + (elTool === undefined ? "" : `, tool-elided ${elTool}`)
      + (agedRefs === undefined ? "" : `, aged refs ${agedRefs}`);
    lines.push(`cut ${age}: ${from} -> ${to}${saved}${tailBudget}, ${tail}${kept}${bodyLoss}`);
  }
  return lines;
}

/**
 * Format a `/vcc-status` reply from the stored snapshot and live config.
 * Pure (caller supplies `now`); never throws on malformed snapshots.
 * @param stored - storage value (`{ version, messages, count, lastID, writtenAt,
 *   nextSeq, nextCheckpointOrdinal, lineage }` or undefined); malformed/legacy
 *   fields degrade individually.
 * @param config - resolved plugin config from `buildConfig`.
 * @param rev - engine revision string.
 * @param now - current epoch ms (for age computation).
 * @param enabled - per-session switch state (`classifySwitchStore` outcome);
 * omitted keeps the historical shape byte-identical (no compaction line).
 * @param cuts - cut history (`classifyCutHistory` outcome's `cuts`);
 * omitted keeps the historical shape byte-identical (no cuts lines).
 * @param totals - cumulative cut-history tally (`classifyCutHistory`
 * outcome's `totals`); omitted derives from `cuts`.
 * @returns status text.
 */
export const NO_SNAPSHOT_TEXT = "no retained snapshot for this session";

/**
 * Pure recall-horizon summary derived from already-stored snapshot fields
 * (`messages[].vccSeq`, tool-result `aged` flags, and `nextSeq`/`lineage` meta):
 * no storage shape changes, no loop over `1..nextSeq` (evicted count uses
 * set-size algebra so huge `nextSeq` high-waters stay O(n log n)).
 * @param cleanedMessages - retained snapshot messages.
 * @param meta - stored snapshot envelope (`nextSeq`, `lineage` when present).
 * @returns `{ durable, oldestSeq, nextSeq, retainedMessages, fullToolResults, agedToolResults, evictedSeqs, partial, reasons }`.
 */
export function snapshotHorizonSummary(cleanedMessages, meta) {
  const list = Array.isArray(cleanedMessages) ? cleanedMessages : [];
  const seqs = new Set();
  let maxSeq = 0;
  for (const message of list) {
    if (message !== null && typeof message === "object" && Number.isSafeInteger(message.vccSeq) && message.vccSeq > 0) {
      seqs.add(message.vccSeq);
      if (message.vccSeq > maxSeq) maxSeq = message.vccSeq;
    }
  }
  const metaNext = meta !== null && typeof meta === "object" ? meta.nextSeq : undefined;
  const nextSeq = Math.max(1, maxSeq + 1, Number.isSafeInteger(metaNext) && metaNext > 0 ? metaNext : 1);
  const durable = seqs.size > 0 && !snapshotIsLegacy(list);
  let oldestSeq;
  for (const seq of seqs) {
    if (oldestSeq === undefined || seq < oldestSeq) oldestSeq = seq;
  }
  let fullToolResults = 0;
  let agedToolResults = 0;
  for (const message of list) {
    if (message === null || typeof message !== "object" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part === null || typeof part !== "object" || part.type !== "tool-result") continue;
      if (part.aged === true) agedToolResults += 1;
      else if (part.result !== null && part.result !== undefined) fullToolResults += 1;
    }
  }
  const evictedSeqs = durable ? Math.max(0, (nextSeq - 1) - seqs.size) : 0;
  const lineage = meta !== null && typeof meta === "object" && meta.lineage !== null && typeof meta.lineage === "object"
    ? meta.lineage
    : undefined;
  const reasons = [];
  if (evictedSeqs > 0) reasons.push(`${evictedSeqs} evicted seq(s) outside snapshot`);
  if (agedToolResults > 0) reasons.push(`${agedToolResults} aged tool payload(s)`);
  if (lineage?.kind === "quarantined" || lineage?.kind === "untrusted") reasons.push("inherited unverified lineage");
  if (lineage?.numberedRecall === false) reasons.push("numbered recall disabled");
  if (!durable) reasons.push(list.length === 0 ? "empty snapshot (no seqs yet)" : "legacy/unnumbered snapshot");
  return {
    durable,
    oldestSeq: durable ? oldestSeq : undefined,
    nextSeq,
    retainedMessages: list.length,
    fullToolResults,
    agedToolResults,
    evictedSeqs,
    partial: reasons.length > 0,
    reasons,
  };
}

export function formatStatusText(stored, config, rev, now, enabled, cuts, totals) {
  const lines = [`**/vcc-status** — opencode-vcc-compaction (engine ${rev})`];
  const cfg = config !== null && typeof config === "object" ? config : {};
  const maxTokens = typeof cfg.maxTokens === "number" ? cfg.maxTokens : "?";
  const keepMessages = typeof cfg.keepMessages === "number" ? cfg.keepMessages : "?";
  const reasoning = cfg.includeReasoning === true ? "on" : "off";
  const hide = Array.isArray(cfg.hideTools) ? cfg.hideTools.length : 0;
  const noise = Array.isArray(cfg.noisePatterns) ? cfg.noisePatterns.length : "?";
  const tailProtect = typeof cfg.protectedTailEntries === "number" ? cfg.protectedTailEntries : "?";
  lines.push(`config: maxTokens=${maxTokens} keepMessages=${keepMessages} reasoning=${reasoning} hideTools=${hide} noisePatterns=${noise} tailProtect=${tailProtect}`);
  if (enabled === true) lines.push("compaction: on (deterministic checkpoint at fire)");
  if (enabled === false) lines.push("compaction: off for this session (hook abstains; host native fallback)");
  if (cuts !== undefined) lines.push(...formatCutHistoryLines(cuts, now, totals));
  const snap = stored !== null && typeof stored === "object" ? stored : undefined;
  const messages = Array.isArray(snap?.messages) ? snap.messages : undefined;
  if (messages === undefined) {
    lines.push("snapshot: none yet (recall/search will stay silent until the first context event lands)");
    return lines.join("\n");
  }
  const count = typeof snap.count === "number" ? snap.count : messages.length;
  const version = typeof snap.version === "number" ? snap.version : "?";
  const lastID = typeof snap.lastID === "string" && snap.lastID !== "" ? snap.lastID : "(none)";
  const age = formatAge(snap?.writtenAt, now);
  lines.push(`snapshot: v${version}, ${count} message(s), lastID=${lastID}, written ${age}`);
  const horizon = snapshotHorizonSummary(messages, snap);
  lines.push(
    `recall horizon: oldestSeq=${horizon.oldestSeq ?? "n/a"} nextSeq=${horizon.nextSeq} retainedMessages=${horizon.retainedMessages} fullToolResults=${horizon.fullToolResults} agedToolResults=${horizon.agedToolResults} evictedSeqs=${horizon.evictedSeqs} coverage=${horizon.partial ? "partial" : "full"} (${horizon.partial ? horizon.reasons.join("; ") : "all assigned seqs retained and no aged tool payloads"})`,
  );
  const lineage = snap?.lineage !== null && typeof snap?.lineage === "object" ? snap.lineage : undefined;
  if (lineage?.kind === "seeded") {
    lines.push(lineage.numberedRecall === false
      ? "lineage: inherited from parent snapshot (numbered recall disabled)"
      : "lineage: inherited from parent snapshot (seqs preserved)");
  }
  if (lineage?.kind === "quarantined") {
    lines.push(lineage.numberedRecall === false
      ? "lineage: inherited without parent snapshot (numbered recall disabled)"
      : `lineage: inherited without parent snapshot (old pointers expire; new seqs start at ${lineage.baseSeq})`);
  }
  if (lineage?.kind === "untrusted") {
    lines.push("lineage: inherited checkpoint without a trusted parent snapshot (not seeded)");
  }
  return lines.join("\n");
}

/**
 * Classify an existing snapshot for the writer's merge decision. Unlike the
 * fail-soft command reader, this distinguishes genuine absence from malformed
 * or failed existing storage: only absence authorizes initialization from the
 * current window; a failed/malformed existing value must block replacement.
 * @param stored - raw storage value (or the read-failure sentinel).
 * @returns `{ status: "absent" }`, `{ status: "failed" }`, or `{ status: "ready", messages }`.
 */
export function classifySnapshotMergeSource(stored) {
  if (stored !== undefined && stored !== null && stored.__vccReadFailed === true) return { status: "failed" };
  if (stored === undefined || stored === null) return { status: "absent" };
  if (typeof stored !== "object" || !Array.isArray(stored.messages)) return { status: "failed" };
  return { status: "ready", messages: stored.messages };
}

/**
 * Classify a storage read for command wiring: one shared outcome for all
 * vcc- commands so read-failure vs empty vs ready never diverge per command.
 * @param stored - raw `ctx.storage.get` value (or the read-failure sentinel).
 * @returns `{ status: "failed" }`, `{ status: "empty" }`, or `{ status: "ready", messages }`.
 */
export function classifySnapshotStore(stored) {
  if (stored !== undefined && stored !== null && stored.__vccReadFailed === true) return { status: "failed" };
  const envelope = stored !== null && typeof stored === "object" ? stored : undefined;
  const messages = envelope?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return { status: "empty" };
  return { status: "ready", messages, stored: envelope };
}

/**
 * Format a `/vcc-recall` agent reply (header + recalled text).
 * @param type - reference type (`seq`, `result`, `checkpoint`).
 * @param id - reference text.
 * @param recalled - `recallSession` output.
 * @returns reply text.
 */
export function formatRecallReply(type, id, recalled) {
  const label = `**/vcc-recall ${type} ${id}** (${recalled.seqs.length} event(s), ${recalled.tokens} tokens${recalled.missing > 0 ? `, ${recalled.missing} missing` : ""}${recalled.truncated ? ", budget-truncated" : ""})`;
  return `${label}\n\n${recalled.text}`;
}

/**
 * Format a `/vcc-search` agent reply (header + search text).
 * @param pattern - raw search pattern.
 * @param found - `searchSession` output.
 * @returns reply text.
 */
export function formatSearchReply(pattern, found, horizon) {
  const base = `**/vcc-search ${pattern}** (${found.totalMatches} matching event(s))\n\n${found.text}`;
  if (horizon === null || typeof horizon !== "object" || horizon.partial !== true) return base;
  const why = Array.isArray(horizon.reasons) && horizon.reasons.length > 0 ? `: ${horizon.reasons.join("; ")}` : "";
  return `${base}\n\n[search scope: retained snapshot only — horizon partial${why}; older evicted or aged tool-body content is outside snapshot retention]`;
}

/**
 * Decide whether a snapshot write is needed (growth guard).
 * @param previous - `{ version, count, lastID, messages? }` from the last write (or undefined).
 * @param next - candidate snapshot meta plus retained messages.
 * @returns true when first-write, version-bumped, grown, or content changed.
 */
export function snapshotNeedsWrite(previous, next) {
  if (previous === null || previous === undefined) return true;
  if ((previous.version ?? SNAPSHOT_VERSION) !== next.version) return true;
  if (Array.isArray(previous.messages) && Array.isArray(next.messages)) {
    // Hot cache entries carry the full retained payload. Compare it exactly:
    // count/lastID cannot see an id-less append that evicts an older id-less
    // row at the cap. JSON is sufficient because these are cleaned JSON
    // values, and a benign key-order difference only costs an extra write.
    return JSON.stringify(previous.messages) !== JSON.stringify(next.messages);
  }
  if (next.count !== previous.count) return true;
  return next.lastID !== previous.lastID;
}

// Tripwire for the O(n²) write-amplification watch: one full-envelope
// rewrite per turn, so warn when a single write exceeds ~1MB. Real
// sessions run ~5KB/message (tool-result JSON + reasoning), far above
// the 160B/message synthetic fillers the original thresholds assumed.
export const MAX_SNAPSHOT_WRITE_BYTES = 1000000;

/**
 * Estimate the serialized size of a snapshot envelope.
 * Unserializable input measures 0 (never trips; the write path
 * warn-and-continues exactly like every other snapshot failure).
 * @param envelope - the snapshot value about to be written.
 * @returns JSON length in chars, or 0 when unserializable.
 */
export function snapshotWriteBytes(envelope) {
  try {
    const text = JSON.stringify(envelope);
    return typeof text === "string" ? text.length : 0;
  } catch {
    return 0;
  }
}

export const WATCH_STATS_VERSION = 1;

/** Storage key prefix; full key is `${WATCH_STATS_KEY_PREFIX}${sessionID}`. */
export const WATCH_STATS_KEY_PREFIX = "vcc-stats/";

/**
 * Fold one snapshot write into the O(n²) watch stats.
 * Pure; malformed previous stats fold from zero (fail-soft, like every
 * snapshot read path). Kept in a separate kv key so the snapshot envelope
 * (and its recall/search/RPC readers) never changes shape.
 * @param previous - stored stats value (or undefined on first write).
 * @param writeBytes - serialized bytes of the write being recorded.
 * @param now - current epoch ms.
 * @returns `{ stats, changed }`: changed when a new max landed or the
 * tripwire fired — the only cases the caller persists.
 */
export function updateWatchStats(previous, writeBytes, now) {
  const prev = previous !== null && typeof previous === "object" ? previous : {};
  const prevMax = typeof prev.maxWriteBytes === "number" && prev.maxWriteBytes > 0 ? prev.maxWriteBytes : 0;
  const prevTrips = typeof prev.tripCount === "number" && prev.tripCount > 0 ? Math.floor(prev.tripCount) : 0;
  const prevTripAt = typeof prev.lastTripwireAt === "number" ? prev.lastTripwireAt : null;
  const prevMaxAt = typeof prev.maxAt === "number" ? prev.maxAt : null;
  const bytes = typeof writeBytes === "number" && writeBytes > 0 ? writeBytes : 0;
  const tripped = bytes > MAX_SNAPSHOT_WRITE_BYTES;
  const newMax = bytes > prevMax;
  return {
    stats: {
      version: WATCH_STATS_VERSION,
      maxWriteBytes: newMax ? bytes : prevMax,
      maxAt: newMax ? now : prevMaxAt,
      tripCount: prevTrips + (tripped ? 1 : 0),
      lastTripwireAt: tripped ? now : prevTripAt,
    },
    changed: newMax || tripped,
  };
}

/**
 * Map one cleaned part to a recall block.
 * @param part - cleaned part.
 * @returns recall block, or null to drop.
 */
function recallBlock(part) {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text ?? "" };
    case "reasoning":
      return { type: "reasoning", text: part.text ?? "" };
    case "tool-call": {
      return { type: "tool-call", name: part.name ?? "unknown", arguments: stringifyToolInput(part.input) };
    }
    case "tool-result": {
      if (part.aged === true) {
        return { type: "tool-result", content: [{ type: "text", text: "[payload aged out: original tool result is no longer retained]" }] };
      }
      const result = part.result;
      if (result !== null && typeof result === "object" && result.type === "content" && Array.isArray(result.value)) {
        const content = [];
        for (const block of result.value) {
          if (block === null || block === undefined) continue;
          if (block.type === "text") content.push({ type: "text", text: block.text ?? "" });
          else if (block.type === "file") {
            content.push({
              type: "text",
              text: `[file ${block.name ?? block.uri ?? "attachment"}]`,
            });
          } else content.push({ type: String(block.type) });
        }
        return { type: "tool-result", content };
      }
      return { type: "tool-result", content: [{ type: "text", text: projectResultValue(result) }] };
    }
    case "media": {
      return { type: mediaLabel(part) };
    }
    case "compaction":
      return { type: "text", text: part.text ?? "" };
    default:
      return { type: String(part.type) };
  }
}

/**
 * Project one cleaned message to a recall message (`deriveEventMessage`
 * output): `{ role, content }` with recall blocks.
 * @param cleaned - cleaned message.
 * @returns recall message.
 */
export function snapshotMessageToRecall(cleaned) {
  const content = Array.isArray(cleaned?.content) ? cleaned.content : [];
  if (cleaned?.role === "assistant" && content.length === 1 && content[0]?.type === "compaction") {
    return { role: "user", content: [{ type: "text", text: content[0].text ?? "" }] };
  }
  const blocks = [];
  for (const part of content) {
    if (part === null || part === undefined || typeof part.type !== "string") continue;
    const block = recallBlock(part);
    if (block !== null) blocks.push(block);
  }
  return { role: cleaned?.role ?? "user", content: blocks };
}

/**
 * Whether a stored snapshot predates durable seqs (v1 or hand-written):
 * any sequenced event missing means old positional pointers cannot be
 * trusted. Search stays available; recall must fail closed (see
 * `resolveRecallSelections`).
 */
function snapshotIsLegacy(cleanedMessages) {
  const list = Array.isArray(cleanedMessages) ? cleanedMessages : [];
  return list.some((message) => message !== null && typeof message === "object" && Array.isArray(message.content)
    && !(Number.isSafeInteger(message.vccSeq) && message.vccSeq > 0));
}

/**
 * Build the session-shaped event list from cleaned messages. Durable
 * `vccSeq` values (assigned by `retainSnapshotMessages`) are the event seqs;
 * unsequenced legacy messages fall back to positional numbering for search
 * display only (recall rejects them — see `resolveRecallSelections`).
 * Node filtering still goes through `toNode` (same skip rules as
 * checkpoints); payloads stay lossless cleaned raw.
 * @param cleanedMessages - snapshot `messages`.
 * @returns event array with `seq`, `type`, `data`.
 */
export function toSnapshotEvents(cleanedMessages) {
  const list = Array.isArray(cleanedMessages) ? cleanedMessages : [];
  const events = [];
  let positional = 0;
  for (const cleaned of list) {
    if (cleaned === null || cleaned === undefined || !Array.isArray(cleaned.content)) continue;
    const durable = Number.isSafeInteger(cleaned.vccSeq) && cleaned.vccSeq > 0 ? cleaned.vccSeq : positional + 1;
    const node = toNode(cleaned, durable);
    if (node === null) continue;
    positional += 1;
    const isCheckpoint =
      node.message?.role === "user" &&
      node.message?.source?.kind === "compact-checkpoint";
    const type = isCheckpoint
      ? "user/message"
      : cleaned.role === "user"
        ? "user/message"
        : cleaned.role === "tool"
          ? "tool/result"
          : "assistant/message";
    events.push({
      seq: durable,
      type,
      data: {
        message: cleaned,
        ...(isCheckpoint ? { source: { kind: "compact-checkpoint", ...(Number.isSafeInteger(cleaned.vccCheckpointOrdinal) ? { checkpointOrdinal: cleaned.vccCheckpointOrdinal } : {}) } } : {}),
      },
    });
  }
  return events;
}

/**
 * Make the session-shaped value `recall.mjs` / `search.mjs` read through
 * `session-compat` (`snapshotEvents` + `eventAt` + `deriveEventMessage`).
 * @param cleanedMessages - snapshot `messages`.
 * @returns session-shaped value.
 */
export function makeSnapshotSession(cleanedMessages, meta) {
  const events = toSnapshotEvents(cleanedMessages);
  const frozen = Object.freeze(events.slice());
  const bySeq = new Map(frozen.map((event) => [event.seq, event]));
  const list = Array.isArray(cleanedMessages) ? cleanedMessages : [];
  let highWater = 1;
  for (const message of list) {
    if (message !== null && typeof message === "object"
      && Number.isSafeInteger(message.vccSeq) && message.vccSeq >= highWater) {
      highWater = message.vccSeq + 1;
    }
  }
  const metaNext = meta !== null && typeof meta === "object" ? meta.nextSeq : undefined;
  if (Number.isSafeInteger(metaNext) && metaNext > highWater) highWater = metaNext;
  const legacy = snapshotIsLegacy(list);
  return {
    snapshotEvents() {
      return frozen;
    },
    eventAt(seq) {
      return bySeq.get(seq) ?? undefined;
    },
    get events() {
      return frozen;
    },
    deriveEventMessage(event) {
      const cleaned = event?.data?.message;
      if (cleaned === null || cleaned === undefined) return null;
      return snapshotMessageToRecall(cleaned);
    },
    get legacy() {
      return legacy;
    },
    get nextSeq() {
      return highWater;
    },
  };
}

const RECALL_WINDOW_QUERY_MAX_CHARS = 500;
const RECALL_WINDOW_CONTEXT_CHARS = 240;
const RECALL_WINDOW_CONTEXT_MAX_CHARS = 4000;
export const RECALL_TRUNCATE_MARK = "...(truncated from recall budget)";
const SEARCH_WINDOW_LINE_CHARS = 800;
const SEARCH_WINDOW_BEFORE_CHARS = 200;
const SEARCH_WINDOW_SLICE_CHARS = 700;
const MAX_CONTEXT_LINES = 10;
const MAX_CONTEXT_LINES_PER_HIT = 30;

function isLowSurrogateCode(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogateCode(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function snapWindowStart(text, index) {
  const clamped = Math.max(0, Math.min(text.length, index));
  return clamped > 0 && clamped < text.length && isLowSurrogateCode(text.charCodeAt(clamped)) ? clamped + 1 : clamped;
}

function snapWindowEnd(text, index) {
  const clamped = Math.max(0, Math.min(text.length, index));
  return clamped > 0 && clamped < text.length && isHighSurrogateCode(text.charCodeAt(clamped - 1)) ? clamped - 1 : clamped;
}

/** Render one non-matching neighbor line under the shared sanitize/long-line window rules. */
function renderSearchContextLine(raw) {
  const clean = sanitize(raw);
  if (clean.length <= SEARCH_WINDOW_LINE_CHARS) return clean;
  const end = snapWindowEnd(clean, Math.min(clean.length, SEARCH_WINDOW_SLICE_CHARS));
  return `${clean.slice(0, end)}${end < clean.length ? "…" : ""} [chars 0-${end} of ${clean.length}]`;
}

// Escape a literal query before compiling a `g`-flag regex so seeking a literal
// substring never executes regex metacharacters (no ReDoS surface).
function escapeLiteralRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Recall full original content for parsed selections from a snapshot.
 * Thin wrapper over `recallSession` so commands need no DSH imports.
 * Default calls (no `options`) run verbatim `recallSession` unchanged.
 * Optional `options: { query?, offset?, contextChars? }` returns bounded windows of each
 * selected message's projected text (offsets are 0-based UTF-16 code units
 * into that projected text, excluding the `[seq N: role]` header). `query`
 * seeks a case-insensitive LITERAL substring at or after `offset` and by default
 * slices forward from up to 240 chars before the match (long forward paging slice);
 * with `contextChars` (0-4000, requires `query`) it emits a tight symmetric window
 * around each match instead. Exact `[window: seq N chars A-B of L]`
 * notes (and next offsets) are appended so budget cuts never skip silently.
 * @param cleanedMessages - snapshot `messages`.
 * @param selections - parsed inclusive ranges.
 * @param maxRecallTokens - total budget (defaults to engine default).
 * @param meta - snapshot metadata.
 * @param [options] - optional `{ query?: string, offset?: number, contextChars?: number }`.
 * @returns `recallSession` output (plus window notes when windowed).
 */
export function recallFromSnapshot(cleanedMessages, selections, maxRecallTokens = DEFAULT_MAX_RECALL_TOKENS, meta, options) {
  const budget = typeof maxRecallTokens === "number" && Number.isFinite(maxRecallTokens) && maxRecallTokens > 0
    ? maxRecallTokens
    : DEFAULT_MAX_RECALL_TOKENS;
  const session = makeSnapshotSession(cleanedMessages, meta);
  const hasWindow = options !== null && typeof options === "object"
    && (options.query !== undefined || options.offset !== undefined || options.contextChars !== undefined);
  if (!hasWindow) {
    const out = recallSession(session, selections, { maxRecallTokens: budget });
    return rewriteExpiredRecallText(out, session.nextSeq);
  }

  const query = options.query;
  const offset = options.offset === undefined ? 0 : options.offset;
  const contextChars = options.contextChars;
  const queryValid = query === undefined
    || (typeof query === "string" && query.length > 0 && query.length <= RECALL_WINDOW_QUERY_MAX_CHARS);
  const offsetValid = Number.isSafeInteger(offset) && offset >= 0;
  const contextCharsValid = contextChars === undefined
    || (query !== undefined && Number.isSafeInteger(contextChars) && contextChars >= 0 && contextChars <= RECALL_WINDOW_CONTEXT_MAX_CHARS);
  if (!queryValid || !offsetValid || !contextCharsValid) {
    const reason = !queryValid
      ? `query must be a non-empty string of at most ${RECALL_WINDOW_QUERY_MAX_CHARS} characters`
      : !offsetValid
        ? "offset must be a non-negative safe integer (UTF-16 char offset)"
        : `contextChars requires query and must be an integer from 0 to ${RECALL_WINDOW_CONTEXT_MAX_CHARS}`;
    const text = `[invalid recall window: ${reason}]`;
    return { text, entries: [], seqs: [], recalled: 0, missing: 0, skipped: 0, truncated: false, tokens: estimateEntryTokens(text) };
  }

  // Reserve a bounded slice of the budget for per-entry [window:] trailers so
  // batch windows never stack unbudgeted notes on top of full-budget bodies.
  let approxSeqs = 0;
  for (const sel of Array.isArray(selections) ? selections : []) {
    approxSeqs += Math.max(0, Number(sel?.end) - Number(sel?.start) + 1 || 0);
    if (approxSeqs >= 5000) {
      approxSeqs = 5000;
      break;
    }
  }
  const noteReserve = Math.min(2000, Math.max(96, approxSeqs * 48));
  const bodyBudget = Math.max(32, budget - noteReserve);

  const plans = new Map();
  const windowSession = {
    ...session,
    deriveEventMessage(event) {
      const message = session.deriveEventMessage(event);
      if (message === null) return null;
      const fullText = projectMessageText(message);
      const totalChars = fullText.length;
      if (offset > totalChars) {
        plans.set(event.seq, { kind: "past-end", totalChars, offset });
        return { role: message.role, content: [{ type: "text", text: `[offset ${offset} past end of message (length ${totalChars}; valid offsets 0-${totalChars})]` }] };
      }
      const sliceChars = Math.max(256, Math.min(24000, bodyBudget * 3));
      let start;
      let desiredEnd;
      let matchStart;
      let matchEnd;
      if (query !== undefined) {
        const re = new RegExp(escapeLiteralRegExp(query), "giu");
        re.lastIndex = offset;
        const m = re.exec(fullText);
        if (m === null) {
          plans.set(event.seq, { kind: "miss", totalChars, offset });
          return { role: message.role, content: [{ type: "text", text: `[query not found at or after char offset ${offset} (text length ${totalChars})]` }] };
        }
        matchStart = m.index;
        matchEnd = m.index + (m[0]?.length ?? 0);
        if (contextChars !== undefined) {
          // Reserve the match span out of sliceChars first so a small budget never
          // pushes desiredEnd before matchEnd; tighten context symmetrically around it.
          const extraBudget = Math.max(0, sliceChars - (matchEnd - matchStart));
          const leadCtx = Math.min(contextChars, Math.floor(extraBudget / 2));
          const trailCtx = Math.min(contextChars, extraBudget - leadCtx);
          start = snapWindowStart(fullText, Math.max(0, matchStart - leadCtx));
          desiredEnd = Math.min(totalChars, matchEnd + trailCtx);
        } else {
          start = snapWindowStart(fullText, Math.max(0, matchStart - RECALL_WINDOW_CONTEXT_CHARS));
          desiredEnd = Math.min(totalChars, start + sliceChars);
        }
      } else {
        start = snapWindowStart(fullText, offset);
        desiredEnd = Math.min(totalChars, start + sliceChars);
      }
      let end = desiredEnd > start ? snapWindowEnd(fullText, desiredEnd) : start;
      if (contextChars !== undefined && end <= start) {
        end = Math.min(totalChars, Math.max(matchEnd, start + 1));
      }
      plans.set(event.seq, {
        kind: "window",
        totalChars,
        start,
        end,
        header: `[seq ${event.seq}: ${message.role}]\n`,
        fullText,
        ...(matchStart !== undefined ? { matchStart, matchEnd } : {}),
      });
      return { role: message.role, content: [{ type: "text", text: fullText.slice(start, end) }] };
    },
  };
  const rawOut = recallSession(windowSession, selections, { maxRecallTokens: bodyBudget });
  const out = rewriteExpiredRecallText(rawOut, session.nextSeq);
  const notes = [];
  const entryReplacements = new Map();
  for (let index = 0; index < out.entries.length; index += 1) {
    const entry = out.entries[index];
    // recallSession's normal emitted entries carry boolean `truncated`;
    // cap/exhaustion notices and missing placeholders omit that field.
    if (typeof entry.truncated !== "boolean") continue;
    const seq = entry.seq;
    const plan = plans.get(seq);
    if (plan === undefined) continue;
    if (plan.kind === "miss") {
      notes.push(`[window: seq ${seq} query not found at or after char offset ${plan.offset} (text length ${plan.totalChars})]`);
      continue;
    }
    if (plan.kind === "past-end") {
      notes.push(`[window: seq ${seq} offset ${plan.offset} past end of message (${plan.totalChars} chars; valid offsets 0-${plan.totalChars})]`);
      continue;
    }
    // Strip the marker from the WHOLE entry first: truncateTokens trims trailing
    // `\s+` before appending it, which on a pure-whitespace cut eats the header's
    // `\n` too (`[seq N: role]...(truncated ...)` with no newline).
    const noMark = entry.truncated && entry.text.endsWith(RECALL_TRUNCATE_MARK)
      ? entry.text.slice(0, -RECALL_TRUNCATE_MARK.length)
      : entry.text;
    let emittedBody;
    if (noMark.startsWith(plan.header)) {
      emittedBody = noMark.slice(plan.header.length);
    } else if (noMark === plan.header.slice(0, -1)) {
      emittedBody = "";
    } else {
      // Budget ran out inside the header itself (batch tail): never claim a source range.
      notes.push(`[window: seq ${seq} budget exhausted before window slice content; recall seq ${seq} individually for a window]`);
      entryReplacements.set(index, `${plan.header}[budget exhausted before window slice content; recall seq ${seq} alone]`);
      continue;
    }
    if (entry.truncated && emittedBody.length === 0) {
      // Char-ceiling cut inside a leading whitespace run left zero visible source
      // characters. Account only the whitespace span explicitly (never a false
      // `chars A-B` slice range) and advance next offset to the first non-whitespace
      // character so paging always makes honest forward progress.
      let resumeOffset = plan.start;
      while (resumeOffset < plan.totalChars && /\s/u.test(plan.fullText[resumeOffset])) resumeOffset += 1;
      if (resumeOffset > plan.start) {
        const resumeCursor = contextChars !== undefined && plan.matchEnd !== undefined
          ? Math.min(plan.totalChars, Math.max(resumeOffset, plan.matchEnd))
          : resumeOffset;
        notes.push(
          `[window: seq ${seq} whitespace-only cut skipped chars ${plan.start}-${resumeOffset} of ${plan.totalChars}`
          + ` (all whitespace, 0 non-whitespace skipped); next offset=${resumeCursor}]`,
        );
        entryReplacements.set(
          index,
          `${plan.header}[budget cut inside ${resumeOffset - plan.start} leading whitespace chars (${plan.start}-${resumeOffset}); resumes at char ${resumeCursor}]`,
        );
        continue;
      }
    }
    const emittedEnd = Math.min(plan.end, plan.start + emittedBody.length);
    const nextCursor = contextChars !== undefined && plan.matchEnd !== undefined
      ? Math.min(plan.totalChars, Math.max(emittedEnd, plan.matchEnd))
      : emittedEnd;
    notes.push(
      `[window: seq ${seq} chars ${plan.start}-${emittedEnd} of ${plan.totalChars}`
      + `${plan.matchStart !== undefined ? `; query match at chars ${plan.matchStart}-${plan.matchEnd}` : ""}`
      + `${nextCursor < plan.totalChars ? `; next offset=${nextCursor}` : "; end of message reached"}]`,
    );
  }
  if (notes.length === 0) return out;
  const entries = out.entries.map((entry, index) =>
    entryReplacements.has(index) ? { ...entry, text: entryReplacements.get(index) } : entry);
  const bodyText = entries.map((entry) => entry.text).join("\n\n");
  const capNotice = notes.length > 1 ? "\n[window notes capped by token budget — narrow seq ranges or recall one seq at a time for every per-seq range]" : "";
  const fittedNotes = truncateTokens(notes.join("\n") + capNotice, noteReserve, "window notes budget");
  const text = `${bodyText}\n\n${fittedNotes.text}`;
  const tokens = entries.reduce((sum, entry) => sum + estimateEntryTokens(entry.text), 0)
    + estimateEntryTokens(fittedNotes.text);
  return {
    ...out,
    entries,
    truncated: out.truncated || fittedNotes.truncated,
    text,
    tokens,
    windows: fittedNotes.truncated ? [fittedNotes.text] : notes,
  };
}

function rewriteExpiredRecallText(out, nextSeq) {
  if (out.missing <= 0) return out;
  // Rewrite ONLY standalone placeholder entries emitted by recallSession.
  // Never split/join entry bodies on paragraph breaks: a recalled slice can
  // legitimately contain literal text `[seq K: not found in this session]`
  // that must stay byte-exact inside its [window: A-B] range.
  let changed = false;
  const entries = out.entries.map((entry) => {
    if (Number.isSafeInteger(entry.seq)
      && entry.seq < nextSeq
      && entry.text === `[seq ${entry.seq}: not found in this session]`) {
      changed = true;
      return { ...entry, text: `[seq ${entry.seq} has expired: no longer retained (bounded retention)]` };
    }
    return entry;
  });
  if (!changed) return out;
  return { ...out, entries, text: entries.map((entry) => entry.text).join("\n\n") };
}

/**
 * Read-only fork parent-snapshot fallback (#2) for `type: "seq"`.
 * Serves ONLY seqs originally inherited at fork (`lineage.seededSeqs`) that
 * were evicted from the child snapshot (strictly below child `nextSeq`, where
 * the child reports `has expired`) and remain retained in a trusted parent
 * snapshot sharing the exact numbering `namespace`. Abstains (`undefined`)
 * on beyond-high-water (`not found`) seqs so post-fork parent activity can
 * never leak into the child, on mixed missing sets containing non-seeded
 * child-only seqs, on quarantined/refused lineage (child or parent), on
 * namespace mismatch, when the parent also lost an entry, or if recall would be
 * truncated by the token budget / request cap (never partial provenance claims).
 * Never mutates
 * parent, child, or meta inputs and never backfills snapshots.
 * @param parentStored - raw parent stored snapshot envelope (or read-failure sentinel).
 * @param childMessages - child snapshot `messages`.
 * @param type - recall reference type (only `seq` supported).
 * @param id - seq spec string.
 * @param meta - child stored envelope metadata (`nextSeq`, `lineage`).
 * @param [maxRecallTokens] - optional recall token budget.
 * @returns `{ recalled, parentSeqs }` or `undefined` to abstain.
 */
export function recallFromParentSnapshot(parentStored, childMessages, type, id, meta, maxRecallTokens) {
  if (type !== "seq") return undefined;
  const lineage = meta !== null && typeof meta === "object" && meta.lineage !== null && typeof meta.lineage === "object"
    ? meta.lineage
    : undefined;
  if (lineage?.kind !== "seeded" || lineage.numberedRecall === false) return undefined;
  if (typeof lineage.namespace !== "string" || lineage.namespace === "") return undefined;
  if (!Array.isArray(lineage.seededSeqs) || lineage.seededSeqs.length === 0 || lineage.seededSeqs.length > 5000) {
    return undefined;
  }
  const seededSet = new Set();
  for (const seq of lineage.seededSeqs) {
    if (!Number.isSafeInteger(seq) || seq < 1) return undefined;
    seededSet.add(seq);
  }
  if (parentStored === null || typeof parentStored !== "object" || parentStored.__vccReadFailed === true) {
    return undefined;
  }
  if (!Array.isArray(parentStored.messages) || parentStored.messages.length === 0) return undefined;
  const parentLineage = parentStored.lineage !== null && typeof parentStored.lineage === "object" ? parentStored.lineage : undefined;
  if ((parentLineage?.kind !== "root" && parentLineage?.kind !== "seeded") || parentLineage.numberedRecall === false) {
    return undefined;
  }
  if (parentLineage.namespace !== lineage.namespace) return undefined;

  const childSession = makeSnapshotSession(childMessages, meta);
  if (childSession.legacy) return undefined;
  const idText = typeof id === "string" ? id : String(id ?? "");
  if (idText.length > MAX_RECALL_REF_CHARS) return undefined;
  const parsed = parseSeqSpec(idText);
  if (parsed.errors.length > 0 || parsed.selections.length === 0) return undefined;
  let total = 0;
  for (const { start, end } of parsed.selections) {
    total += end - start + 1;
    if (total > MAX_RECALL_SEQ_WIDTH) return undefined;
  }
  const wanted = expandSelections(parsed.selections);
  const missing = wanted.filter((seq) => childSession.eventAt(seq) === undefined);
  if (missing.length === 0) return undefined;
  for (const seq of missing) {
    if (seq >= childSession.nextSeq || !seededSet.has(seq)) return undefined;
  }

  const childBySeq = new Map();
  for (const message of Array.isArray(childMessages) ? childMessages : []) {
    if (message !== null && typeof message === "object" && Number.isSafeInteger(message.vccSeq)) {
      childBySeq.set(message.vccSeq, message);
    }
  }
  const parentBySeq = new Map();
  for (const message of parentStored.messages) {
    if (message !== null && typeof message === "object" && seededSet.has(message.vccSeq)) {
      parentBySeq.set(message.vccSeq, message);
    }
  }
  const combined = [];
  const seenSeqs = new Set();
  for (const seq of wanted) {
    if (seenSeqs.has(seq)) continue;
    seenSeqs.add(seq);
    const message = childBySeq.get(seq) ?? parentBySeq.get(seq);
    if (message === undefined) return undefined;
    combined.push(message);
  }
  const recalled = recallFromSnapshot(combined, parsed.selections, maxRecallTokens, meta);
  if (recalled.missing > 0 || recalled.truncated || (recalled.skipped ?? 0) > 0) return undefined;
  const emitted = new Set(recalled.seqs);
  const parentSeqs = [...new Set(missing)].filter((seq) => emitted.has(seq)).sort((a, b) => a - b);
  if (parentSeqs.length === 0) return undefined;
  return { recalled, parentSeqs };
}

/**
 * Format a parent-fallback recall reply: identical body to `formatRecallReply`
 * plus one explicit provenance line naming the seqs served from the parent.
 * @param type - recall reference type.
 * @param id - reference text.
 * @param recalled - `recallSession` output.
 * @param parentSeqs - seqs sourced from the parent snapshot.
 * @returns formatted reply text.
 */
export function formatParentFallbackRecallReply(type, id, recalled, parentSeqs) {
  const which = parentSeqs.length === 1 ? `seq ${parentSeqs[0]}` : `seqs ${parentSeqs.join(", ")}`;
  return `${formatRecallReply(type, id, recalled)}\n\n[provenance: ${which} recovered read-only from parent snapshot (originally inherited at fork; no longer retained in child snapshot)]`;
}

/**
 * Search a snapshot for a pattern. Single-pass loop mirroring verbatim
 * `searchSession` (`engine/search.mjs`) with two deliberate window additions:
 * - Matched lines >800 chars render a <=700-char window around the first match
 *   (regex match index for RegExp patterns, literal regex position for plain
 *   keywords) labelled `[chars A-B of L]`, so a needle deep in a long line is
 *   visible in search instead of buried past head-only truncation.
 * - Verbatim `truncateTokens` remains the single budget authority on each
 *   block (`kept.truncated` drives `truncated`). When any window was shown or
 *   budget truncated hits, the footer gives honest `vcc_recall` query/offset
 *   guidance rather than promising full-body restoration. Non-windowed runs
 *   are pinned byte-identical to `searchSession` by differential selftests.
 * @param cleanedMessages - snapshot `messages`.
 * @param patternSource - raw regex/keyword.
 * @param config - `{ maxSearchHits, maxRecallTokens }` (defaults to engine defaults).
 * @param [options] - optional `{ afterSeq?: number, allOf?: string[], contextLines?: number }` (`afterSeq` non-negative safe integer).
 * `allOf` (1-8 lowercase-substring literal strings of 1-500 chars each, CR stripped) additionally
 * requires every term to appear somewhere in the event's full body (lines may
 * differ from pattern match lines); forces ascending seq order with dedup like
 * paged mode and annotates footers so callers repeat `allOf` on follow-ups.
 * `contextLines` (integer 0-10, default 0 byte-identical) also renders up to
 * `contextLines` surrounding NON-matching same-event lines around shown matches
 * as `N- ` (matches stay `N: `; pattern-matching lines beyond MAX_LINES_PER_HIT
 * are never rendered as context), merged without duplicates, bounded to
 * MAX_CONTEXT_LINES_PER_HIT total lines per hit, and included whole-block only
 * when remaining budget also fits them (match-only block takes priority).
 * When `afterSeq` is given, returns the page of matching events with `seq > afterSeq`
 * in ascending seq order with an explicit `[search page ...]` receipt (`next afterSeq=N`
 * or `no next afterSeq`), plus `budget-cut block(s)` and `per-event line cap` notes.
 * Without `afterSeq` output is unchanged except that omitted/budget-cut runs also
 * advertise the concrete `afterSeq` cursor for `vcc_search`.
 * @returns search result `{ pattern, totalMatches, hits, omitted, truncated, tokens, text }`
 * (`totalMatches`/`omitted` count matching events above `afterSeq` in page mode).
 */
export function searchSnapshot(cleanedMessages, patternSource, config = {}, options) {
  const input = config !== null && typeof config === "object" ? config : {};
  const maxSearchHits = typeof input.maxSearchHits === "number" && Number.isFinite(input.maxSearchHits) && input.maxSearchHits > 0
    ? Math.max(1, Math.floor(input.maxSearchHits))
    : DEFAULT_MAX_SEARCH_HITS;
  const maxRecallTokens = typeof input.maxRecallTokens === "number" && Number.isFinite(input.maxRecallTokens) && input.maxRecallTokens > 0
    ? input.maxRecallTokens
    : DEFAULT_MAX_RECALL_TOKENS;
  const opts = options !== null && typeof options === "object" ? options : {};
  const afterSeq = opts.afterSeq;
  const paged = afterSeq !== undefined;
  if (paged && (typeof afterSeq !== "number" || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
    throw new Error("afterSeq must be a non-negative safe integer (durable seq)");
  }
  const allOf = opts.allOf;
  const hasAllOf = allOf !== undefined;
  const allOfLower = [];
  if (hasAllOf) {
    // Check length BEFORE reading indices (and never Array.from) so a huge sparse array
    // cannot allocate megabyte-sized filler arrays before rejection; indexed loop also
    // rejects sparse holes (allOf[i] === undefined).
    if (!Array.isArray(allOf) || allOf.length < 1 || allOf.length > 8) {
      throw new Error("allOf must be an array of 1-8 non-empty strings of at most 500 characters");
    }
    for (let i = 0; i < allOf.length; i += 1) {
      const term = allOf[i];
      if (typeof term !== "string" || term.length === 0 || term.length > 500) {
        throw new Error("allOf must be an array of 1-8 non-empty strings of at most 500 characters");
      }
      // Projected message text strips CR via sanitize(); ignore CR in terms too so
      // CRLF-derived multi-line terms match, and reject terms left whitespace-only.
      const normalized = term.replace(/\r/g, "");
      if (normalized.trim().length === 0) {
        throw new Error("allOf terms must not be whitespace-only");
      }
      allOfLower.push(normalized.toLowerCase());
    }
  }
  const contextLines = opts.contextLines === undefined ? 0 : opts.contextLines;
  if (!Number.isSafeInteger(contextLines) || contextLines < 0 || contextLines > MAX_CONTEXT_LINES) {
    throw new Error(`contextLines must be an integer between 0 and ${MAX_CONTEXT_LINES} (default 0)`);
  }
  const inner = makeSnapshotSession(cleanedMessages);
  const pattern = compileSearchPattern(patternSource);
  const literalPattern = pattern instanceof RegExp
    ? null
    : new RegExp(escapeLiteralRegExp(pattern.source), "iu");
  const candidates = [];
  for (const event of inner.snapshotEvents()) {
    if (event === undefined || event === null) continue;
    const seq = event.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq === 0) continue;
    if (paged && seq <= afterSeq) continue;
    candidates.push(event);
  }
  // Deduplicate colliding seqs last-wins (mirrors makeSnapshotSession's bySeq/eventAt
  // resolution) before sorting so a cursor boundary can never split two events
  // sharing a seq (possible when legacy positional+1 fallback collides with a vccSeq).
  const dedupeSort = paged || hasAllOf;
  const bySeq = dedupeSort ? new Map(candidates.map((event) => [event.seq, event])) : null;
  const events = dedupeSort && bySeq !== null
    ? Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
    : candidates;
  const collidedCount = candidates.length - events.length;
  const hits = [];
  let tokensTotal = 0;
  let totalMatches = 0;
  let budget = maxRecallTokens;
  let truncated = false;
  let windowedHits = 0;
  const cutSeqs = [];
  const cappedLineSeqs = [];
  for (const event of events) {
    const seq = event.seq;
    const message = inner.deriveEventMessage(event);
    const body = message !== null
      ? projectMessageText(message)
      : `[${event.type}]\n${JSON.stringify(event.data ?? null)}`;
    if (hasAllOf) {
      const lowerBody = body.toLowerCase();
      if (!allOfLower.every((term) => lowerBody.includes(term))) continue;
    }
    const lines = body.split("\n");
    const matched = [];
    let matchedCount = 0;
    const matchedLineNos = contextLines > 0 ? new Set() : null;
    for (let index = 0; index < lines.length; index += 1) {
      if (pattern.test(lines[index])) {
        matchedCount += 1;
        if (matchedLineNos !== null) matchedLineNos.add(index + 1);
        if (matched.length < MAX_LINES_PER_HIT) matched.push({ line: index + 1, raw: lines[index] });
      }
    }
    if (matchedCount === 0) continue;
    totalMatches += 1;
    if (hits.length >= maxSearchHits || budget <= 0) {
      truncated = true;
      continue;
    }
    const header = `[seq ${seq}: ${message !== null ? message.role : event.type}]`;
    const shown = matched;
    const more = matchedCount - shown.length;
    if (more > 0) cappedLineSeqs.push(seq);
    let anyWindow = false;
    const rendered = shown.map(({ line, raw }) => {
      if (raw.length <= SEARCH_WINDOW_LINE_CHARS) return `  ${line}: ${sanitize(raw)}`;
      let matchStart = 0;
      const found = pattern instanceof RegExp ? pattern.exec(raw) : literalPattern.exec(raw);
      if (found !== null) matchStart = found.index;
      const start = snapWindowStart(raw, Math.max(0, matchStart - SEARCH_WINDOW_BEFORE_CHARS));
      const end = snapWindowEnd(raw, Math.min(raw.length, start + SEARCH_WINDOW_SLICE_CHARS));
      anyWindow = true;
      return `  ${line}: ${start > 0 ? "…" : ""}${raw.slice(start, end)}${end < raw.length ? "…" : ""} [chars ${start}-${end} of ${raw.length}]`;
    });
    if (anyWindow) windowedHits += 1;
    const matchOnlyBlock = [
      header,
      ...rendered,
      ...(more > 0 ? [`  ...(${more} more matching lines in this event)`] : []),
    ].join("\n");
    let kept;
    if (contextLines > 0 && matchedLineNos !== null) {
      const byLine = new Map();
      for (const m of shown) {
        const center = m.line - 1;
        const start = Math.max(0, center - contextLines);
        const end = Math.min(lines.length - 1, center + contextLines);
        for (let idx = start; idx <= end; idx += 1) {
          const lineNo = idx + 1;
          if (!matchedLineNos.has(lineNo) && !byLine.has(lineNo)) {
            byLine.set(lineNo, { line: lineNo, isMatch: false, text: `  ${lineNo}- ${renderSearchContextLine(lines[idx])}` });
          }
        }
      }
      for (let i = 0; i < shown.length; i += 1) {
        byLine.set(shown[i].line, { line: shown[i].line, isMatch: true, text: rendered[i] });
      }
      let ordered = [...byLine.values()].sort((a, b) => a.line - b.line);
      if (ordered.length > MAX_CONTEXT_LINES_PER_HIT) {
        const centerLines = shown.map((m) => m.line);
        const distOf = new Map();
        for (const entry of ordered) {
          if (entry.isMatch) continue;
          let best = Infinity;
          for (const c of centerLines) best = Math.min(best, Math.abs(c - entry.line));
          distOf.set(entry.line, best);
        }
        const contextOnly = ordered
          .filter((entry) => !entry.isMatch)
          .sort((a, b) => (distOf.get(a.line) - distOf.get(b.line)) || a.line - b.line);
        const keep = new Set(centerLines);
        for (const entry of contextOnly.slice(0, MAX_CONTEXT_LINES_PER_HIT - centerLines.length)) keep.add(entry.line);
        ordered = ordered.filter((entry) => keep.has(entry.line));
      }
      const enrichedBlock = [
        header,
        ...ordered.map((entry) => entry.text),
        ...(more > 0 ? [`  ...(${more} more matching lines in this event)`] : []),
      ].join("\n");
      const enrichedKept = truncateTokens(enrichedBlock, budget, "search budget");
      kept = enrichedKept.truncated ? truncateTokens(matchOnlyBlock, budget, "search budget") : enrichedKept;
    } else {
      kept = truncateTokens(matchOnlyBlock, budget, "search budget");
    }
    const keptTokens = estimateEntryTokens(kept.text);
    budget -= keptTokens;
    tokensTotal += keptTokens;
    if (kept.truncated) {
      truncated = true;
      cutSeqs.push(seq);
    }
    hits.push({ seq, kind: message !== null ? message.role : event.type, text: kept.text });
  }
  const omitted = Math.max(0, totalMatches - hits.length);
  const lastEmittedSeq = hits.length > 0 ? hits[hits.length - 1].seq : undefined;
  const textLines = [
    `[search "${pattern.source}": ${totalMatches} matching event(s)]`,
    ...hits.map((hit) => hit.text),
    ...(omitted > 0 ? [`[${omitted} more matching event(s) omitted — narrow the pattern or use recall]`] : []),
    ...(truncated ? ["[search budget exhausted; some hits were cut]"] : []),
  ];
  if (paged) {
    if (omitted > 0) {
      textLines.push(
        `[search page: seq > ${afterSeq}, ${totalMatches} matching event(s) above cursor; ${hits.length} listed; ${omitted} remaining; next afterSeq=${lastEmittedSeq}]`,
      );
    } else {
      textLines.push(
        `[search page complete through end of retained snapshot: seq > ${afterSeq}, ${totalMatches} matching event(s) total; all listed; no next afterSeq]`,
      );
    }
    if (cutSeqs.length > 0) {
      textLines.push(inner.legacy
        ? `[budget-cut block(s) on legacy positional seq ${cutSeqs.join(",")} — type:"seq" recall unavailable on legacy; narrow the pattern to render without budget cuts]`
        : `[budget-cut block(s) at seq ${cutSeqs.join(",")} — read via vcc_recall type:"seq"]`);
    }
    if (cappedLineSeqs.length > 0) {
      const capList = `${cappedLineSeqs.slice(0, 12).join(",")}${cappedLineSeqs.length > 12 ? ` (+${cappedLineSeqs.length - 12} more)` : ""}`;
      textLines.push(
        inner.legacy
          ? `[per-event line cap on legacy positional seq ${capList} — type:"seq" recall unavailable on legacy; narrow the pattern to surface specific lines]`
          : `[per-event line cap on seq ${capList} — use vcc_recall query/offset for remaining lines]`,
      );
    }
    if (inner.legacy) {
      textLines.push("[legacy unsequenced snapshot: afterSeq cursors use positional fallback seqs (type:\"seq\" recall unavailable on legacy)]");
    }
  } else if (omitted > 0 || truncated) {
    if (omitted > 0 && lastEmittedSeq !== undefined) {
      textLines.push(hasAllOf && inner.legacy
        ? `[pass afterSeq=${lastEmittedSeq} with the same pattern and allOf to vcc_search to page remaining matching events (or narrow the pattern); legacy positional seqs do not support type:"seq" recall — narrow the pattern to render cut blocks or lines without budget cuts]`
        : `[pass afterSeq=${lastEmittedSeq} with the same pattern${hasAllOf ? " and allOf" : ""} to vcc_search to page remaining matching events (or narrow the pattern); for budget-cut blocks or long lines use vcc_recall type:"seq" with query:"<literal text>" and/or offset:<char offset> (see [window:] next offset)]`);
    } else if (lastEmittedSeq !== undefined) {
      textLines.push(hasAllOf && inner.legacy
        ? '[some hit blocks were cut by the page budget (no events omitted); legacy positional seqs do not support type:"seq" recall — narrow the pattern to render cut blocks without budget cuts]'
        : '[some hit blocks were cut by the page budget (no events omitted); read full retained text via vcc_recall type:"seq" (query/offset: see [window:] next offset) or narrow the pattern]');
    } else {
      textLines.push("[search budget too small for any hit on this page; narrow the pattern, or use vcc_recall type:\"seq\" with query/offset for known seqs]");
    }
  } else if (windowedHits > 0) {
    textLines.push(hasAllOf && inner.legacy
      ? '[long lines may be windowed around the first match (chars A-B of line length); legacy positional seqs do not support type:"seq" recall — narrow the pattern to render unwindowed lines]'
      : "[long lines may be windowed around the first match (chars A-B of line length) or hits cut by budget; "
        + 'plain vcc_recall can also head-truncate a very long single message — use vcc_recall type:"seq" with '
        + 'query:"<literal text>" and/or offset:<char offset> (see [window:] next offset) to seek/page retained text]');
  } else if (hits.length > 0) {
    textLines.push("[use recall with a (seq N) pointer to restore any hit's full original content]");
  }
  if (collidedCount > 0) {
    textLines.push(
      `[seq collision note: ${collidedCount} duplicate-seq event(s) collapsed to one per seq (matches eventAt/vcc_recall resolution)]`,
    );
  }
  if (!paged && hasAllOf && cutSeqs.length > 0) {
    textLines.push(inner.legacy
      ? `[budget-cut block(s) on legacy positional seq ${cutSeqs.join(",")} — type:"seq" recall unavailable on legacy; narrow the pattern to render without budget cuts]`
      : `[budget-cut block(s) at seq ${cutSeqs.join(",")} — read via vcc_recall type:"seq"]`);
  }
  if (hasAllOf) {
    textLines.push(
      `[allOf conjunction: events match pattern AND contain all ${allOfLower.length} literal allOf term(s) somewhere in their body (lines may differ); repeat the same pattern and allOf on any afterSeq follow-up]`,
    );
  }
  if (contextLines > 0) {
    textLines.push(
      `[context lines: N- lines are up to ${contextLines} non-matching same-event neighbor line(s) around each shown match (matches stay N:; pattern lines past the ${MAX_LINES_PER_HIT}-line display cap are omitted from context); repeat the same contextLines=${contextLines} on any afterSeq follow-up]`,
    );
  }
  return {
    pattern: pattern.source,
    totalMatches,
    hits,
    omitted,
    truncated,
    tokens: tokensTotal,
    text: textLines.join("\n\n"),
  };
}

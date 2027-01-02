import { randomUUID } from "node:crypto"
import { Plugin, Rpc } from "@opencode/plugin/effect"
import type { SessionInbox } from "@opencode/schema/session-inbox"
import { Effect, Schema, Semaphore } from "effect"
import { buildConfig, compileCompaction, isValidCompactionOutcome, resolveMaxTokens } from "./adapter.mjs"
import { VCC_REPLY_EVENT, VCC_RPC_ID, buildReplyPayload } from "./events.mjs"
import {
  COMPILER_REV,
  CUT_HISTORY_KEY_PREFIX,
  MAX_SNAPSHOT_WRITE_BYTES,
  SNAPSHOT_KEY_PREFIX,
  SWITCH_KEY_PREFIX,
  SWITCH_VERSION,
  WATCH_STATS_KEY_PREFIX,
  activeSeedMessages,
  classifyCutHistory,
  classifySnapshotMergeSource,
  classifySnapshotStore,
  classifySwitchStore,
  computeCutBodyTelemetry,
  cutHistoryKey,
  explicitSwitchState,
  forkParentHighWater,
  formatParentFallbackRecallReply,
  formatRecallReply,
  formatSearchReply,
  formatStatusText,
  lastMessageID,
  NO_SNAPSHOT_TEXT,
  parseRecallArgs,
  parseSearchArgs,
  parseSwitchArgs,
  planForkSeed,
  recallFromParentSnapshot,
  recallFromSnapshot,
  recordCutHistory,
  rekeySeedMessages,
  resolveRecallSelections,
  resolveSwitchInheritance,
  retainSnapshotMessages,
  scanInheritedCheckpointReferences,
  searchSnapshot,
  snapshotHorizonSummary,
  snapshotNeedsWrite,
  snapshotWriteBytes,
  snapshotWrittenAt,
  switchKey,
  updateWatchStats,
} from "./snapshot.mjs"

// opencode-vcc-compaction: deterministic LLM-free compaction summaries.
//
// The compaction hook adapts the request messages through adapter.mjs (pure
// offline mapping + the VCC reference compiler) and sets event.result so the
// host takes its fromHook short-circuit: no model call. The result carries a
// one-line summary (the TUI renders only the summary, so the row stays
// collapsed) plus a self-contained native window: prefix checkpoint followed
// by the exact keep-tail request messages. Native replay returns before the
// host reads keepID-derived recent text, so the tail must ride in that window.
// Exception: background-precompute prefix slices install a non-native full-slice
// checkpoint summary without `native` or `metadata.keepID` (see below).
// The metadata stamps the engine rev + config hash beside keepID, and
// outcomes failing validation are never installed
// (abstain to host fallback, same as the id-less path — no message id
// at/after the keep cut, no provider-replayable tool-pair boundary, an
// unsupported mixed/opaque compaction in the compiled prefix, or a failed
// validation leaves result unset and the host falls back to model compaction).
// Alongside, context + compaction hooks snapshot cleaned raw messages
// (snapshot.mjs: append-mode across compactions, retained newest-wins —
// `snapshotMaxMessages` 500 / `snapshotFullPayloadMessages` 60, tunable
// via options; growth-guarded by exact retained-content comparison when
// cached payloads are available (version/count/lastID fallback), >1MB single-write
// warn tripwire + queryable per-session watch stats (`vcc-stats/` key:
// maxWriteBytes, tripCount), every failure path warn-and-continue) so the vcc-
// commands can recall/search history the command ctx cannot read directly.
//
// Effect-direct by owner decision: written against @opencode/plugin/effect
// from the start, so no convert-to-Effect task ever arises.
//
// Command replies travel as an RPC event the TUI companion toasts:
// the server emits `rpc.opencode-vcc-compaction.replied` and returns
// void with no prompt call (no wake, no chatter, no inbox row) — the
// goal-plugin pattern (`get` + event). Without the companion the
// event goes nowhere, and without RPC itself replies fall back to
// `session.prompt` (visible + wakes), so output is never lost.
// Payload shape shared with events.mjs (runtime single source of truth
// lives there for the dependency-free selftest; this alias only types
// the emit call site).
type ReplyPayload = { sessionID: string; command: string; text: string }
type ForkBoundary = { type: "before" | "through"; messageID: string }
type SnapshotStart = {
  messages: unknown
  meta: { nextSeq: number | undefined; nextCheckpointOrdinal: number | undefined }
  skip: false
  lineage: Record<string, unknown>
}
type RetainedSnapshot = ReturnType<typeof retainSnapshotMessages> & {
  lineage?: unknown
  isPrefixSlice?: boolean
}
type RememberedSnapshot = RetainedSnapshot | null | undefined

// Host v2.7.0 background compaction precompute invokes the compaction hook on
// `messages.slice(0, l$)` (everything before an anchor assistant row). A native
// window built from that slice freezes its tail at precompute time; host lH then
// overwrites metadata.keepID's anchor with plugin metadata.keepID and replays the
// frozen native window, dropping rows between the slice tail and the compaction
// row from model context. Detect a slice by comparing its last identified
// message position against fresh live active-context row ids (falling back to
// latest `context`-hook window ids; position, not seq: slice-only items outside
// the retained window would mint fresh high seqs).
// On slices we emit a non-native summary covering 100% of the slice and omit
// `native` + `metadata.keepID`, so host lH keeps its anchor and host
// `<recent-context>` dynamically bridges from that anchor to the cut row.
const nonEmptyIdsOf = (messages: unknown): string[] => {
  if (!Array.isArray(messages)) return []
  const ids: string[] = []
  for (const message of messages) {
    const id = (message as { id?: unknown } | null | undefined)?.id
    if (typeof id === "string" && id !== "") ids.push(id)
  }
  return ids
}

const computeIsPrefixSlice = (
  inputMessages: unknown,
  liveIds: readonly string[] | undefined,
  contextIds: readonly string[] | undefined,
): boolean => {
  const lastInputId = lastMessageID(inputMessages)
  if (lastInputId === undefined) return false
  // Live active context includes the slice's anchor row right after the slice
  // end, even when the last `context` hook ran on the slice itself (canonical
  // end-of-turn precompute before turn ends).
  if (Array.isArray(liveIds) && liveIds.length > 0) {
    const liveIndex = liveIds.lastIndexOf(lastInputId)
    if (liveIndex !== -1) return liveIndex < liveIds.length - 1
  }
  if (!Array.isArray(contextIds) || contextIds.length === 0) return false
  const contextIndex = contextIds.lastIndexOf(lastInputId)
  return contextIndex >= 0 && contextIndex < contextIds.length - 1
}

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null

// Host `userContent` returns [] (no id-bearing user message) when text is
// empty, no skill has materialized text, and no files are attached.
const userRowProjects = (row: Record<string, unknown>): boolean => {
  if (row.text !== "") return true
  const skills = row.skills
  if (Array.isArray(skills)) {
    for (const skill of skills) {
      const record = recordOf(skill)
      if (record === null || record.text !== undefined) return true
    }
  } else if (skills !== undefined && skills !== null) {
    return true
  }
  const files = row.files
  if (Array.isArray(files)) {
    if (files.length > 0) return true
  } else if (files !== undefined && files !== null) {
    return true
  }
  return false
}

const ranAssistantTool = (item: Record<string, unknown>): boolean => {
  if (item.type !== "tool") return false
  const time = recordOf(item.time)
  if (time !== null && time.ran !== undefined) return true
  const state = recordOf(item.state)
  return state !== null && state.status === "completed"
}

// Host `assistant` returns [] (no id-bearing assistant message) when every
// kept item is an empty text part or empty reasoning without native provider
// data. Tool items emit a tool-call part, which keeps the assistant row id.
const assistantRowProjects = (row: Record<string, unknown>): boolean => {
  const content = row.content
  if (!Array.isArray(content)) return true
  let kept: unknown[] = content
  if (row.error !== undefined) {
    const error = recordOf(row.error)
    const aborted = error !== null && error.type === "aborted"
    if (!aborted) {
      let lastRan = -1
      for (let index = 0; index < content.length; index += 1) {
        const item = recordOf(content[index])
        if (item === null || item.type !== "tool" || item.executed === true) continue
        if (ranAssistantTool(item)) lastRan = index
      }
      kept = content.slice(0, lastRan + 1)
    }
  }
  const cut = row.error !== undefined || row.finish === undefined
  const items = cut
    ? kept.filter((rawItem) => {
      const item = recordOf(rawItem)
      if (item === null || item.type !== "tool") return true
      if (ranAssistantTool(item)) return true
      const state = recordOf(item.state)
      const error = state === null ? null : recordOf(state.error)
      const errorType = error === null ? undefined : error.type
      return state !== null && state.status === "error" && typeof errorType === "string"
        && errorType.startsWith("tool.input")
    })
    : kept
  for (const rawItem of items) {
    const item = recordOf(rawItem)
    if (item === null) return true
    if (item.type === "tool") return true
    if (item.type === "text") {
      if (typeof item.text !== "string") return true
      if (cut ? item.text.trim() !== "" : item.text !== "") return true
      continue
    }
    if (item.type === "reasoning") {
      if (typeof item.text !== "string") return true
      if (item.text !== "" || item.native !== undefined) return true
      continue
    }
    return true
  }
  return false
}

// Host rows that render no id-bearing model message in toLLMMessage are
// skipped so live row ids match the model-message ids passed to the compaction
// hook: `idle`, `agent-switched`, `model-switched` (cross-model switches emit
// nothing; same-model effort markers are role "system", dropped by
// toNode/cleanMessage anyway), non-completed `compaction`, background `shell`,
// empty-projection `user` rows, and empty/tool-less `assistant` rows. Any
// residual mismatch falls back to contextIds.
const liveRowIdsOf = (rows: unknown): string[] => {
  if (!Array.isArray(rows)) return []
  const ids: string[] = []
  for (const row of rows) {
    const r = recordOf(row)
    if (r === null) continue
    if (r.type === "idle" || r.type === "agent-switched" || r.type === "model-switched") continue
    if (r.type === "compaction" && r.status !== "completed") continue
    if (
      r.type === "shell" &&
      recordOf(r.metadata)?.background === true
    ) continue
    if (r.type === "user" && !userRowProjects(r)) continue
    if (r.type === "assistant" && !assistantRowProjects(r)) continue
    if (typeof r.id === "string" && r.id !== "") ids.push(r.id)
  }
  return ids
}

const VccRpc = Rpc.define({ id: VCC_RPC_ID,
  methods: {
    get: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.String })),
      output: Schema.toStandardSchemaV1(
        Schema.NullOr(
          Schema.Struct({
            version: Schema.Number,
            messages: Schema.Array(Schema.Unknown),
            count: Schema.Number,
            lastID: Schema.optional(Schema.String),
            nextSeq: Schema.optional(Schema.Number),
            nextCheckpointOrdinal: Schema.optional(Schema.Number),
            writtenAt: Schema.Number,
          }),
        ),
      ),
    },
  },
  events: {
    [VCC_REPLY_EVENT]: {
      schema: Schema.toStandardSchemaV1(
        Schema.Struct({ sessionID: Schema.String, command: Schema.String, text: Schema.String }),
      ),
    },
  },
})

export default Plugin.define({
  id: "opencode-vcc-compaction",
  effect: Effect.fn(function* (ctx) {
    const config = buildConfig(ctx.options)
    // maxTokensRatio (default 0 / off -> zero model lookups; opt-in is
    // floor-guarded to never shrink static maxTokens). When active,
    // resolve the model's limit.context via ctx.model.list() inside Effect and
    // fall back to static config on any lookup/model/limit failure. Only the
    // local config copy's maxTokens is replaced — adapter.mjs stays pure.
    // Positive limit.context values are cached per providerID + model id for
    // 60s in a bounded LRU (32 entries, recency refresh via delete + set like
    // `seen` below) so opt-in chained compactions / overflow-recovery bursts
    // do not re-list the full catalog per cut. Lookup failures are never
    // cached (next cut retries); resolved maxTokens is recomputed per call
    // from the current config because only limit.context is cached.
    const CONTEXT_WINDOW_CACHE_CAP = 32
    const CONTEXT_WINDOW_CACHE_TTL_MS = 60_000
    const contextWindowCache = new Map<string, { context: number; at: number }>()
    const applyResolvedMaxTokens = (contextWindow: unknown): typeof config => {
      const maxTokens = resolveMaxTokens(config, contextWindow)
      return maxTokens === config.maxTokens ? config : { ...config, maxTokens }
    }
    const touchContextWindow = (key: string) => {
      const cached = contextWindowCache.get(key)
      if (cached !== undefined) {
        contextWindowCache.delete(key)
        contextWindowCache.set(key, cached)
      }
      return cached
    }
    const cacheContextWindow = (key: string, contextWindow: number): void => {
      contextWindowCache.delete(key)
      contextWindowCache.set(key, { context: contextWindow, at: Date.now() })
      while (contextWindowCache.size > CONTEXT_WINDOW_CACHE_CAP) {
        const oldest = contextWindowCache.keys().next()
        if (oldest.done) break
        contextWindowCache.delete(oldest.value)
      }
    }
    const resolveCompactionConfig = (model: unknown): Effect.Effect<typeof config> => {
      if (!(config.maxTokensRatio > 0 && config.maxTokensRatio < 1)) return Effect.succeed(config)
      if (model === null || typeof model !== "object") return Effect.succeed(config)
      const ref = model as { providerID?: unknown; id?: unknown }
      if (typeof ref.providerID !== "string" || typeof ref.id !== "string") return Effect.succeed(config)
      const cacheKey = `${ref.providerID}\u0000${ref.id}`
      const cached = touchContextWindow(cacheKey)
      if (cached !== undefined) {
        if (Date.now() - cached.at < CONTEXT_WINDOW_CACHE_TTL_MS) {
          return Effect.succeed(applyResolvedMaxTokens(cached.context))
        }
        contextWindowCache.delete(cacheKey)
      }
      const modelDomain = (ctx as { model?: { list?: unknown } }).model
      if (typeof modelDomain?.list !== "function") return Effect.succeed(config)
      const listed = Effect.suspend(() => {
        try {
          return ctx.model.list()
        } catch {
          return Effect.succeed(null)
        }
      })
      // Quiet fail-open (static-cap fallback needs no per-cut log spam).
      // Effect.try catches any synchronous projection throw (including a
      // malformed/undefined result row) before it can become an Effect Die.
      return Effect.flatMap(
        Effect.catch(listed, () => Effect.succeed(null)),
        (result) =>
          Effect.catch(
            Effect.try({
              try: () => {
                if (result === null || !Array.isArray(result.data)) return config
                const found = result.data.find((item) => item?.providerID === ref.providerID && item?.id === ref.id)
                const contextWindow: unknown = found?.limit?.context
                if (
                  typeof contextWindow === "number"
                  && Number.isFinite(contextWindow)
                  && contextWindow > 0
                ) {
                  cacheContextWindow(cacheKey, contextWindow)
                }
                return applyResolvedMaxTokens(contextWindow)
              },
              catch: () => new Error("maxTokens projection failed"),
            }),
            () => Effect.succeed(config),
          ),
      )
    }
    // Independent one-permit semaphores cover the entire cache/storage read →
    // retain → write → cache-update transaction. Refcounts include waiters, so
    // an entry is removed only after its last active/queued caller finishes;
    // unrelated sessions remain concurrent and idle locks do not accumulate.
    const snapshotLocks = new Map<string, { lock: Semaphore.Semaphore; users: number }>()
    const withSnapshotLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        let entry = snapshotLocks.get(key)
        if (entry === undefined) {
          entry = { lock: Semaphore.makeUnsafe(1), users: 0 }
          snapshotLocks.set(key, entry)
        }
        entry.users += 1
        return entry.lock.withPermit(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              entry.users -= 1
              if (entry.users === 0 && snapshotLocks.get(key) === entry) snapshotLocks.delete(key)
            }),
          ),
        )
      })
    const seen = new Map<string, { version: number; count: number; lastID: string | undefined; nextSeq?: number; nextCheckpointOrdinal?: number; messages: unknown; stats: unknown; statsLoaded: boolean; lineage?: unknown }>()
    // Seen entries carry payloads (bounded per session by the retention
    // cap), and the map itself is bounded by recency eviction: Maps
    // iterate in insertion order, so delete + re-set refreshes a hit and
    // the oldest key is the eviction candidate. Evicted sessions pay one
    // storage re-read on next access (the cold path below already
    // handles a cache miss). Cap rides `config.snapshotMaxSessions`
    // (default 20: single-user history peaks at 19 distinct
    // sessions/hour in 99.6% of hours; bursts above that are
    // fire-and-forget subagents) so deployment shape stays tunable.
    // Without the cap the map would grow one entry per sessionID for
    // the process lifetime.
    const SEEN_SESSION_CAP = config.snapshotMaxSessions
    // Latest `context`-hook message ids per session for prefix-slice detection.
    // Bounded by the same LRU discipline as `seen` (id strings only, tiny).
    const lastContextIds = new Map<string, string[]>()
    const contextIdsFor = (key: string): string[] | undefined => {
      const ids = lastContextIds.get(key)
      if (ids !== undefined) {
        lastContextIds.delete(key)
        lastContextIds.set(key, ids)
      }
      return ids
    }
    const noteContextWindow = (key: unknown, messages: unknown) => {
      if (typeof key !== "string" || key === "") return
      const ids = nonEmptyIdsOf(messages)
      lastContextIds.delete(key)
      lastContextIds.set(key, ids)
      while (lastContextIds.size > SEEN_SESSION_CAP) {
        const oldest = lastContextIds.keys().next()
        if (oldest.done === true) break
        lastContextIds.delete(oldest.value)
      }
    }
    const touchSeen = (key: string) => {
      const cached = seen.get(key)
      if (cached !== undefined) {
        seen.delete(key)
        seen.set(key, cached)
      }
      return cached
    }
    const storeSeen = (
      key: string,
      value: { version: number; count: number; lastID: string | undefined; messages: unknown; stats: unknown; statsLoaded: boolean; nextSeq?: number; nextCheckpointOrdinal?: number; lineage?: unknown },
    ) => {
      if (seen.has(key)) seen.delete(key)
      seen.set(key, value)
      while (seen.size > SEEN_SESSION_CAP) {
        const oldest = seen.keys().next()
        if (oldest.done === true) break
        seen.delete(oldest.value)
        console.log(
          `[opencode-vcc-compaction] snapshot cache full (${SEEN_SESSION_CAP} sessions); evicted ${oldest.value}, next access re-reads from storage`,
        )
      }
    }

    const readStored = (sessionID: string, label: string, keyPrefix: string = SNAPSHOT_KEY_PREFIX) =>
      Effect.catch(
        ctx.storage.get(`${keyPrefix}${sessionID}`),
        (error) =>
          Effect.sync(() => {
            console.warn(`[opencode-vcc-compaction] ${label}: snapshot read failed:`, error)
            return { __vccReadFailed: true as const }
          }),
      )

    // Narrow read-only fork parent fallback (#2): only consult the parent
    // envelope when a seeded child missed with an expiry receipt and carries a
    // persisted `seededSeqs` allowlist; pure guards re-verify every rule before
    // returning content. Returns undefined to keep the child receipt as-is.
    const recallFromSeededParent = (
      childMessages: unknown,
      meta: unknown,
      type: string,
      id: string,
      resolved: { errors: string[] },
    ): Effect.Effect<string | undefined, never, never> => {
      const lineage = (meta as { lineage?: { kind?: unknown; parent?: unknown; seededSeqs?: unknown; numberedRecall?: unknown } } | undefined)?.lineage
      if (
        type !== "seq" ||
        lineage === undefined ||
        lineage.kind !== "seeded" ||
        lineage.numberedRecall === false ||
        !Array.isArray(lineage.seededSeqs) ||
        typeof lineage.parent !== "string" ||
        lineage.parent === "" ||
        resolved.errors.length !== 1 ||
        !(resolved.errors[0].includes("has expired") || resolved.errors[0].includes("have expired"))
      ) {
        return Effect.succeed(undefined)
      }
      return Effect.map(
        readStored(lineage.parent, "fork parent fallback"),
        (parentStored) => {
          const fallback = recallFromParentSnapshot(parentStored, childMessages, type, id, meta)
          return fallback === undefined
            ? undefined
            : formatParentFallbackRecallReply(type, id, fallback.recalled as never, fallback.parentSeqs)
        },
      )
    }

    // Effective compaction switch for a session: own `/vcc-compaction` key
    // wins; when it is absent, walk the host session parent chain and
    // inherit the nearest explicit ancestor state. Subagent children have
    // no command surface to set their own key, and forks expose their
    // parent only through `info.fork.sessionID` (`parentID` is null), so a
    // parent's off must reach both. Depth-bounded + visited-set guarded
    // against cycles; every lookup failure fails open to ON (same rule as
    // an unreadable own key). 16: host parent chains are single digits in
    // practice; the bound is cycle/cost insurance for one walk per
    // compaction, not a tuned limit.
    const SWITCH_ANCESTOR_DEPTH_LIMIT = 16
    const resolveCompactionSwitch = (sessionID: string): Effect.Effect<boolean, never, never> => {
      const collected: unknown[] = []
      const visited = new Set<string>([sessionID])
      const finish = () => resolveSwitchInheritance(collected[0], collected.slice(1))
      const step = (id: string, remaining: number): Effect.Effect<boolean, never, never> =>
        Effect.flatMap(readStored(id, "vcc-compaction-switch", SWITCH_KEY_PREFIX), (stored) => {
          collected.push(stored)
          // Short-circuit only; the fail-open rule itself lives in the pure
          // `resolveSwitchInheritance` (sentinel → true) — keep both pointing
          // the same way.
          const readFailed = stored !== null && typeof stored === "object"
            && (stored as never as { __vccReadFailed?: unknown }).__vccReadFailed === true
          if (readFailed || explicitSwitchState(stored) !== undefined) return Effect.succeed(finish())
          const sessionLookup = (ctx.session as { get?: unknown }).get
          if (remaining <= 0 || typeof sessionLookup !== "function") return Effect.succeed(finish())
          return Effect.flatMap(
            Effect.catch(
              ctx.session.get({ sessionID: id as never }),
              (error) =>
                Effect.sync(() => {
                  console.warn("[opencode-vcc-compaction] switch parent lookup failed; treating switch as on:", error)
                  return null
                }),
            ),
            (info) => {
              const record = info !== null && typeof info === "object"
                ? info as { parentID?: unknown; fork?: unknown }
                : null
              let parentID = record !== null
                && typeof record.parentID === "string" && record.parentID !== ""
                ? record.parentID
                : null
              if (parentID === null && record !== null
                && record.fork !== null && typeof record.fork === "object") {
                const forkParentID = (record.fork as { sessionID?: unknown }).sessionID
                if (typeof forkParentID === "string" && forkParentID !== "") parentID = forkParentID
              }
              if (parentID === null || visited.has(parentID)) return Effect.succeed(finish())
              visited.add(parentID)
              return step(parentID, remaining - 1)
            },
          )
        })
      return step(sessionID, SWITCH_ANCESTOR_DEPTH_LIMIT)
    }

    // Fork/import namespace lineage. On a genuinely absent cold snapshot,
    // try the host's fork metadata -> parent snapshot seed; otherwise scan
    // inherited checkpoint text and reserve counters above every old
    // reference (or disable numbered recall when bounds cannot be proven).
    // Existing-storage read failures never reach here (they skip the write).
    const forkLineageOf = (info: unknown): { parent: string; boundary: ForkBoundary } | null => {
      if (info === null || typeof info !== "object") return null
      const fork = (info as { fork?: unknown }).fork
      if (fork === null || typeof fork !== "object") return null
      const parent = (fork as { sessionID?: unknown }).sessionID
      const boundary = (fork as { boundary?: unknown }).boundary
      if (typeof parent !== "string" || parent === "" || boundary === null || typeof boundary !== "object") return null
      const type = (boundary as { type?: unknown }).type
      const messageID = (boundary as { messageID?: unknown }).messageID
      if (type !== "before" && type !== "through") return null
      if (typeof messageID !== "string" || messageID === "") return null
      return { parent, boundary: { type, messageID } }
    }

    const quarantineColdStart = (messages: unknown, reason: string): SnapshotStart => {
      const scan = scanInheritedCheckpointReferences(messages as never)
      if (scan.status === "bounded") {
        console.warn(
          `[opencode-vcc-compaction] inherited checkpoint references without a seedable parent (${reason}); reserved seq base ${scan.baseSeq} / checkpoint base ${scan.baseOrdinal}`,
        )
        return {
          messages: [] as unknown,
          meta: { nextSeq: scan.baseSeq, nextCheckpointOrdinal: scan.baseOrdinal },
          skip: false as const,
          lineage: { kind: "quarantined", baseSeq: scan.baseSeq, baseOrdinal: scan.baseOrdinal },
        }
      }
      if (scan.status === "unbounded") {
        console.warn(
          `[opencode-vcc-compaction] inherited checkpoint references cannot be bounded (${reason}); numbered recall disabled for this session`,
        )
        return {
          messages: [] as unknown,
          meta: { nextSeq: undefined, nextCheckpointOrdinal: undefined },
          skip: false as const,
          lineage: { kind: "quarantined", numberedRecall: false },
        }
      }
      return {
        messages: undefined as unknown,
        meta: { nextSeq: undefined, nextCheckpointOrdinal: undefined },
        skip: false as const,
        lineage: scan.checkpointPresent === true
          ? { kind: "untrusted" }
          : { kind: "root", namespace: randomUUID() },
      }
    }

    // Namespace tokens carried by native replay checkpoints. Hook messages
    // expose `providerMetadata`; legacy stored AI messages use that name and
    // current AI messages use `native` (current hosts migrate the former to
    // the latter on decode). Compaction row metadata is not projected onto the
    // synthetic window id. Empty string is the conflict/malformed sentinel;
    // undefined means no inherited token.
    const VCC_NAMESPACE_KEY = "opencode-vcc-compaction"
    const inheritedNamespaceOf = (messages: unknown) => {
      if (!Array.isArray(messages)) return undefined
      const namespaces = new Set<string>()
      for (const message of messages) {
        if (message === null || typeof message !== "object") continue
        // Hook projection/filtering gives `providerMetadata`; raw current-host
        // AI messages use `native`. Accept both names.
        for (const field of ["providerMetadata", "native"] as const) {
          const metadata = (message as Record<string, unknown>)[field]
          if (metadata === null || typeof metadata !== "object") continue
          if (!(VCC_NAMESPACE_KEY in metadata)) continue
          const entry = (metadata as Record<string, unknown>)[VCC_NAMESPACE_KEY]
          if (entry === null || typeof entry !== "object") return ""
          const token = (entry as { namespace?: unknown }).namespace
          if (typeof token !== "string" || token === "") return ""
          namespaces.add(token)
        }
      }
      if (namespaces.size === 0) return undefined
      return namespaces.size === 1 ? [...namespaces][0] : ""
    }

    // The host's active-context read returns the parent's stored rows after
    // its latest compaction; collect the ids those rows prove active so the
    // seed can exclude reverted-branch entries retained in the append-only
    // parent snapshot.
    const activeContextListOf = (value: unknown) => {
      if (Array.isArray(value)) return value
      if (value !== null && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)) {
        return (value as { data: unknown[] }).data
      }
      return null
    }
    const activeContextEvidenceOf = (value: unknown) => {
      const rows = activeContextListOf(value)
      if (rows === null) return null
      const messageIDs = new Set<string>()
      const partIDs = new Set<string>()
      const addMessage = (message: unknown) => {
        if (message === null || typeof message !== "object") return
        const id = (message as { id?: unknown }).id
        if (typeof id === "string" && id !== "") messageIDs.add(id)
        const content = (message as { content?: unknown }).content
        if (!Array.isArray(content)) return
        for (const part of content) {
          if (part === null || typeof part !== "object") continue
          const partID = (part as { id?: unknown }).id
          if (typeof partID === "string" && partID !== "") partIDs.add(partID)
        }
      }
      for (const row of rows) {
        addMessage(row)
        if (row === null || typeof row !== "object") continue
        const native = (row as { native?: unknown }).native
        if (native === null || typeof native !== "object") continue
        const nativeMessages = (native as { messages?: unknown }).messages
        if (!Array.isArray(nativeMessages)) continue
        for (const nativeMessage of nativeMessages) addMessage(nativeMessage)
      }
      return { messageIDs, partIDs, rows }
    }
    const epochMillisecondsOf = (value: unknown) => {
      if (typeof value === "number" && Number.isFinite(value)) return value
      if (value !== null && typeof value === "object") {
        const epochMilliseconds = (value as { epochMilliseconds?: unknown }).epochMilliseconds
        if (typeof epochMilliseconds === "number" && Number.isFinite(epochMilliseconds)) return epochMilliseconds
      }
      return undefined
    }
    const boundaryBeyondSnapshot = (
      parentID: string,
      boundary: ForkBoundary,
      parentStored: unknown,
    ) => {
      const writtenAt = snapshotWrittenAt(parentStored)
      if (writtenAt === undefined || parentStored === null || typeof parentStored !== "object") {
        return Effect.succeed(null)
      }
      const sessionLookup = (ctx.session as { context?: unknown }).context
      if (typeof sessionLookup !== "function") return Effect.succeed(null)
      return Effect.flatMap(
        Effect.catch(
          (sessionLookup as (input: { sessionID: string }) => Effect.Effect<unknown, unknown>).call(ctx.session, {
            sessionID: parentID,
          }),
          (error) =>
            Effect.sync(() => {
              console.warn(
                "[opencode-vcc-compaction] fork parent active-context lookup failed; quarantining:",
                error,
              )
              return null
            }),
        ),
        (value) =>
          Effect.sync(() => {
            const evidence = activeContextEvidenceOf(value)
            if (evidence === null || evidence.rows.length === 0) return null
            const latest = evidence.rows[evidence.rows.length - 1]
            if (latest === null || typeof latest !== "object") return null
            if ((latest as { id?: unknown }).id !== boundary.messageID) return null
            const time = (latest as { time?: unknown }).time
            const createdAt =
              time !== null && typeof time === "object"
                ? epochMillisecondsOf((time as { created?: unknown }).created)
                : undefined
            if (createdAt === undefined || writtenAt >= createdAt) return null
            const parentMessages = (parentStored as { messages?: unknown }).messages
            const seedMessages = activeSeedMessages(parentMessages as never, evidence.messageIDs, evidence.partIDs)
            if (seedMessages.length === 0) return null
            const highWater = forkParentHighWater(parentStored)
            if (highWater === null) return null
            return { messages: seedMessages, ...highWater }
          }),
      )
    }

    const resolveAbsentSnapshotStart = (
      sessionID: string,
      messages: unknown,
    ): Effect.Effect<SnapshotStart, never, never> =>
      Effect.flatMap(
        (() => {
          const sessionLookup = (ctx.session as { get?: unknown }).get
          if (typeof sessionLookup !== "function") return Effect.succeed(null)
          return Effect.catch(
            ctx.session.get({ sessionID: sessionID as never }),
            (error) =>
              Effect.sync(() => {
                console.warn(
                  "[opencode-vcc-compaction] fork lineage lookup failed; checking inherited checkpoint markers:",
                  error,
                )
                return null
              }),
          )
        })(),
        (info) => {
          const fork = forkLineageOf(info)
          if (fork === null) return Effect.succeed(quarantineColdStart(messages, "no fork lineage"))
          return Effect.flatMap(
            readStored(fork.parent, "fork parent snapshot"),
            (parentStored) => {
              const inheritedNamespace = inheritedNamespaceOf(messages)
              const inheritedScan = scanInheritedCheckpointReferences(messages as never)
              const hasInheritedCheckpoint = inheritedScan.status !== "none"
                || inheritedScan.checkpointPresent === true
              // A checkpoint carried in the child's request but no namespace
              // token cannot prove it shares the parent's origin; fail closed
              // instead of treating a legacy/imported child as a local fork.
              const expectedNamespace = hasInheritedCheckpoint
                ? (inheritedNamespace ?? "")
                : inheritedNamespace
              const readySeed = (readyPlan: {
                messages: unknown
                namespace: string
                nextSeq: number
                nextCheckpointOrdinal: number
              }): Effect.Effect<SnapshotStart, never, never> => {
                const seedMessages = rekeySeedMessages(readyPlan.messages, messages)
                return Effect.succeed({
                  messages: seedMessages,
                  meta: { nextSeq: readyPlan.nextSeq, nextCheckpointOrdinal: readyPlan.nextCheckpointOrdinal },
                  skip: false as const,
                  lineage: {
                    kind: "seeded",
                    namespace: readyPlan.namespace,
                    parent: fork.parent,
                    boundary: fork.boundary,
                    seededSeqs: [...new Set((seedMessages as Array<{ vccSeq?: unknown }>)
                      .map((message) => message?.vccSeq)
                      .filter((seq): seq is number => typeof seq === "number" && Number.isSafeInteger(seq)))].sort((a, b) => a - b),
                  },
                })
              }
              const handlePlan = (plan: ReturnType<typeof planForkSeed>): Effect.Effect<SnapshotStart, never, never> => {
                if (plan.status === "ready") return readySeed(plan)
                if (plan.refuseNumberedRecall === true) {
                  console.warn(
                    "[opencode-vcc-compaction] fork parent snapshot already refused numbered recall; disabling numbered recall for this session",
                  )
                  return Effect.succeed({
                    messages: [] as unknown,
                    meta: { nextSeq: undefined, nextCheckpointOrdinal: undefined },
                    skip: false as const,
                    lineage: {
                      kind: "seeded",
                      parent: fork.parent,
                      boundary: fork.boundary,
                      numberedRecall: false,
                    },
                  })
                }
                if (plan.reason !== "boundary message not retained") {
                  return Effect.succeed(quarantineColdStart(messages, plan.reason))
                }
                // Default latest-row forks often land on the parent's final
                // idle row, which no request observed before the snapshot was
                // written. Prove that row is still the parent's newest active
                // row and postdates the parent snapshot write; seed only the
                // entries that proof places on the active branch while keeping
                // the full parent high-water counters.
                return Effect.flatMap(
                  boundaryBeyondSnapshot(fork.parent, fork.boundary, parentStored),
                  (proof) => {
                    if (proof === null) return Effect.succeed(quarantineColdStart(messages, plan.reason))
                    const activeParent = {
                      ...(parentStored as Record<string, unknown>),
                      messages: proof.messages,
                      nextSeq: proof.nextSeq,
                      nextCheckpointOrdinal: proof.nextCheckpointOrdinal,
                    }
                    const retry = planForkSeed(activeParent as never, fork.boundary as never, expectedNamespace, {
                      boundaryBeyondSnapshot: true,
                    })
                    if (retry.status === "ready") return readySeed(retry)
                    return Effect.succeed(quarantineColdStart(messages, retry.reason))
                  },
                )
              }
              return handlePlan(planForkSeed(parentStored as never, fork.boundary as never, expectedNamespace))
            },
          )
        },
      )

    // RPC registration must never break init: a JS try/catch around
    // yield* cannot intercept Effect failures, so catch the cause
    // channel explicitly and degrade to prompt replies.
    const rpc = yield* Effect.catchCause(
      ctx.rpc.register(VccRpc, {
        get: (input) =>
          Effect.flatMap(readStored(input.sessionID, "rpc.get"), (stored) => {
            const classified = classifySnapshotStore(stored as never)
            if (classified.status !== "ready") return Effect.succeed(null)
            const candidate = classified.stored as Partial<
              Record<"version" | "messages" | "count" | "lastID" | "nextSeq" | "nextCheckpointOrdinal" | "writtenAt", unknown>
            >
            // The store only guarantees a non-empty messages array; project
            // the schema fields (or null) instead of trusting the
            // envelope, so hand-written or older shapes fail soft.
            return Effect.succeed(
              typeof candidate.version === "number" &&
                Array.isArray(candidate.messages) &&
                typeof candidate.count === "number" &&
                typeof candidate.writtenAt === "number"
                ? {
                    version: candidate.version,
                    messages: candidate.messages,
                    count: candidate.count,
                    ...(typeof candidate.lastID === "string" ? { lastID: candidate.lastID } : {}),
                    ...(typeof candidate.nextSeq === "number" ? { nextSeq: candidate.nextSeq } : {}),
                    ...(typeof candidate.nextCheckpointOrdinal === "number" ? { nextCheckpointOrdinal: candidate.nextCheckpointOrdinal } : {}),
                    writtenAt: candidate.writtenAt,
                  }
                : null,
            )
          }),
      }),
      (cause) =>
        Effect.flatMap(
          Effect.sync(() => {
            console.warn("[opencode-vcc-compaction] rpc unavailable; /vcc-* replies fall back to prompt:", cause)
          }),
          () => Effect.succeed(null),
        ),
    )
    const emitReply: ((payload: ReplyPayload) => Effect.Effect<void, unknown>) | null =
      rpc === null ? null : (payload) => rpc.events.emit(VCC_REPLY_EVENT, payload)

    // Primary path emits the reply event for the TUI companion (silent,
    // no wake). Fallbacks keep output visible: emit failure or missing
    // RPC revert to session.prompt (visible + wakes, 0.2.0 behavior).
    // The host passes `input.prompt` as `{ text }`; normalize a plain
    // string too so a host-shape change degrades to working, not to a
    // permanent usage error.
    const promptText = (input: { prompt: unknown }) =>
      typeof input.prompt === "string" ? input.prompt : ((input.prompt as { text?: unknown })?.text ?? "")

    const reply = (input: { sessionID: string; delivery?: SessionInbox.Delivery }, command: string, text: string) =>
      emitReply === null
        ? ctx.session.prompt({
            sessionID: input.sessionID as never,
            text,
            delivery: input.delivery,
          })
        : Effect.catch(
            emitReply(buildReplyPayload(input.sessionID, command, text)),
            (error) =>
              Effect.flatMap(
                Effect.sync(() => {
                  console.warn("[opencode-vcc-compaction] reply emit failed; falling back to prompt:", error)
                }),
                () =>
                  ctx.session.prompt({
                    sessionID: input.sessionID as never,
                    text,
                    delivery: input.delivery,
                  }),
              ),
          )

    // Query host active context fresh at compaction-hook entry (fail-soft).
    // Resolves projected row ids so slice detection never depends on `lastContextIds`
    // freshness/LRU residency and never re-reads a baseline mutated mid-await.
    const resolveLiveContextIds = (sessionID: unknown): Effect.Effect<string[] | undefined, never, never> => {
      const lookup = (ctx.session as { context?: unknown }).context
      if (typeof sessionID !== "string" || sessionID === "" || typeof lookup !== "function") {
        return Effect.succeed(undefined)
      }
      return Effect.catch(
        Effect.map(
          (lookup as (input: { sessionID: string }) => Effect.Effect<unknown, unknown>).call(ctx.session, {
            sessionID,
          }),
          (value) => {
            const rows = activeContextListOf(value)
            return rows === null ? undefined : liveRowIdsOf(rows)
          },
        ),
        (error) =>
          Effect.sync(() => {
            console.warn("[opencode-vcc-compaction] live context lookup for slice detection failed; using context-hook fallback:", error)
            return undefined
          }),
      )
    }
    const remember = (
      sessionID: unknown,
      messages: unknown,
      liveIds?: string[],
    ): Effect.Effect<RememberedSnapshot, never, never> => {
      const transaction = Effect.catch(
        Effect.flatMap(
          Effect.sync(() => {
            if (typeof sessionID !== "string" || sessionID === "") {
              console.warn("[opencode-vcc-compaction] snapshot skipped: missing sessionID")
              return null
            }
            return {
              key: sessionID,
              cached: touchSeen(sessionID),
              liveIds,
              contextIds: contextIdsFor(sessionID),
            }
          }),
          (started) => {
            if (started === null) return Effect.succeed(undefined)
            const { key, cached, liveIds, contextIds } = started
            // Merge source for append-across-compactions: the in-memory
            // prefix when this session already wrote in this process
            // lifetime, else one storage read (cold start). Only genuine
            // absence initializes from the current window. A failed/malformed
            // existing value skips the write so it cannot erase the prefix.
            const prevSource: Effect.Effect<
              { messages: unknown; meta: unknown; lineage: unknown; skip: boolean },
              never,
              never
            > =
              cached !== undefined
                ? Effect.succeed({
                    messages: cached.messages,
                    meta: { nextSeq: cached.nextSeq, nextCheckpointOrdinal: cached.nextCheckpointOrdinal },
                    lineage: cached.lineage,
                    skip: false as const,
                  })
                : Effect.flatMap(
                    Effect.catch(
                      Effect.map(
                        ctx.storage.get(`${SNAPSHOT_KEY_PREFIX}${key}`),
                        (stored) => {
                          const parsed = classifySnapshotMergeSource(stored)
                          if (parsed.status === "failed") {
                            console.warn("[opencode-vcc-compaction] snapshot previous read invalid; skipping write")
                            return { kind: "skip" as const }
                          }
                          if (parsed.status === "absent") return { kind: "absent" as const }
                          const envelope = stored as Record<string, unknown>
                          const lineage =
                            envelope.lineage !== null && typeof envelope.lineage === "object"
                              ? envelope.lineage
                              : undefined
                          return {
                            kind: "ready" as const,
                            messages: parsed.messages,
                            meta: {
                              nextSeq: typeof envelope.nextSeq === "number" ? envelope.nextSeq : undefined,
                              nextCheckpointOrdinal:
                                typeof envelope.nextCheckpointOrdinal === "number" ? envelope.nextCheckpointOrdinal : undefined,
                            },
                            lineage,
                          }
                        },
                      ),
                      (error) =>
                        Effect.sync(() => {
                          console.warn("[opencode-vcc-compaction] snapshot previous read failed; skipping write:", error)
                          return { kind: "skip" as const }
                        }),
                    ),
                    (read): Effect.Effect<
                      { messages: unknown; meta: unknown; lineage: unknown; skip: boolean },
                      never,
                      never
                    > => {
                      if (read.kind === "skip") {
                        return Effect.succeed({
                          messages: undefined as unknown,
                          meta: undefined as unknown,
                          lineage: undefined as unknown,
                          skip: true as const,
                        })
                      }
                      if (read.kind === "ready") {
                        return Effect.succeed({
                          messages: read.messages,
                          meta: read.meta,
                          lineage: read.lineage,
                          skip: false as const,
                        })
                      }
                      return resolveAbsentSnapshotStart(key, messages)
                    },
                  )
            return Effect.flatMap(prevSource, (prev) => {
              if (prev.skip) return Effect.succeed(null)
              let retained = retainSnapshotMessages(prev.messages, messages as never, {
                maxMessages: config.snapshotMaxMessages,
                fullPayloadMessages: config.snapshotFullPayloadMessages,
              }, prev.meta as never)
              const lineage = prev.lineage
              const isPrefixSlice = computeIsPrefixSlice(messages, liveIds, contextIds)
              if (isPrefixSlice) {
                // Never persist a prev-first merge of an older slice: slice-only
                // old items would land after newer tail items in the array. Keep
                // the snapshot's message array untouched and persist only the
                // monotonic nextSeq/nextCheckpointOrdinal high-water advance so
                // any fresh seqs assigned during slice alignment are never reused.
                const prevMessages = Array.isArray(prev.messages) ? prev.messages : []
                retained = {
                  ...retained,
                  messages: prevMessages,
                  count: prevMessages.length,
                  lastID: lastMessageID(prevMessages),
                }
              }
              const decorated = {
                ...retained,
                isPrefixSlice,
                ...(lineage === undefined ? {} : { lineage }),
              }
              if (!isPrefixSlice && !snapshotNeedsWrite(cached, retained)) {
                return Effect.succeed(decorated)
              }
              const at = Date.now()
              const envelope = {
                version: retained.version,
                messages: retained.messages,
                count: retained.count,
                ...(retained.lastID === undefined ? {} : { lastID: retained.lastID }),
                nextSeq: retained.nextSeq,
                nextCheckpointOrdinal: retained.nextCheckpointOrdinal,
                writtenAt: at,
                ...(lineage === undefined ? {} : { lineage }),
              }
              const writeBytes = snapshotWriteBytes(envelope)
              // Watch stats live in their own kv key (not the envelope, so
              // recall/search/RPC readers never change shape): lazy-load once
              // per session, fold purely, persist only on new max or trip.
              const loadStats =
                cached?.statsLoaded === true
                  ? Effect.succeed(cached.stats)
                  : Effect.catch(
                      ctx.storage.get(`${WATCH_STATS_KEY_PREFIX}${key}`),
                      (error) =>
                        Effect.sync(() => {
                          console.warn("[opencode-vcc-compaction] watch stats read failed; folding from zero:", error)
                          return undefined
                        }),
                    )
              return Effect.catch(
                Effect.flatMap(loadStats, (storedStats) => {
                  const fold = updateWatchStats(storedStats, writeBytes, at)
                  const recordStats = fold.changed
                    ? Effect.catch(
                        ctx.storage.set(`${WATCH_STATS_KEY_PREFIX}${key}`, fold.stats),
                        (error) =>
                          Effect.sync(() => {
                            console.warn("[opencode-vcc-compaction] watch stats write failed:", error)
                            return undefined
                          }),
                      )
                    : Effect.void
                  return Effect.flatMap(
                    writeBytes > MAX_SNAPSHOT_WRITE_BYTES
                      ? Effect.sync(() => {
                          console.warn(
                            `[opencode-vcc-compaction] snapshot write large: session ${sessionID} count=${retained.count} ~${writeBytes} bytes (retention bound exceeded; envelope should stay O(bound))`,
                          )
                        })
                      : Effect.void,
                    () =>
                      Effect.flatMap(
                        ctx.storage.set(`${SNAPSHOT_KEY_PREFIX}${key}`, envelope as never),
                        () =>
                          Effect.flatMap(recordStats, () =>
                            Effect.sync(() => {
                              storeSeen(key, {
                                version: retained.version,
                                count: retained.count,
                                lastID: retained.lastID,
                                nextSeq: retained.nextSeq,
                                nextCheckpointOrdinal: retained.nextCheckpointOrdinal,
                                messages: retained.messages,
                                stats: fold.stats,
                                statsLoaded: true,
                                ...(lineage === undefined ? {} : { lineage }),
                              })
                              return decorated
                            }),
                          ),
                      ),
                  )
                }),
                (error) =>
                  Effect.sync(() => {
                    console.warn("[opencode-vcc-compaction] snapshot write failed:", error)
                    return undefined
                  }),
              )
            })
          },
        ),
        (error) =>
          Effect.sync(() => {
            console.warn("[opencode-vcc-compaction] snapshot build failed:", error)
            return undefined
          }),
      )
      return typeof sessionID === "string" && sessionID !== ""
        ? withSnapshotLock(sessionID, transaction)
        : transaction
    }

    // Snapshots are maintained on every turn via the context hook; the
    // compaction hook always refreshes as well (idempotent) so the compile
    // can number its nodes with the snapshot-assigned durable seqs.
    try {
      yield* ctx.session.hook("context", (event) =>
        Effect.suspend(() => {
          const sessionID = (event as { sessionID: string }).sessionID
          const messages = (event as { messages: unknown }).messages
          noteContextWindow(sessionID, messages)
          return remember(sessionID, messages).pipe(Effect.asVoid)
        }),
      )
    } catch (error) {
      console.warn("[opencode-vcc-compaction] context hook unavailable; snapshots via compaction only:", error)
    }

    yield* ctx.session.hook("compaction", (event) =>
      Effect.flatMap(
        // Always refresh the snapshot here: the refresh is idempotent
        // (identity dedupe + exact write guard) and returns the durable
        // seqs the compiler must number its nodes with. Skipping it would
        // leave the compile without snapshot-aligned numbering.
        Effect.flatMap(
          resolveLiveContextIds((event as { sessionID: string }).sessionID),
          (ids) => remember(
            (event as { sessionID: string }).sessionID,
            (event as { messages: unknown }).messages,
            ids,
          ),
        ),
        (retained) =>
          Effect.flatMap(
            Effect.sync(() => {
              // No durable numbering available (skipped/failed snapshot
              // read or failed build): a stored prefix may exist, so a
              // positionally numbered checkpoint would misalign every
              // pointer it freezes. Abstain for host fallback instead.
              if (retained === null || retained === undefined) {
                console.warn(
                  "[opencode-vcc-compaction] snapshot unavailable; leaving result unset for host fallback",
                )
                return null
              }
              return { retained } as const
            }),
            (checked) =>
              checked === null
                ? Effect.succeed(null)
                : Effect.flatMap(
                    resolveCompactionSwitch((event as { sessionID: string }).sessionID),
                    (enabled) => {
                      // Effective switch (`/vcc-compaction off` on this session
                      // or inherited from its nearest explicit ancestor): skip
                      // our summary and let the host fall back to native. Absent
                      // or unreadable switch state keeps current behavior
                      // (fail open = on); snapshots above keep running so
                      // recall/search still work when re-enabled.
                      if (enabled === false) {
                        return Effect.sync(() => {
                          console.warn(
                            "[opencode-vcc-compaction] switch off for this session (own or inherited); leaving result unset for host fallback",
                          )
                        })
                      }
                      return Effect.flatMap(
                        Effect.flatMap(
                          resolveCompactionConfig((event as { model?: unknown }).model),
                          (effectiveConfig) =>
                            Effect.sync(() => {
                              let outcome: ReturnType<typeof compileCompaction> | undefined
                              try {
                                const durable = (retained !== null && retained !== undefined
                                  && Array.isArray((retained as { rawSeqs?: unknown }).rawSeqs))
                                  ? {
                                      seqs: (retained as { rawSeqs?: unknown }).rawSeqs,
                                      ordinals: (retained as { rawOrdinals?: unknown }).rawOrdinals,
                                    }
                                  : undefined
                                const isPrefixSlice = (retained as { isPrefixSlice?: unknown }).isPrefixSlice === true
                                outcome = compileCompaction(
                                  event.messages,
                                  effectiveConfig,
                                  durable as never,
                                  isPrefixSlice ? { fullSpanSummary: true } : undefined,
                                )
                              } catch (error) {
                                console.warn("[opencode-vcc-compaction] adapter failed; leaving result unset:", error)
                                return null
                              }
                              if (outcome === undefined) {
                                console.warn(
                                  "[opencode-vcc-compaction] adapter abstained (no message id at/after the keep cut, no provider-replayable tool-pair boundary, or unsupported mixed/opaque compaction in the compiled prefix); leaving result unset for host fallback",
                                )
                                return null
                              }
                              // Validate-before-install: never install an invalid
                              // summary. Deterministic output cannot self-heal on
                              // retry, so this abstains straight to host fallback.
                              if (!isValidCompactionOutcome(outcome)) {
                                console.warn(
                                  "[opencode-vcc-compaction] compiled outcome failed validation (blank summary, blank checkpoint, unusable keepID, or invalid native window); leaving result unset for host fallback",
                                )
                                return null
                              }
                              // keptErrorWhole counts error rows refused by the cap
                              // passes; a stats-less foreign shape must not throw here.
                              const stats = outcome.stats !== null && typeof outcome.stats === "object"
                                ? (outcome.stats as Record<string, unknown>)
                                : {}
                              const keptErrorWhole = stats.keptErrorWhole
                              if (typeof keptErrorWhole === "number" && keptErrorWhole > 0) {
                                console.warn(
                                  `[opencode-vcc-compaction] fail-open: kept ${keptErrorWhole} error-diagnosis row(s) whole past the cap; successes were cut first`,
                                )
                              }
                              const snapshotLineage = (retained as { lineage?: unknown }).lineage
                              const namespace = snapshotLineage !== null && typeof snapshotLineage === "object"
                                ? (snapshotLineage as { namespace?: unknown }).namespace
                                : undefined
                              if ((retained as { isPrefixSlice?: unknown }).isPrefixSlice === true) {
                                // Non-native bridge for prefix slices: host stores `summary`
                                // as row summary and `native: undefined` selects host's
                                // `<summary>` + `<recent-context>` renderer. Omit `native` and
                                // `metadata.keepID` keys entirely so host lH keeps its anchor
                                // keepID (`{ keepID: r.keepID, ...pluginMetadata }` spread would
                                // clobber it even on a `keepID: undefined` key).
                                event.result = {
                                  summary: outcome.checkpoint,
                                  metadata: {
                                    vccRev: outcome.vccRev,
                                    vccConfigHash: outcome.vccConfigHash,
                                    ...(typeof namespace === "string" && namespace !== ""
                                      ? { vccNamespace: namespace }
                                      : {}),
                                  },
                                }
                              } else {
                                // The TUI renders only the summary, so the one-line label
                                // keeps the row collapsed. The native replacement window
                                // is self-contained: prefix checkpoint + exact keep tail.
                                // The host does not append keepID recent text on this path.
                                const nativeMessages = typeof namespace === "string" && namespace !== ""
                                  ? outcome.nativeMessages.map((message, index) => {
                                      if (index !== 0 || message === null || typeof message !== "object") return message
                                      const existing = (message as { providerMetadata?: unknown }).providerMetadata
                                      const providerMetadata = existing !== null && typeof existing === "object"
                                        ? { ...(existing as Record<string, unknown>) }
                                        : {}
                                      providerMetadata[VCC_NAMESPACE_KEY] = { namespace }
                                      return { ...message, providerMetadata }
                                    })
                                  : outcome.nativeMessages
                                event.result = {
                                  summary: outcome.summary,
                                  native: {
                                    messages: nativeMessages,
                                  },
                                  metadata: {
                                    keepID: outcome.keepID,
                                    vccRev: outcome.vccRev,
                                    vccConfigHash: outcome.vccConfigHash,
                                    ...(typeof namespace === "string" && namespace !== ""
                                      ? { vccNamespace: namespace }
                                      : {}),
                                  },
                                }
                              }
                              // Cut-history entry for `/vcc-status` (fields degrade
                              // individually at record time, so a foreign outcome
                              // shape still records its keepID and timestamp).
                              return {
                                at: Date.now(),
                                keepID: outcome.keepID,
                                rev: outcome.vccRev,
                                configHash: outcome.vccConfigHash,
                                inputMessages: Array.isArray((event as { messages: unknown }).messages)
                                  ? ((event as { messages: unknown[] }).messages.length)
                                  : -1,
                                inputTokens: outcome.inputTokens,
                                tailTokens: outcome.tailTokens,
                                tokens: stats.tokens,
                                entries: stats.entries,
                                capped: outcome.capped === true,
                                keptErrorWhole,
                                ...computeCutBodyTelemetry(
                                  outcome.checkpoint,
                                  stats,
                                  outcome.excerptedToolResults,
                                  (retained as { messages?: unknown } | null | undefined)?.messages,
                                ),
                              }
                            }),
                        ),
                        (entry) => {
                          if (entry === null) return Effect.void
                          // Cut history lives in its own kv key (never the
                          // snapshot envelope, so readers never change shape).
                          // The session lock serializes the read-fold-write so
                          // concurrent compactions cannot drop a cut or reset
                          // the cumulative tally; a failed read skips the write
                          // rather than folding from empty (which would erase
                          // the tally), and every failure path warn-and-continues.
                          const sessionID = (event as { sessionID: string }).sessionID
                          const readPrevious = Effect.catch(
                            Effect.map(
                              ctx.storage.get(cutHistoryKey(sessionID)),
                              (stored) => ({ ok: true as const, stored }),
                            ),
                            (error) =>
                              Effect.sync(() => {
                                console.warn("[opencode-vcc-compaction] cut history previous read failed; skipping write:", error)
                                return { ok: false as const }
                              }),
                          )
                          return Effect.catch(
                            withSnapshotLock(
                              sessionID,
                              Effect.flatMap(
                                readPrevious,
                                (previous) =>
                                  previous.ok
                                    ? ctx.storage.set(cutHistoryKey(sessionID), recordCutHistory(previous.stored, entry).history)
                                    : Effect.void,
                              ),
                            ),
                            (error) =>
                              Effect.sync(() => {
                                console.warn("[opencode-vcc-compaction] cut history write failed:", error)
                              }),
                          )
                        },
                      )
                    },
                ),
          ),
      ).pipe(Effect.asVoid),
    )

    try {
      yield* ctx.command.transform((editor) => {
        editor.add({
          name: "vcc-recall",
          description: "Restore exact original content from this session by (seq N), result, or checkpoint reference.",
          execute: (input) =>
            Effect.catchCause(
              Effect.flatMap(
                Effect.sync(() => parseRecallArgs(promptText(input))),
                (parsed) => {
                  if ("error" in parsed) {
                    return reply(input, "/vcc-recall", `**/vcc-recall** — ${parsed.error}`)
                  }
                  return Effect.flatMap(
                    readStored(input.sessionID, "vcc-recall"),
                    (stored) => {
                      const classified = classifySnapshotStore(stored as never)
                      if (classified.status === "failed") {
                        return reply(input, "/vcc-recall", "**/vcc-recall** — snapshot read failed, try again in a moment")
                      }
                      if (classified.status === "empty") {
                        return reply(input, "/vcc-recall", `**/vcc-recall** — ${NO_SNAPSHOT_TEXT}`)
                      }
                      const meta = classified.status === "ready" ? (classified.stored as never) : undefined
                      const resolved = resolveRecallSelections(classified.messages as never, parsed.type, parsed.id, meta)
                      if (resolved.errors.length > 0 || resolved.selections.length === 0) {
                        return Effect.flatMap(
                          recallFromSeededParent(classified.messages, meta, parsed.type, parsed.id, resolved),
                          (fallbackText) =>
                            reply(
                              input,
                              "/vcc-recall",
                              fallbackText ?? `**/vcc-recall** — ${resolved.errors.join("; ") || "nothing to recall"}`,
                            ),
                        )
                      }
                      const recalled = recallFromSnapshot(classified.messages as never, resolved.selections, undefined, meta as never)
                      return reply(input, "/vcc-recall", formatRecallReply(parsed.type, parsed.id, recalled as never))
                    },
                  )
                },
              ),
              (cause) =>
                Effect.catchCause(
                  ctx.session.prompt({
                    sessionID: input.sessionID,
                    text: "**/vcc-recall** — command failed, try again in a moment",
                    delivery: input.delivery,
                  }),
                  () =>
                    Effect.sync(() => {
                      console.warn("[opencode-vcc-compaction] vcc-recall failed:", cause)
                    }),
                ),
            ),
        })
        editor.add({
          name: "vcc-search",
          description: "Search this session's history by keyword or regex; returns (seq N) hits for /vcc-recall.",
          execute: (input) =>
            Effect.catchCause(
              Effect.flatMap(
                Effect.sync(() => parseSearchArgs(promptText(input))),
                (parsed) => {
                  if ("error" in parsed) {
                    return reply(input, "/vcc-search", `**/vcc-search** — ${parsed.error}`)
                  }
                  return Effect.flatMap(
                    readStored(input.sessionID, "vcc-search"),
                    (stored) => {
                      const classified = classifySnapshotStore(stored as never)
                      if (classified.status === "failed") {
                        return reply(input, "/vcc-search", "**/vcc-search** — snapshot read failed, try again in a moment")
                      }
                      if (classified.status === "empty") {
                        return reply(input, "/vcc-search", `**/vcc-search** — ${NO_SNAPSHOT_TEXT}`)
                      }
                      let found: ReturnType<typeof searchSnapshot>
                      try {
                        found = searchSnapshot(classified.messages as never, parsed.pattern)
                      } catch (error) {
                        return reply(
                          input,
                          "/vcc-search",
                          `**/vcc-search** — ${error instanceof Error ? error.message : String(error)}`,
                        )
                      }
                      return reply(input, "/vcc-search", formatSearchReply(parsed.pattern, found as never, snapshotHorizonSummary(classified.messages as never, classified.stored as never)))
                    },
                  )
                },
              ),
              (cause) =>
                Effect.catchCause(
                  ctx.session.prompt({
                    sessionID: input.sessionID,
                    text: "**/vcc-search** — command failed, try again in a moment",
                    delivery: input.delivery,
                  }),
                  () =>
                    Effect.sync(() => {
                      console.warn("[opencode-vcc-compaction] vcc-search failed:", cause)
                    }),
                ),
            ),
        })
        editor.add({
          name: "vcc-status",
          description: "Show opencode-vcc-compaction engine revision, config, snapshot freshness, and cut history.",
          execute: (input) =>
            Effect.catchCause(
              Effect.flatMap(
                readStored(input.sessionID, "vcc-status"),
                (stored) => {
                  const classified = classifySnapshotStore(stored as never)
                  if (classified.status === "failed") {
                    return reply(input, "/vcc-status", "**/vcc-status** — snapshot read failed, try again in a moment")
                  }
                  return Effect.flatMap(
                    readStored(input.sessionID, "vcc-compaction-switch", SWITCH_KEY_PREFIX),
                    (switchStored) => {
                      const switched = classifySwitchStore(switchStored as never)
                      return Effect.flatMap(
                        readStored(input.sessionID, "vcc-status-cuts", CUT_HISTORY_KEY_PREFIX),
                        (cutsStored) => {
                          const cutHistory = classifyCutHistory(cutsStored as never)
                          return reply(
                            input,
                            "/vcc-status",
                            formatStatusText(
                              classified.status === "ready" ? classified.stored as never : undefined,
                              config as never,
                              COMPILER_REV as string,
                              Date.now(),
                              switched.status === "ready" ? switched.enabled : undefined,
                              // A failed cuts read renders its own line (never
                              // "none recorded yet"); only an unread key omits.
                              cutHistory.status === "ready" ? cutHistory.cuts : null,
                              cutHistory.status === "ready" ? cutHistory.totals : undefined,
                            ),
                          )
                        },
                      )
                    },
                  )
                },
              ),
              (cause) =>
                Effect.catchCause(
                  ctx.session.prompt({
                    sessionID: input.sessionID,
                    text: "**/vcc-status** — command failed, try again in a moment",
                    delivery: input.delivery,
                  }),
                  () =>
                    Effect.sync(() => {
                      console.warn("[opencode-vcc-compaction] vcc-status failed:", cause)
                    }),
                ),
            ),
        })
        editor.add({
          name: "vcc-compaction",
          description: "Turn deterministic compaction on|off for this session (bare reports state).",
          execute: (input) =>
            Effect.catchCause(
              Effect.flatMap(
                Effect.sync(() => parseSwitchArgs(promptText(input))),
                (parsed) => {
                  if ("error" in parsed) {
                    return reply(input, "/vcc-compaction", `**/vcc-compaction** — ${parsed.error}`)
                  }
                  return Effect.flatMap(
                    readStored(input.sessionID, "vcc-compaction", SWITCH_KEY_PREFIX),
                    (stored) => {
                      const switched = classifySwitchStore(stored as never)
                      if (switched.status === "failed") {
                        return reply(input, "/vcc-compaction", "**/vcc-compaction** — switch read failed, try again in a moment")
                      }
                      if (parsed.action === "query") {
                        return reply(
                          input,
                          "/vcc-compaction",
                          `**/vcc-compaction** — compaction is ${switched.enabled ? "on" : "off"} for this session`,
                        )
                      }
                      const next = {
                        version: SWITCH_VERSION,
                        enabled: parsed.action === "on",
                        writtenAt: Date.now(),
                      }
                      return Effect.flatMap(
                        Effect.catch(
                          ctx.storage.set(switchKey(input.sessionID), next),
                          (error) =>
                            Effect.sync(() => {
                              console.warn("[opencode-vcc-compaction] switch write failed:", error)
                              return { __vccWriteFailed: true as const }
                            }),
                        ),
                        (written) =>
                          typeof written === "object" && written !== null && "__vccWriteFailed" in written
                            ? reply(input, "/vcc-compaction", "**/vcc-compaction** — switch write failed, try again in a moment")
                            : reply(
                                input,
                                "/vcc-compaction",
                                `**/vcc-compaction** — compaction is now ${next.enabled ? "on" : "off"} for this session${next.enabled ? "" : " (hook abstains; snapshots keep running)"}`,
                              ),
                      )
                    },
                  )
                },
              ),
              (cause) =>
                Effect.catchCause(
                  ctx.session.prompt({
                    sessionID: input.sessionID,
                    text: "**/vcc-compaction** — command failed, try again in a moment",
                    delivery: input.delivery,
                  }),
                  () =>
                    Effect.sync(() => {
                      console.warn("[opencode-vcc-compaction] vcc-compaction failed:", cause)
                    }),
                ),
            ),
        })
      })
    } catch (error) {
      console.warn("[opencode-vcc-compaction] command API unavailable; /vcc-* commands not registered:", error)
    }

    // Model-callable recall/search (namespaced to avoid collisions). Same
    // snapshot readers as the slash commands, but results return directly
    // to the model instead of the TUI event channel. Registration is
    // best-effort: a missing tool API must never break init.
    try {
      yield* ctx.tool.transform((editor) => {
        if (editor.get("vcc_recall") === undefined) {
          editor.add({
            name: "vcc_recall",
            description: "Restore retained session history by exact args {type, id}: type \"seq\" + id \"3-7\" for durable (seq N) pointers (prefer seq, not result, for seq numbers); type \"result\" + id \"3\" for result K refs; type \"checkpoint\" + id \"1\" for checkpoint ordinals. For very long messages that budget-truncate, add optional query (literal case-insensitive substring, max 500 chars) and/or offset (non-negative char offset into projected text) to receive a [window: seq N chars A-B of L] slice and next offset (query alone starts a long forward slice; add contextChars 0-4000 for a tight +-contextChars window around each match). Expired seqs fail closed; never guess. Code mode: await tools.vcc_recall({type, id, ...}) returns a string (or null) of recalled text, NOT an object; return that string directly.",
            options: { codemode: { pinned: true } },
            input: Schema.Struct({
              type: Schema.Literals(["seq", "result", "checkpoint"]).annotate({ description: "\"seq\" for durable seq numbers/ranges in id; \"result\" for result-pointer ordinal in id; \"checkpoint\" for checkpoint ordinal in id." }),
              id: Schema.String.annotate({ description: "For type \"seq\": durable seq or range like \"4\" or \"3-7\" (not a result ordinal). For type \"result\" or \"checkpoint\": ordinal like \"3\"." }),
              query: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(500)))).annotate({ description: "Optional literal case-insensitive substring (not regex; 1-500 chars) to seek the first match at or after offset. Default is a long forward slice (up to ~24k chars / budget, from up to 240 chars before the match) for forward paging — pass contextChars instead when you want a tight window around each match." }),
              contextChars: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)), Schema.check(Schema.isLessThanOrEqualTo(4000)))).annotate({ description: "Optional integer 0-4000 (requires query): emit a tight symmetric window of up to contextChars chars before and after the first query match per recalled message (0 = exact match text only) instead of the default long forward slice. Safe for checking a seq range in one call without pulling full bodies." }),
              offset: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))).annotate({ description: "Optional non-negative UTF-16 char offset into projected message text (excluding [seq N: role] header) to start reading, or to start query search from. Pass the returned next offset to page without gaps." }),
            }),
            execute: (input, context) =>
              Effect.catch(
                Effect.flatMap(
                  readStored(context.sessionID, "vcc_recall"),
                  (stored) => {
                    const typedInput = input as { type: string; id: string; query?: string; offset?: number; contextChars?: number }
                    const windowOptions = { query: typedInput.query, offset: typedInput.offset, contextChars: typedInput.contextChars }
                    const hasWindow = typedInput.query !== undefined || typedInput.offset !== undefined || typedInput.contextChars !== undefined
                    const classified = classifySnapshotStore(stored as never)
                    if (classified.status === "failed") {
                      return Effect.succeed({ content: "snapshot read failed, try again in a moment" })
                    }
                    if (classified.status !== "ready") {
                      return Effect.succeed({ content: NO_SNAPSHOT_TEXT })
                    }
                    const meta = classified.stored as never
                    const resolved = resolveRecallSelections(classified.messages as never, (input as { type: string }).type, (input as { id: string }).id, meta)
                    if (resolved.errors.length > 0 || resolved.selections.length === 0) {
                      return Effect.flatMap(
                        hasWindow
                          ? Effect.succeed(undefined)
                          : recallFromSeededParent(classified.messages, meta, (input as { type: string }).type, (input as { id: string }).id, resolved),
                        (fallbackText) => Effect.succeed({ content: fallbackText ?? (resolved.errors.join("; ") || "nothing to recall") }),
                      )
                    }
                    const recalled = recallFromSnapshot(classified.messages as never, resolved.selections, undefined, meta as never, windowOptions)
                    return Effect.succeed({ content: formatRecallReply((input as { type: string }).type, (input as { id: string }).id, recalled as never) })
                  },
                ),
                (error: unknown) =>
                  Effect.succeed({ content: `vcc_recall failed: ${error instanceof Error ? error.message : String(error)}` }),
              ),
          })
        }
        if (editor.get("vcc_search") === undefined) {
          editor.add({
            name: "vcc_search",
            description: "Search retained session history by keyword or regex. Exact input is {pattern: \"...\"} plus optional afterSeq (key is pattern, NOT query); code-mode: await tools.vcc_search({pattern: \"...\"}) returns a string (or null), not an object — return that string directly. Returns durable (seq N) hits for vcc_recall. To page all matching events past one page's hit/token budget: start with {pattern}, then pass afterSeq = the returned next afterSeq number (or the advertised afterSeq from the first non-paged reply) until the reply says 'no next afterSeq'. Completeness is over retained snapshot only (see horizon scope note when partial); aged tool bodies and evicted seqs never match. Prefer plain keywords and simple regexes (patterns run synchronously). Optional allOf (1-8 non-whitespace literal substrings, 1-500 chars, lowercase substring match like keyword pattern) restricts hits to events that ALSO contain every allOf term anywhere in their projected body (different lines allowed; projected body includes [tool-call name] headers) — finds cross-line AND matches in ONE call instead of searching then recalling many candidates to verify; repeat the same pattern and allOf when passing afterSeq. Optional contextLines (integer 0-10, default 0 = matching lines only, byte-identical) also renders up to contextLines surrounding non-matching same-event neighbor lines around shown matches as N- (matches stay N:; never crosses events; included whole-block only when budget also fits them so match lines keep priority) — useful with allOf to read adjacent field lines without a follow-up vcc_recall; pass the same contextLines on afterSeq pages. Tip: to return an identifier on a header line directly, put its label in pattern and other tokens in allOf.",
            options: { codemode: { pinned: true } },
            input: Schema.Struct({
              pattern: Schema.String.annotate({ description: "Keyword or simple regex to search for (argument key must be pattern, not query)." }),
              afterSeq: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))).annotate({ description: "Optional exclusive durable seq lower bound from a previous vcc_search next afterSeq (or first-page afterSeq=) receipt; returns matching events with seq > afterSeq in ascending seq order with a page receipt (next afterSeq=N or no next afterSeq). Omit for the first page." }),
              allOf: Schema.optional(Schema.Array(Schema.String.pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(500)))).pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(8)))).annotate({ description: "Optional 1-8 non-whitespace literal (not regex) substrings, 1-500 chars each, matched by lowercase substring (same rule as keyword pattern, not full Unicode regex fold); CR is ignored. Event must match pattern on some line AND contain every allOf term anywhere in its projected message body (different lines allowed; body includes [tool-call name] headers, not tool-result names). Ideal for cross-line conjunction in one call without vcc_recall fan-out; put an ID label in pattern to print IDs directly." }),
              contextLines: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)), Schema.check(Schema.isLessThanOrEqualTo(10)))).annotate({ description: "Optional integer 0-10 number of surrounding non-matching same-event lines included around shown matches (default 0 = matching lines only, byte-identical). Context lines use N- prefix vs N: for matches (pattern-matching lines beyond the 10-line display cap are omitted from context), never cross event boundaries, and are included whole-block only when remaining budget fits them without cutting that block (per-block fallback to match-only; earlier enriched hits still spend the shared page budget so later hits can be cut sooner, though a full afterSeq walk still enumerates all matching seqs). Combines with allOf and afterSeq paging (pass the same contextLines on pages)." }),
            }),
            execute: (input, context) =>
              Effect.catch(
                Effect.flatMap(
                  readStored(context.sessionID, "vcc_search"),
                  (stored) => {
                    const classified = classifySnapshotStore(stored as never)
                    if (classified.status === "failed") {
                      return Effect.succeed({ content: "snapshot read failed, try again in a moment" })
                    }
                    if (classified.status !== "ready") {
                      return Effect.succeed({ content: NO_SNAPSHOT_TEXT })
                    }
                    try {
                      const typedSearch = input as { pattern: string; afterSeq?: number; allOf?: string[]; contextLines?: number }
                      const found = searchSnapshot(classified.messages as never, typedSearch.pattern, {}, { afterSeq: typedSearch.afterSeq, allOf: typedSearch.allOf, contextLines: typedSearch.contextLines })
                      return Effect.succeed({ content: formatSearchReply(typedSearch.pattern, found as never, snapshotHorizonSummary(classified.messages as never, classified.stored as never)) })
                    } catch (error) {
                      return Effect.succeed({ content: `vcc_search failed: ${error instanceof Error ? error.message : String(error)}` })
                    }
                  },
                ),
                (error: unknown) =>
                  Effect.succeed({ content: `vcc_search failed: ${error instanceof Error ? error.message : String(error)}` }),
              ),
          })
        }
      })
    } catch (error) {
      console.warn("[opencode-vcc-compaction] tool API unavailable; vcc_recall/vcc_search not registered:", error)
    }
  }),
})

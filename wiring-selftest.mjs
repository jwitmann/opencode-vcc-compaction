/**
 * Plugin wiring self-test: real Plugin.effect with a stubbed host context.
 * Exercises snapshot cold reads, concurrent remember transactions, and the
 * session LRU through the registered context/compaction hooks. No host/network.
 *
 * Run: `node wiring-selftest.mjs` (exit 0 = pass, nonzero = fail).
 */
import { Effect } from "effect";
import plugin from "./index.ts";

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok: ${name}`);
    return;
  }
  failures += 1;
  console.error(`FAIL: ${name}${detail === undefined ? "" : `\n  ${JSON.stringify(detail)}`}`);
}

const text = (id, value) => ({ id, role: "user", content: [{ type: "text", text: value }] });
const snapshotKey = (sessionID) => `vcc-snapshot/${sessionID}`;

async function makeHarness(options = {}, handlers = {}) {
  const store = handlers.store ?? new Map();
  const writes = [];
  const gets = [];
  const hooks = [];
  const commands = [];
  const tools = [];
  const ctx = {
    options,
    storage: {
      get(key) {
        gets.push(key);
        return handlers.get ? handlers.get(key, store) : Effect.succeed(store.get(key));
      },
      set(key, value) {
        writes.push({ key, value });
        if (handlers.set) return handlers.set(key, value, store);
        return Effect.sync(() => {
          store.set(key, value);
        });
      },
    },
    rpc: {
      register: () => Effect.succeed({ events: { emit: () => Effect.void } }),
    },
    session: {
      hook(name, fn) {
        hooks.push({ name, fn });
        return Effect.void;
      },
      get(input) {
        if (handlers.sessionGet) return handlers.sessionGet(input);
        return Effect.succeed({ id: input.sessionID, parentID: handlers.parents?.get(input.sessionID) });
      },
      prompt: () => Effect.void,
    },
    command: {
      transform(fn) {
        fn({ add: (definition) => commands.push(definition) });
        return Effect.void;
      },
    },
    tool: {
      transform(fn) {
        fn({
          get: (id) => tools.find((tool) => tool.name === id),
          add: (definition) => tools.push(definition),
        });
        return Effect.void;
      },
    },
  };
  await Effect.runPromise(plugin.effect(ctx));
  const context = hooks.find((hook) => hook.name === "context");
  const compaction = hooks.find((hook) => hook.name === "compaction");
  return {
    store,
    writes,
    gets,
    commands,
    tools,
    context(sessionID, messages) {
      return Effect.runPromise(context.fn({ sessionID, messages }));
    },
    compact(sessionID, messages) {
      const event = { sessionID, messages };
      return Effect.runPromise(compaction.fn(event)).then(() => event);
    },
  };
}

// A genuinely absent snapshot initializes normally.
{
  const harness = await makeHarness();
  await harness.context("absent", [text("a", "first")]);
  check("absent cold read initializes the snapshot", harness.store.get(snapshotKey("absent"))?.count === 1);
  check("plugin registers context, compaction, and all commands", harness.commands.length === 4);
  check("plugin registers namespaced model tools", JSON.stringify(harness.tools.map((tool) => tool.name).sort()) === JSON.stringify(["vcc_recall", "vcc_search"]), harness.tools.map((tool) => tool.name));
  const recall = harness.tools.find((tool) => tool.name === "vcc_recall");
  const result = await Effect.runPromise(recall.execute({ type: "seq", id: "1" }, { sessionID: "absent" }));
  check("vcc_recall tool restores retained content", typeof result.content === "string" && result.content.includes("first"), result);
  const expired = await Effect.runPromise(recall.execute({ type: "seq", id: "999" }, { sessionID: "absent" }));
  check("vcc_recall tool fails closed on unknown seqs", expired.content.includes("not found") || expired.content.includes("expired"), expired);
  const search = harness.tools.find((tool) => tool.name === "vcc_search");
  const hit = await Effect.runPromise(search.execute({ pattern: "first" }, { sessionID: "absent" }));
  check("vcc_search tool returns durable seq hits", hit.content.includes("[seq 1"), hit);
  const miss = await Effect.runPromise(search.execute({ pattern: "zzz-no-such-needle" }, { sessionID: "absent" }));
  check("vcc_search tool reports zero-match patterns", miss.content.includes("0 matching event(s)"), miss);
  const failing = await makeHarness({}, {
    get: (_key) => Effect.fail(new Error("transient storage failure")),
  });
  await failing.context("boot", [text("b", "boot")]);
  const failedRecall = await Effect.runPromise(failing.tools.find((tool) => tool.name === "vcc_recall").execute({ type: "seq", id: "1" }, { sessionID: "boot" }));
  check("vcc_recall tool reports storage failures distinctly", failedRecall.content.includes("snapshot read failed"), failedRecall);
}

// Fresh id-less content at a fixed count/lastID cap must still refresh storage.
{
  const key = snapshotKey("cap-refresh");
  const result = (id, value) => ({ role: "tool", content: [{ type: "tool-result", id, name: "read", result: { type: "text", value } }] });
  const harness = await makeHarness({ snapshotMaxMessages: 2, snapshotFullPayloadMessages: 2 });
  await harness.context("cap-refresh", [result("old-call", "old body"), text("z", "last")]);
  await harness.context("cap-refresh", [result("fresh-call", "fresh body"), text("z", "last")]);
  const stored = harness.store.get(key);
  const serialized = JSON.stringify(stored?.messages);
  check("fixed-cap id-less append refreshes stored content", serialized.includes("fresh body") && !serialized.includes("old body"), stored);
  check("fixed-cap id-less append writes despite unchanged count and lastID", stored?.count === 2 && stored?.lastID === "z"
    && harness.writes.filter((write) => write.key === key).length === 2);
}

// A transient read error must not authorize replacing an existing snapshot.
{
  const key = snapshotKey("failed");
  const existing = { version: 1, messages: [text("old", "prefix")], count: 1, lastID: "old", writtenAt: 1 };
  const harness = await makeHarness({}, {
    store: new Map([[key, existing]]),
    get: (key, store) => key === snapshotKey("failed")
      ? Effect.fail(new Error("transient storage failure"))
      : Effect.succeed(store.get(key)),
  });
  await harness.context("failed", [text("new", "replacement")]);
  check("failed cold read skips the replacement write", harness.store.get(key) === existing);
  check("failed cold read emits no snapshot write", harness.writes.filter((write) => write.key === key).length === 0);
  // Compacting without durable numbering must abstain rather than install a
  // positionally numbered checkpoint over the preserved durable prefix.
  const event = await harness.compact("failed", [text("new", "replacement"), text("tail", "tail turn")]);
  check("compaction after a skipped snapshot read abstains", event.result === undefined, event.result);
  check("compaction after a skipped read preserves storage", harness.store.get(key) === existing);
}

// Malformed existing storage is not the same as an absent first write.
{
  const key = snapshotKey("malformed");
  const harness = await makeHarness({}, { store: new Map([[key, "not-a-snapshot"]]) });
  await harness.context("malformed", [text("new", "replacement")]);
  check("malformed cold read preserves the existing value", harness.store.get(key) === "not-a-snapshot");
  check("malformed cold read emits no snapshot write", harness.writes.filter((write) => write.key === key).length === 0);
}

// Force both callers to observe the same prefix before either can write.
// Without a keyed lock the last writer loses one observation; with the lock
// the second caller reads the first caller's committed union instead.
{
  const key = snapshotKey("race");
  const existing = { version: 1, messages: [text("base", "base")], count: 1, lastID: "base", writtenAt: 1 };
  const firstRead = {};
  firstRead.promise = new Promise((resolve) => {
    firstRead.resolve = resolve;
  });
  let reads = 0;
  const harness = await makeHarness({}, {
    store: new Map([[key, existing]]),
    get: (key, store) => {
      if (key !== snapshotKey("race")) return Effect.succeed(store.get(key));
      reads += 1;
      const observed = store.get(key);
      return reads === 1
        ? Effect.promise(() => firstRead.promise.then(() => observed))
        : Effect.succeed(observed);
    },
  });
  const left = harness.context("race", [text("base", "base"), text("left", "left")]);
  const right = harness.context("race", [text("base", "base"), text("right", "right")]);
  await new Promise((resolve) => setImmediate(resolve));
  firstRead.resolve();
  await Promise.all([left, right]);
  const messages = harness.store.get(key)?.messages ?? [];
  const ids = messages.map((message) => message.id);
  check("concurrent remember calls preserve both observations", ids.includes("left") && ids.includes("right"), ids);
  check("concurrent remember calls preserve the shared prefix", ids[0] === "base", ids);
}

// Independent session locks: B must not wait behind A's suspended storage read.
{
  const keyA = snapshotKey("slow-a");
  const keyB = snapshotKey("fast-b");
  const firstRead = {};
  firstRead.promise = new Promise((resolve) => {
    firstRead.resolve = resolve;
  });
  const harness = await makeHarness({}, {
    get: (key, store) => key === keyA
      ? Effect.promise(() => firstRead.promise.then(() => store.get(key)))
      : Effect.succeed(store.get(key)),
  });
  const slow = harness.context("slow-a", [text("a", "slow")]);
  await new Promise((resolve) => setImmediate(resolve));
  const fast = harness.context("fast-b", [text("b", "fast")]);
  await new Promise((resolve) => setImmediate(resolve));
  check("an unrelated session progresses while another is suspended", harness.store.get(keyB)?.count === 1);
  firstRead.resolve();
  await Promise.all([slow, fast]);
  check("suspended and unrelated sessions both commit", harness.store.get(keyA)?.count === 1 && harness.store.get(keyB)?.count === 1);
}

// Recency: s1 is touched, so s2 is the eviction victim. Compacting s2 after
// eviction must take the cold rebuild path rather than skipping remember.
{
  const harness = await makeHarness({ snapshotMaxSessions: 2 });
  await harness.context("s1", [text("s1-a", "s1 a")]);
  await harness.context("s2", [text("s2-a", "s2 a")]);
  await harness.context("s1", [text("s1-a", "s1 a"), text("s1-b", "s1 b")]);
  await harness.context("s3", [text("s3-a", "s3 a")]);
  const event = await harness.compact("s2", [text("s2-a", "s2 a"), text("s2-b", "s2 b")]);
  const ids = (harness.store.get(snapshotKey("s2"))?.messages ?? []).map((message) => message.id);
  check("LRU compaction after eviction reloads and appends", ids.includes("s2-a") && ids.includes("s2-b"), ids);
  check("LRU compaction still installs a deterministic result", event.result?.native?.messages?.length === 1);
}

// Parent switch off is inherited by child sessions (subagent children have no
// command surface, so a parent's off must reach them).
{
  const store = new Map([["vcc-switch/parent", { version: 1, enabled: false, writtenAt: 1 }]]);
  const harness = await makeHarness({}, { store, parents: new Map([["child", "parent"]]) });
  await harness.context("child", [text("c1", "child turn")]);
  const event = await harness.compact("child", [text("c1", "child turn"), text("c2", "child tail")]);
  check("child inherits parent switch off", event.result === undefined, event.result);
}

// Nested child: a keyless parent does not reset the grandparent's off.
{
  const store = new Map([["vcc-switch/grand", { version: 1, enabled: false, writtenAt: 1 }]]);
  const harness = await makeHarness({}, {
    store,
    parents: new Map([["parent", "grand"], ["child", "parent"]]),
  });
  await harness.context("child", [text("c1", "child turn")]);
  const event = await harness.compact("child", [text("c1", "child turn"), text("c2", "child tail")]);
  check("child inherits through keyless parent to grandparent off", event.result === undefined, event.result);
}

// No switch anywhere keeps current behavior (on).
{
  const harness = await makeHarness();
  await harness.context("plain", [text("p1", "plain turn")]);
  const event = await harness.compact("plain", [text("p1", "plain turn"), text("p2", "plain tail")]);
  check("session with no switch defaults on", event.result?.native?.messages?.length === 1, event.result);
}

// Parent lookup failure fails open to on.
{
  const store = new Map([["vcc-switch/parent", { version: 1, enabled: false, writtenAt: 1 }]]);
  const harness = await makeHarness({}, {
    store,
    parents: new Map([["child", "parent"]]),
    sessionGet: () => Effect.fail(new Error("session lookup failed")),
  });
  await harness.context("child", [text("c1", "child turn")]);
  const event = await harness.compact("child", [text("c1", "child turn"), text("c2", "child tail")]);
  check("parent lookup failure fails open to on", event.result?.native?.messages?.length === 1, event.result);
}

// Parent cycles stop walking and fail open to on.
{
  const harness = await makeHarness({}, { parents: new Map([["child", "child"]]) });
  await harness.context("child", [text("c1", "child turn")]);
  const event = await harness.compact("child", [text("c1", "child turn"), text("c2", "child tail")]);
  check("parent cycle stops and defaults on", event.result?.native?.messages?.length === 1, event.result);
}

if (failures > 0) {
  console.error(`wiring selftest FAILED: ${failures} case(s)`);
  process.exit(1);
}
console.log("wiring selftest passed");

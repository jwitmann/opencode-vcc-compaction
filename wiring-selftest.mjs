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
      prompt: () => Effect.void,
    },
    command: {
      transform(fn) {
        fn({ add: (definition) => commands.push(definition) });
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

if (failures > 0) {
  console.error(`wiring selftest FAILED: ${failures} case(s)`);
  process.exit(1);
}
console.log("wiring selftest passed");

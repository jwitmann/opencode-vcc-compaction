# DSH Handoff — `compileRegion` Phase B summary-marker cap overshoot

Date: 2027-01-02. Target repo: `~/dsh-compaction-vcc` (`dsh-compaction-vcc`).
Audience: an agent (or maintainer) working inside `dsh-compaction-vcc` who does
**not** need any other repository to reproduce, verify, or ship this fix.

## 1. Summary

`compileRegion` in `src/compiler.js` overshoots `config.maxTokens` after Phase B
elision even when ordinary, non-marker content rows remain to be elided — and in
the same cuts it can wipe out the newest closing text behind a bare recall marker.
The cause is that Phase B's drop loop exits once `stats.tokens <= maxTokens`, then
**unshifts its own summary marker afterwards without re-checking `maxTokens`**, and
Last Resort only fits the **newest** entry (`entries.at(-1)`).

This fix was verified on isolated copies of the target repo (never editing the
user's `~/dsh-compaction-vcc` working tree and never running any remote command):

- Bug reproduced on local `main` / `upstream/main` (`2472f73`, package `2.3.0`).
- Bug also reproduced on open PR branch `fix/tool-result-excerpt-budget` (`708ae12`).
- Verified fix diff below passes `git apply --check` on **both** `2472f73` and
  `708ae12`, and passes DSH's tests, syntax check, type declaration check, Biome
  lint, and `jscpd` duplicate gate on a patched `2472f73` copy.

### Measured before/after (upstream `2472f73` `src/compiler.js`)

Fixture: 30 tool-call/tool-result pairs (seqs 100–159) + one final user question
(seq 200: `"final question here"`), `textTokens: 8, userTextTokens: 8,
toolCallTokens: 8, toolResultExcerptTokens: 16`.

Before (unpatched):

| `maxTokens` | `stats.tokens` | Cap holds? | Entries | Newest question verbatim? |
|---:|---:|:---|---:|:---|
| 120 | 133 | no | 9 | **no** (bare middle-elided marker) |
| 130 | 129 | yes | 9 | yes |
| 140 | 146 | no | 10 | **no** |
| 150 | 165 | no | 11 | **no** |
| 160 | 165 | no | 11 | **no** |
| 180 | 174 | yes | 12 | yes |
| 200 | 210 | no | 14 | **no** |
| 210 | 206 | yes | 14 | yes |
| 220 | 229 | no | 15 | **no** |

After (with section 4 patch):

| `maxTokens` | `stats.tokens` | Cap holds? | Entries | Newest question verbatim? |
|---:|---:|:---|---:|:---|
| 120 | 111 | yes | 8 | yes |
| 130 | 129 | yes | 9 | yes |
| 140 | 130 | yes | 9 | yes |
| 150 | 143 | yes | 10 | yes |
| 160 | 143 | yes | 10 | yes |
| 180 | 174 | yes | 12 | yes |
| 200 | 194 | yes | 13 | yes |
| 210 | 206 | yes | 14 | yes |
| 220 | 207 | yes | 14 | yes |

Notice the worst user-facing symptom at `maxTokens: 200` before the fix: the
closing question is replaced by `[user]\n[seq 200: middle elided — recall]`
(its body is gone) **and** `stats.tokens` is still `210 > 200`, while more than
ten ordinary tool/result rows are still sitting above it.

On `708ae12` (unmerged PR branch), the same class of overshoot was also observed
with `text: \`output of f${i} ${" ".repeat(40)}\`` at `maxTokens: 200`:
`stats.tokens = 208`(`holds=false`, 12 entries).

## 2. Root cause (exact upstream locations at `2472f73`)

In `src/compiler.js` inside `compileRegion` (`:1220`):

1. Phase A loop (`:1244-1250`) drops low-value rows until `tokens <= maxTokens`,
   then unshifts its summary marker (`:1251-1256`). Phase B's loop still runs after
   this and accounts for Phase A's marker in `result.stats.tokens`, so Phase A's
   unshift is not the failing step by itself.
2. Phase B loop (`:1259-1270`) drops oldest non-marker entries while
   `entries.length > 1 && result.stats.tokens > config.maxTokens`, skipping
   `MARKER_KIND` rows and never dropping the newest entry. It exits as soon as
   `stats.tokens <= maxTokens` (or only `MARKER_KIND` rows + the newest entry
   remain).
3. **The defect (`:1271-1285`):** Phase B then builds `markerLines` —
   `[N earlier entries elided: ...]` plus one `[checkpoint N]` line per dropped
   checkpoint — unshifts that `MARKER_KIND` entry, and adds its estimated tokens
   to `result.stats.tokens` **without re-running Phase B's drop condition**.
   Typical marker cost is ~12–16 tokens (and unbounded if many `[checkpoint N]`
   lines are emitted).
4. **Why Last Resort cannot recover (`:1286-1319`):** Last Resort computes
   `othersTokens` from `entries.slice(0, -1)` and fits **only**
   `entries[entries.length - 1]` via `fitCappedNewestEntry(header, body,
   newest.seq, available)`. If `available` is small (or below the marker floor),
   `fitCappedNewestEntry` returns the bare marker or a minimal excerpt and all the
   middle non-marker rows remain untouched. Total stays above `maxTokens` while
   the newest question is sacrificed.
5. **Why the post-cap tail guard (`:1321-1363`) does not fix it:** it runs only when
   the newest entry already ends with `...(truncated from seq N)` and caps its own
   budget at `Math.min(config.maxTokens - othersTokens, estimateEntryTokens(guarded.text))`,
   so it never raises `stats.tokens` and never removes stranded middle rows.

### Cap-floor contract that MUST be preserved

Upstream JSDoc at `src/compiler.js:1213-1218` explicitly allows `stats.tokens` to
exceed `maxTokens` **only** below the floor of surviving elision markers plus the
newest entry's role header and marker. Keep that behavior:

- When a marker contains many `[checkpoint N]` lines (e.g. 24 dropped checkpoints
  make a ~48-token marker) and only that marker plus the newest entry remain,
  exceeding a tiny cap (say `maxTokens: 40`) is **expected floor behavior** — do
  **not** delete elision-summary markers or `[checkpoint N]` recall pointers to
  squeeze under tiny caps.
- The bug is only **stranding droppable non-marker rows above `maxTokens`**.

## 3. Upstream conventions to respect when applying/porting

- Markers use `kind: MARKER_KIND` where `const MARKER_KIND = "marker"` (`:1164`),
  and `MARKER_KIND` is intentionally **not** in `LOW_VALUE_KINDS` (`:1155`).
- Upstream `compileRegion` has **no** `reheaderSurvivors` pass, **no**
  `entry.error` fail-open pass, and **no** protected-tail shield (`isProtected`).
  The patch below therefore does not carry those fork-only concepts — do not add
  them to DSH.
- `fitCappedNewestEntry` (`:706`) returns a **string**, and upstream's marker text
  is `[seq ${seq}: middle elided — recall]`. This patch does not touch it.

## 4. Verified fix patch (`src/compiler.js`)

`git apply` check (read-only) succeeded on clean `2472f73` and `708ae12` trees:

```diff
--- a/src/compiler.js
+++ b/src/compiler.js
@@ -1268,9 +1268,14 @@
       elided.push(dropped);
       if (dropped.kind === "checkpoint") droppedCheckpoints.push(dropped);
     }
-    if (elided.length > 0) {
-      capped = true;
-      result.stats.elidedRows += elided.length;
+    let phaseBMarkerEntry;
+    const rebuildPhaseBMarker = () => {
+      if (phaseBMarkerEntry !== undefined) {
+        const markerIndex = entries.indexOf(phaseBMarkerEntry);
+        if (markerIndex !== -1) entries.splice(markerIndex, 1);
+        phaseBMarkerEntry = undefined;
+      }
+      if (elided.length === 0) return;
       // Dropped prior checkpoints never vanish silently: each leaves a
       // single `[checkpoint N]` line the agent can restore in full via
       // recall(type:"checkpoint", id:"N").
@@ -1280,8 +1285,30 @@
         const ref = ordinal === undefined ? `@ seq ${dropped.seq}` : String(ordinal);
         markerLines.push(`[checkpoint ${ref}]`);
       }
-      entries.unshift({ seq: elided[0].seq, text: markerLines.join("\n"), kind: MARKER_KIND });
-      result.stats.tokens += estimateEntryTokens(entries[0].text);
+      phaseBMarkerEntry = { seq: elided[0].seq, text: markerLines.join("\n"), kind: MARKER_KIND };
+      entries.unshift(phaseBMarkerEntry);
+    };
+    const sumTokens = () => entries.reduce((total, entry) => total + estimateEntryTokens(entry.text), 0);
+    if (elided.length > 0) {
+      capped = true;
+      result.stats.elidedRows += elided.length;
     }
+    rebuildPhaseBMarker();
+    result.stats.tokens = sumTokens();
+    // Phase B summary-marker unshift happens after the drop loop exits and
+    // can push tokens back over maxTokens while droppable rows remain. Keep
+    // folding non-marker content rows into elided and refreshing the marker
+    // until the budget fits or only markers and the newest entry remain.
+    while (result.stats.tokens > config.maxTokens && entries.length > 1) {
+      const index = entries.findIndex((entry, position) => position < entries.length - 1 && entry.kind !== MARKER_KIND);
+      if (index === -1) break;
+      const dropped = entries.splice(index, 1)[0];
+      elided.push(dropped);
+      if (dropped.kind === "checkpoint") droppedCheckpoints.push(dropped);
+      result.stats.elidedRows += 1;
+      capped = true;
+      rebuildPhaseBMarker();
+      result.stats.tokens = sumTokens();
+    }
     if (result.stats.tokens > config.maxTokens && entries.length > 0) {
       // Last resort: elision markers make the old `entries.length === 1` guard
```

### Invariants of this loop (already audited)

- **Termination:** every non-break iteration splices exactly one non-marker entry
  from `entries` at a position `< entries.length - 1`. Markers are never spliced
  by this loop and never appended to `elided`, so rebuilding the marker cannot
  grow the set of future candidates. `entries.length` (and non-marker count)
  strictly decreases to a finite end.
- **Exact token accounting:** `sumTokens()` recomputes `stats.tokens` from the
  surviving `entries` array after each rebuild; incremental drift is impossible.
- **`stats.elidedRows` and summary text match:** initial Phase B drops increment
  `elidedRows` by `elided.length` once; each reconciliation drop adds `1` and
  pushes that same row to `elided`. Since `elided` and `stats.elidedRows` both
  start at 0 and only grow together in Phase B, `stats.elidedRows === elided.length`
  holds throughout and the rebuilt header's `${elided.length}` stays in sync.
  Existing callers' `elidedToolRows` (Phase A) is untouched.
- **Marker `seq` stability:** `seq: elided[0].seq` never changes because `elided`
  is append-only, so `indexOf(phaseBMarkerEntry)` removal is reliable and the
  marker sits at index 0 before Last Resort touches `entries[last]`.

## 5. Standalone repro (run from anywhere with Node >= 20, ESM)

Save as `/tmp/dsh-cap-repro.mjs` and run
`node /tmp/dsh-cap-repro.mjs "$PWD/src/compiler.js"` from `~/dsh-compaction-vcc`:

```js
const { DEFAULT_NOISE_PATTERNS, compileNoisePatterns, compileRegion } = await import(process.argv[2]);
const CFG = { textTokens: 8, userTextTokens: 8, toolCallTokens: 8, toolResultExcerptTokens: 16, maxTokens: 200, includeReasoning: false, stripNoiseXml: true, noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS), hideTools: [] };
const nodes = [];
for (let i = 0; i < 30; i += 1) {
  nodes.push({ seq: 100 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `k${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
  nodes.push({ seq: 101 + i * 2, message: { role: "tool", toolCallId: `k${i}`, content: [{ type: "text", text: `output of f${i} ${" ".repeat(20)}` }] } });
}
nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "final question here" }] } });
for (const cap of [120, 130, 140, 150, 160, 180, 200, 210, 220]) {
  const r = compileRegion(nodes, { ...CFG, maxTokens: cap });
  const last = r.entries[r.entries.length - 1].text;
  console.log(JSON.stringify({ cap, tokens: r.stats.tokens, holds: r.stats.tokens <= cap, entries: r.entries.length, newestWhole: last === "[user]\nfinal question here" }));
}
```

Expected output before fix: `holds:false` at caps 120, 140, 150, 160, 200, 220 and
`newestWhole:false` at each of those caps (see table in section 1).
Expected output after fix: every line `holds:true` and `newestWhole:true`.

## 6. Regression test file to add: `test/cap-marker-overshoot.test.js`

Zero edits to existing test files are required. This exact file was verified:

- On baseline `2472f73`: `node --test test/cap-marker-overshoot.test.js` →
  **2 tests, 0 pass, 2 fail**.
- With section 4 patch: full `node --test` → **288 tests, 288 pass, 0 fail**
  (baseline existing suite alone: 286 pass, 0 fail).
- Biome lint on `src/compiler.js` and `test/cap-marker-overshoot.test.js` with the
  repo `biome.json`: exit 0.

```js
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NOISE_PATTERNS, compileNoisePatterns, compileRegion, estimateEntryTokens } from "../src/compiler.js";

const CONFIG = {
  textTokens: 8,
  userTextTokens: 8,
  toolCallTokens: 8,
  toolResultExcerptTokens: 16,
  maxTokens: 200,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  hideTools: []
};

function bigRegion() {
  const nodes = [];
  for (let i = 0; i < 30; i += 1) {
    nodes.push({
      seq: 100 + i * 2,
      message: { role: "assistant", content: [{ type: "tool-call", id: `k${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] }
    });
    nodes.push({
      seq: 101 + i * 2,
      message: { role: "tool", toolCallId: `k${i}`, content: [{ type: "text", text: `output of f${i} ${" ".repeat(20)}` }] }
    });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "final question here" }] } });
  return nodes;
}

test("Phase B summary-marker unshift never leaves region over maxTokens when rows remain droppable", () => {
  const nodes = bigRegion();
  for (const maxTokens of [120, 130, 140, 150, 160, 180, 200, 210, 220]) {
    const out = compileRegion(nodes, { ...CONFIG, maxTokens });
    assert.equal(out.capped, true);
    assert.ok(out.stats.tokens <= maxTokens, `maxTokens=${maxTokens}: stats.tokens=${out.stats.tokens} over cap`);
    assert.equal(out.entries[out.entries.length - 1].text, "[user]\nfinal question here");
  }
});

test("post-marker over-cap floor leaves only summary markers + newest and exact token accounting", () => {
  const nodes = [];
  for (let i = 0; i < 8; i += 1) {
    nodes.push({
      seq: 50 + i,
      message: {
        role: "user",
        source: { kind: "compact-checkpoint", compactionId: `c${i}` },
        content: [{ type: "text", text: `checkpoint body ${i} ${"detail ".repeat(30)}` }]
      }
    });
    nodes.push({
      seq: 100 + i,
      message: { role: "assistant", content: [{ type: "text", text: `reply ${i} ${"context ".repeat(30)}` }] }
    });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "latest question survives" }] } });
  const checkpointOrdinals = new Map(nodes.filter((n) => n.seq < 100).map((n, i) => [n.seq, i + 1]));
  for (const maxTokens of [40, 48, 60, 72, 90, 110]) {
    const a = compileRegion(nodes, { ...CONFIG, maxTokens, checkpointOrdinals });
    const b = compileRegion(nodes, { ...CONFIG, maxTokens, checkpointOrdinals });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.stats.tokens, a.entries.reduce((sum, e) => sum + estimateEntryTokens(e.text), 0));
    if (a.stats.tokens > maxTokens) {
      assert.ok(a.capped);
      const nonMarkerBeforeLast = a.entries.slice(0, -1).filter((e) => e.kind !== "marker");
      assert.equal(nonMarkerBeforeLast.length, 0);
    }
  }
});
```

## 7. Local execution plan & verification matrix in `~/dsh-compaction-vcc`

All steps are **local only**. Do **not** push, run `gh`, create issues, or file a
PR — the owner performs all remote actions deliberately.

1. Check working tree first: `git status --short --branch`. Do not clobber
   uncommitted owner work. The current checkout is `main` at `2472f73`
   (`main...upstream/main` clean when inspected; branch or worktree locally as
   preferred, e.g. `git switch -c fix/cap-post-marker-reconciliation`).
2. Red first: add `test/cap-marker-overshoot.test.js` from section 6 and run
   `node --test test/cap-marker-overshoot.test.js` — expect 2 failures.
3. Apply the patch from section 4 (`git apply <patchfile>`), then run the full
   local matrix:
   - `npm run test` (runs `node --test`) → expect **288 pass, 0 fail**.
   - `npm run check` (`node --check` on `src/*.js`) → exit 0 (verified).
   - Biome lint → exit 0 (verified).
   - Type declarations check (`tsc -p tsconfig.json`) → exit 0 (verified).
   - Duplication check (`jscpd src test types --threshold 5 --fail-on-empty`) →
     exit 0, javascript duplicated lines **2.87%** (verified, under 5% gate).

### Tooling gotchas observed in this checkout (important for fresh worktrees)

- `biome.json`, `tsconfig.json`, `.markdownlint-cli2.jsonc`, and `.odf-tools/` are
  **untracked/local** in the owner's `~/dsh-compaction-vcc` checkout — `git archive`
  and a fresh `git worktree` do **not** contain them. In the owner's main checkout
  they already exist; in a fresh worktree either run tests from a checkout that
  has them or copy/bootstrap them locally (see `.dev-framework.yml` header).
- `tsconfig.json` sets `"typeRoots": ["./.odf-tools/node_modules/@types"]` and only
  includes `types/**/*.d.ts`. `.odf-tools` and `node_modules` can be symlinked from
  the main checkout or installed per `.dev-framework.yml`.
- **Never add lint/typecheck tools to `package.json` `devDependencies` or change
  their pins:** `test/host-gate.test.js` freezes that exact dependency list.
  Bootstrap lint tools only under `.odf-tools/` as `.dev-framework.yml` documents.
- When `biome.json` is present, `./.odf-tools/node_modules/.bin/biome lint ...`
  resolves it from cwd; without it, Biome runs its default rules and flags
  pre-existing patterns (`noControlCharactersInRegex`, etc.) that repo config
  explicitly disables. Also pass a **directory** to `--config-path` if using that
  flag with this Biome version.
- Open PR branch `fix/tool-result-excerpt-budget` (`708ae12`) touches
  `excerptToolResult`/`tokenize.mjs`-adjacent code and its own test file; this cap
  patch is independent and also `git apply --check`ed clean on `708ae12`. If both
  are PR'd separately, note their independence in each PR body; if stacked, keep
  commit subjects distinct (`fix:` for both).

## 8. Suggested commit message (local commit only, never push)

```text
fix: re-elide droppable rows after Phase B summary marker unshift

Phase B's drop loop exited once tokens reached maxTokens, then unshifted
its summary marker (plus [checkpoint N] lines), which could push tokens
back over the cap while non-marker content rows remained. Last Resort
only fits the newest entry, so it could both strand droppable rows and
collapse the closing question behind a bare marker while still over cap.

Rebuild the summary marker from accumulated elided rows and continue
folding non-marker rows into elided until budget fits or only markers
and the newest entry remain (preserving the documented marker floor).
```

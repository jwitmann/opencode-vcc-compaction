/**
 * Pre-publish clone check for opencode-vcc-compaction.
 *
 * Dependency-free duplicated-block detector over the shippable product
 * sources. Opt-in: run it before publishing (`npm run check:clones`,
 * wired into `scripts/release.sh`), never in the everyday dev gate or
 * CI validate — small intentional similarities (selftest `check`
 * helpers, engine stage headers) must not block normal work.
 *
 * Method: per file, drop blank lines and `//`/`/*` comment lines, trim
 * and collapse interior whitespace, skip trivial lines (lone braces,
 * brackets, parens, semicolons). Slide a window of `--min-lines`
 * normalized lines over each file, hash the window, and report hashes
 * seen in two or more distinct locations. Overlapping windows from the
 * same clone region collapse to one report.
 *
 * Scope: `index.ts`, `adapter.mjs`, `snapshot.mjs`, `events.mjs`,
 * `tui.tsx`, `engine/*.mjs` except `engine/selftest.mjs` (vectors
 * intentionally repeat fixtures). Never scans `archive/` (frozen),
 * `examples/` (scratch), `node_modules/`, `.git/`, or `*.test.*`.
 *
 * Run: `node scripts/clone-check.mjs [--min-lines=8] [--json]`
 * Exit 0 = no clones at threshold, 1 = clones found (publish stop).
 * Baseline 2026-11-30: clean at 8 lines; four reviewed 6-line
 * similarities remain below threshold (adapter/snapshot part cleaners,
 * snapshot message loops, compile budget maps) — raise, don't allowlist.
 * No dependencies beyond node builtins.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const DEFAULT_MIN_LINES = 8;

const SCAN_FILES = [
  "index.ts",
  "adapter.mjs",
  "snapshot.mjs",
  "events.mjs",
  "tui.tsx",
  "engine/tokenize.mjs",
  "engine/compile.mjs",
  "engine/recall.mjs",
  "engine/session-compat.mjs",
  "engine/search.mjs",
];

function parseArgs(argv) {
  let minLines = DEFAULT_MIN_LINES;
  let json = false;
  for (const arg of argv) {
    if (arg.startsWith("--min-lines=")) {
      const n = Number(arg.slice("--min-lines=".length));
      if (!Number.isInteger(n) || n < 2) {
        console.error(`clone-check: --min-lines must be an integer >= 2 (got ${arg})`);
        process.exit(2);
      }
      minLines = n;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/clone-check.mjs [--min-lines=6] [--json]");
      process.exit(0);
    } else {
      console.error(`clone-check: unknown arg ${arg}`);
      process.exit(2);
    }
  }
  return { minLines, json };
}

function isTrivial(line) {
  return /^[{}()[\];:,]+$/.test(line) || line.length < 3;
}

function normalizedLines(text) {
  const out = [];
  const raw = text.split("\n");
  let inBlock = false;
  for (let i = 0; i < raw.length; i += 1) {
    let line = raw[i].trim();
    if (line.length === 0) continue;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) continue;
      line = line.slice(end + 2).trim();
      inBlock = false;
      if (line.length === 0) continue;
    }
    if (line.startsWith("//")) continue;
    if (line.startsWith("/*")) {
      const end = line.indexOf("*/", 2);
      if (end === -1) {
        inBlock = true;
        continue;
      }
      line = (line.slice(0, line.indexOf("/*")) + line.slice(end + 2)).trim();
      if (line.length === 0 || line.startsWith("//")) continue;
    }
    line = line.replace(/\s+/g, " ");
    if (isTrivial(line)) continue;
    out.push({ text: line, line: i + 1 });
  }
  return out;
}

function collectClones(files, minLines) {
  const byHash = new Map();
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const lines = normalizedLines(text);
    for (let i = 0; i + minLines <= lines.length; i += 1) {
      const window = lines.slice(i, i + minLines);
      const hash = window.map((l) => l.text).join("\n");
      let entry = byHash.get(hash);
      if (entry === undefined) {
        entry = { hash, occurrences: [] };
        byHash.set(hash, entry);
      }
      entry.occurrences.push({
        file,
        start: window[0].line,
        end: window[window.length - 1].line,
      });
    }
  }
  // Keep hashes seen in 2+ distinct locations (another file, or a
  // non-overlapping span of the same file), then collapse overlapping
  // windows of one long clone to a single report per bucket.
  const clones = [];
  for (const entry of byHash.values()) {
    const distinct = entry.occurrences.filter(
      (occ, idx, arr) =>
        arr.findIndex(
          (o) =>
            o.file === occ.file && Math.abs(o.start - occ.start) < minLines,
        ) === idx,
    );
    if (distinct.length < 2) continue;
    clones.push({
      lines: minLines,
      sample: entry.hash.split("\n").slice(0, 3).join(" / "),
      occurrences: distinct,
    });
  }
  // Collapse: overlapping windows from one long clone share the same
  // occurrence starts shifted by 1 — keep the earliest per file-pair key.
  const seen = new Set();
  return clones.filter((clone) => {
    const key = clone.occurrences
      .map((o) => `${o.file}:${Math.floor(o.start / minLines)}`)
      .sort()
      .join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function main() {
  const { minLines, json } = parseArgs(process.argv.slice(2));
  const missing = SCAN_FILES.filter((f) => {
    try {
      return !statSync(join(ROOT, f)).isFile();
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    console.error(`clone-check: missing sources: ${missing.join(", ")}`);
    process.exit(2);
  }
  const clones = collectClones(SCAN_FILES, minLines);
  if (json) console.log(JSON.stringify({ minLines, files: SCAN_FILES, clones }, null, 2));
  else if (clones.length === 0) {
    console.log(`clone-check passed: no duplicated ${minLines}-line blocks in ${SCAN_FILES.length} product files.`);
  } else {
    console.log(`clone-check FAILED: ${clones.length} duplicated block(s) (>= ${minLines} normalized lines):`);
    for (const clone of clones.slice(0, 20)) {
      console.log(`- e.g. ${clone.sample}`);
      for (const occ of clone.occurrences.slice(0, 4)) {
        console.log(`    ${occ.file}:${occ.start}-${occ.end}`);
      }
    }
    if (clones.length > 20) console.log(`  ... and ${clones.length - 20} more (re-run with --json for full detail)`);
  }
  process.exit(clones.length === 0 ? 0 : 1);
}

main();

#!/usr/bin/env node
/**
 * Offline, read-only, aggregate-only corpus check for proposed Live Compact
 * JSON/table borrows (research: docs/research/live-compact-135-audit.md).
 * Prints ONLY aggregate counts — never message content. Opens the OpenCode
 * SQLite database read-only with query_only=ON.
 *
 * Requires Node >=22.5 for built-in `node:sqlite` (dev-only script, excluded from
 * the published npm `files` list and never imported by plugin runtime code).
 *
 * Usage:
 *   node scripts/analyze-json-table-borrows.mjs [--db /path/to/opencode.db] [--parts 10000] [--lc-tables /path/to/penro-tables.js]
 *
 * `--lc-tables` points at Live Compact 1.3.5's penro-tables.js so `numericTable`
 * itself is exercised. Output JSON always includes boolean `dbAvailable` and
 * `lcAvailable` flags; when either is false the corresponding counters stay 0.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
function flagValue(name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  if (args[i + 1] === undefined || args[i + 1].startsWith("--")) {
    throw new Error(`missing value for ${name}`);
  }
  return args[i + 1];
}

const dbPath = flagValue("--db", join(homedir(), ".local/share/opencode/opencode.db"));
const maxParts = Number(flagValue("--parts", "10000"));
if (!Number.isSafeInteger(maxParts) || maxParts <= 0) {
  throw new Error("--parts must be a positive safe integer");
}
const lcPath = flagValue("--lc-tables", "/tmp/lc-1.3.5-audit/package/penro-tables.js");
const lcAvailable = existsSync(lcPath);
const numericTable = lcAvailable ? (await import(lcPath)).numericTable : undefined;

const stats = {
  dbAvailable: existsSync(dbPath),
  lcAvailable,
  partsScanned: 0,
  toolOutputs: 0,
  largeToolOutputs: 0,
  numericTableComplete: 0,
  numericTableSaving25: 0,
  parsedTopArrays: 0,
  uniformNumericArrays: 0,
  indexRunTemplateArrays: 0,
  toolOutputsWithLineOver800: 0,
  toolOutputsWithLineOver16K: 0,
};
if (!stats.dbAvailable) {
  console.log(JSON.stringify(stats, null, 2));
  process.exit(0);
}

// Is a 10-row object-array window driven by literal 0-based row indices?
function hasZeroBasedIndexRun(arr) {
  if (arr.length < 10) return false;
  for (let i = 1; i < 10; i++) {
    const left = JSON.stringify(arr[i - 1]).split(/([0-9]+)/);
    const right = JSON.stringify(arr[i]).split(/([0-9]+)/);
    if (left.length !== right.length || left.join("") === right.join("")) return false;
    for (let j = 0; j < left.length; j++) {
      if (left[j] === right[j]) continue;
      if (left[j] !== String(i - 1) || right[j] !== String(i)) return false;
    }
  }
  return true;
}

// Find one balanced top-level array candidate (bounded to 2MB) when the body itself isn't one.
function candidateArrayTexts(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length < 3000000) return [trimmed];
  const open = text.indexOf("[{");
  if (open < 0) return [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  const lim = Math.min(text.length, open + 2000000);
  for (let i = open; i < lim; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return [text.slice(open, i + 1)];
    }
  }
  return [];
}

const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec("PRAGMA query_only = ON");
let lastRowid = null;
while (stats.partsScanned < maxParts) {
  const limit = Math.min(500, maxParts - stats.partsScanned);
  const rows = db
    .prepare(
      lastRowid === null
        ? "SELECT rowid AS rid, data FROM part ORDER BY rowid DESC LIMIT ?"
        : "SELECT rowid AS rid, data FROM part WHERE rowid < ? ORDER BY rowid DESC LIMIT ?",
    )
    .all(...(lastRowid === null ? [limit] : [lastRowid, limit]));
  if (rows.length === 0) break;
  for (const row of rows) {
    stats.partsScanned += 1;
    lastRowid = row.rid;
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    const output = typeof data?.state?.output === "string" ? data.state.output : null;
    if (output === null) continue;
    stats.toolOutputs += 1;
    let maxLine = 0;
    for (const line of output.split("\n")) if (line.length > maxLine) maxLine = line.length;
    if (maxLine > 800) stats.toolOutputsWithLineOver800 += 1;
    if (maxLine > 16000) stats.toolOutputsWithLineOver16K += 1;
    if (output.length >= 2000) {
      stats.largeToolOutputs += 1;
      if (numericTable !== undefined) {
        try {
          const nt = numericTable(output);
          if (nt && nt.complete !== false && typeof nt.text === "string") {
            stats.numericTableComplete += 1;
            if (nt.text.length <= output.length * 0.75) stats.numericTableSaving25 += 1;
          }
        } catch {
          // Fail-soft per row: corpus counters treat unparseable shapes as non-matches.
        }
      }
    }
    for (const cand of candidateArrayTexts(output).slice(0, 2)) {
      let arr;
      try {
        arr = JSON.parse(cand);
      } catch {
        continue;
      }
      if (!Array.isArray(arr) || arr.length < 10 || arr.length > 4096) continue;
      stats.parsedTopArrays += 1;
      const first = arr[0];
      if (first === null || typeof first !== "object" || Array.isArray(first)) continue;
      const keys = Object.keys(first).sort().join("|");
      if (keys === "" || !Object.values(first).some((v) => typeof v === "number")) continue;
  const uniform = arr.every((item) => item !== null && typeof item === "object" && !Array.isArray(item) && Object.keys(item).sort().join("|") === keys);
      if (!uniform) continue;
      stats.uniformNumericArrays += 1;
      if (hasZeroBasedIndexRun(arr)) stats.indexRunTemplateArrays += 1;
    }
  }
}
db.close();
console.log(JSON.stringify(stats, null, 2));

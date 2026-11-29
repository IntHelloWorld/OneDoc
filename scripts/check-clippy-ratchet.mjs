#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const MANIFEST_REL = "src-tauri/Cargo.toml";
const MANIFEST_ABS = path.resolve(REPO_ROOT, MANIFEST_REL);
const DEFAULT_BASELINE_PATH = path.join(SCRIPT_DIR, "clippy-baseline.json");
const CLIPPY_ARGS = [
  "clippy",
  "--manifest-path",
  MANIFEST_REL,
  "--all-targets",
  "--message-format=json",
];

function normalizeComparePath(p) {
  let normalized = path.resolve(p).replace(/\\/g, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function normalizeDisplayPath(p) {
  return p.replace(/\\/g, "/");
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getCount(record, key) {
  return Object.hasOwn(record, key) ? record[key] : 0;
}

function parseArgs(argv) {
  let baselinePath = DEFAULT_BASELINE_PATH;
  let writeBaseline = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--write-baseline") {
      writeBaseline = true;
    } else if (arg === "--baseline") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing path after --baseline");
      }
      baselinePath = path.resolve(process.cwd(), next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { baselinePath, writeBaseline };
}

function isSummaryWarning(message) {
  if (message.code !== null && message.code !== undefined) {
    return false;
  }
  if (Array.isArray(message.spans) && message.spans.length > 0) {
    return false;
  }
  return /(?:warnings? emitted|generated \d+ warnings?)/i.test(
    message.message ?? ""
  );
}

function sortRecord(obj) {
  const sorted = {};
  for (const key of Object.keys(obj).sort(compareLex)) {
    sorted[key] = obj[key];
  }
  return sorted;
}

function collectClippyDiagnostics() {
  const result = spawnSync("cargo", CLIPPY_ARGS, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`Failed to execute cargo clippy: ${result.error.message}`);
  }

  const targetManifestKey = normalizeComparePath(MANIFEST_ABS);
  const errors = [];
  const uniqueWarnings = new Map();

  for (const rawLine of result.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    let record;
    try {
      record = JSON.parse(line);
    } catch (err) {
      throw new Error(
        `Unexpected non-JSON line from cargo clippy stdout: ${line.slice(0, 160)} (${err.message})`
      );
    }

    if (record.reason !== "compiler-message" || !record.message) {
      continue;
    }
    if (
      typeof record.manifest_path === "string" &&
      normalizeComparePath(record.manifest_path) !== targetManifestKey
    ) {
      continue;
    }

    const msg = record.message;
    if (msg.level !== "warning" && msg.level !== "error") {
      continue;
    }
    if (msg.level === "warning" && isSummaryWarning(msg)) {
      continue;
    }

    const spans = Array.isArray(msg.spans) ? msg.spans : [];
    const primary = spans.find((s) => s.is_primary) ?? spans[0] ?? null;
    const entry = {
      file: primary ? normalizeDisplayPath(primary.file_name) : "<crate>",
      line: primary ? primary.line_start : 0,
      column: primary ? primary.column_start : 0,
      code: msg.code?.code ?? "rustc::unknown",
      message: msg.message,
    };

    if (msg.level === "error") {
      errors.push(entry);
      continue;
    }

    const dedupeKey = `${entry.file}\0${entry.line}\0${entry.column}\0${entry.code}\0${entry.message}`;
    if (!uniqueWarnings.has(dedupeKey)) {
      uniqueWarnings.set(dedupeKey, entry);
    }
  }

  if (result.status !== 0 || errors.length > 0) {
    if (result.stderr) {
      process.stderr.write(result.stderr);
    }
    for (const err of errors) {
      process.stderr.write(
        `error[${err.code}] ${err.file}:${err.line}:${err.column}: ${err.message}\n`
      );
    }
    throw new Error(
      `cargo clippy failed (exit=${result.status ?? "signal"}, errors=${errors.length})`
    );
  }

  const warnings = [...uniqueWarnings.values()].sort(
    (a, b) =>
      compareLex(a.file, b.file) ||
      a.line - b.line ||
      a.column - b.column ||
      compareLex(a.code, b.code) ||
      compareLex(a.message, b.message)
  );

  const byLintRaw = Object.create(null);
  const byFileRaw = Object.create(null);
  const byFileLintRaw = Object.create(null);

  for (const w of warnings) {
    byLintRaw[w.code] = (byLintRaw[w.code] ?? 0) + 1;
    byFileRaw[w.file] = (byFileRaw[w.file] ?? 0) + 1;
    if (!byFileLintRaw[w.file]) {
      byFileLintRaw[w.file] = Object.create(null);
    }
    byFileLintRaw[w.file][w.code] = (byFileLintRaw[w.file][w.code] ?? 0) + 1;
  }

  const byFileLint = {};
  for (const file of Object.keys(byFileLintRaw).sort(compareLex)) {
    byFileLint[file] = sortRecord(byFileLintRaw[file]);
  }

  return {
    schemaVersion: 1,
    command: `cargo ${CLIPPY_ARGS.join(" ")}`,
    total: warnings.length,
    byLint: sortRecord(byLintRaw),
    byFile: sortRecord(byFileRaw),
    byFileLint,
    warnings,
  };
}

function assertCountMap(obj, label, baselinePath) {
  if (!isPlainObject(obj)) {
    throw new Error(`Invalid clippy baseline "${label}" in ${baselinePath}`);
  }
  for (const [key, val] of Object.entries(obj)) {
    if (!Number.isInteger(val) || val < 0) {
      throw new Error(
        `Invalid clippy baseline count at ${label}.${key} in ${baselinePath}`
      );
    }
  }
}

function readBaseline(baselinePath) {
  const raw = fs.readFileSync(baselinePath, "utf8");
  const parsed = JSON.parse(raw);
  if (
    !isPlainObject(parsed) ||
    parsed.schemaVersion !== 1 ||
    !Number.isInteger(parsed.total) ||
    parsed.total < 0
  ) {
    throw new Error(`Invalid clippy baseline schema in ${baselinePath}`);
  }
  assertCountMap(parsed.byLint, "byLint", baselinePath);
  assertCountMap(parsed.byFile, "byFile", baselinePath);
  if (!isPlainObject(parsed.byFileLint)) {
    throw new Error(`Invalid clippy baseline "byFileLint" in ${baselinePath}`);
  }
  for (const [file, lintMap] of Object.entries(parsed.byFileLint)) {
    assertCountMap(lintMap, `byFileLint.${file}`, baselinePath);
  }
  return parsed;
}

function compareAgainstBaseline(current, baseline) {
  const violations = [];
  const offendingBuckets = new Set();

  if (current.total > baseline.total) {
    violations.push(
      `Total warnings increased: ${current.total} > baseline ${baseline.total}`
    );
  }

  for (const [lint, count] of Object.entries(current.byLint)) {
    const allowed = getCount(baseline.byLint, lint);
    if (count > allowed) {
      violations.push(
        `Lint "${lint}" warnings increased: ${count} > baseline ${allowed}`
      );
    }
  }

  for (const [file, count] of Object.entries(current.byFile)) {
    const allowed = getCount(baseline.byFile, file);
    if (count > allowed) {
      violations.push(
        `File "${file}" warnings increased: ${count} > baseline ${allowed}`
      );
    }
  }

  for (const [file, lintCounts] of Object.entries(current.byFileLint)) {
    const baseFileCounts = Object.hasOwn(baseline.byFileLint, file)
      ? baseline.byFileLint[file]
      : null;
    for (const [lint, count] of Object.entries(lintCounts)) {
      const allowed = isPlainObject(baseFileCounts)
        ? getCount(baseFileCounts, lint)
        : 0;
      if (count > allowed) {
        violations.push(
          `Bucket "${file}" [${lint}] warnings increased: ${count} > baseline ${allowed}`
        );
        offendingBuckets.add(`${file}\0${lint}`);
      }
    }
  }

  return { violations, offendingBuckets };
}

function main() {
  const { baselinePath, writeBaseline } = parseArgs(process.argv.slice(2));
  const current = collectClippyDiagnostics();

  if (writeBaseline) {
    fs.writeFileSync(
      baselinePath,
      `${JSON.stringify(current, null, 2)}\n`,
      "utf8"
    );
    console.log(
      `[clippy-ratchet] Wrote baseline (${current.total} unique warnings) to ${path.relative(REPO_ROOT, baselinePath)}`
    );
    return;
  }

  const baseline = readBaseline(baselinePath);
  const { violations, offendingBuckets } = compareAgainstBaseline(
    current,
    baseline
  );

  if (violations.length > 0) {
    console.error("[clippy-ratchet] FAILED: new clippy warnings detected:");
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    if (offendingBuckets.size > 0) {
      console.error("\nDiagnostics in offending (file, lint) buckets:");
      for (const w of current.warnings) {
        if (offendingBuckets.has(`${w.file}\0${w.code}`)) {
          console.error(
            `  ${w.file}:${w.line}:${w.column} [${w.code}] ${w.message}`
          );
        }
      }
    }
    process.exit(1);
  }

  const delta = baseline.total - current.total;
  const deltaNote =
    delta > 0 ? ` (${delta} fewer than baseline — consider tightening)` : "";
  console.log(
    `[clippy-ratchet] PASS: ${current.total}/${baseline.total} unique clippy warnings${deltaNote}`
  );
}

try {
  main();
} catch (err) {
  console.error(`[clippy-ratchet] ERROR: ${err.message}`);
  process.exit(1);
}

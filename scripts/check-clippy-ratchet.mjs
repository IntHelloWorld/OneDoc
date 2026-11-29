#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const CRATE_DIR = path.resolve(REPO_ROOT, "src-tauri");
const MANIFEST_REL = "src-tauri/Cargo.toml";
const MANIFEST_ABS = path.resolve(CRATE_DIR, "Cargo.toml");
const DEFAULT_BASELINE_PATH = path.join(SCRIPT_DIR, "clippy-baseline.json");
const CLIPPY_ARGS = [
  "clippy",
  "--manifest-path",
  MANIFEST_REL,
  "--all-targets",
  "--message-format=json",
];

export function normalizeComparePath(p, platform = process.platform) {
  let normalized = p.replace(/\\/g, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }
  const isAbsWin = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("//");
  if (!isAbsWin && !normalized.startsWith("/")) {
    normalized = path.resolve(p).replace(/\\/g, "/");
    if (normalized.startsWith("//?/UNC/")) {
      normalized = `//${normalized.slice(8)}`;
    } else if (normalized.startsWith("//?/")) {
      normalized = normalized.slice(4);
    }
  }
  normalized = normalized.replace(/\/+$/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function normalizeFileKey(
  rawFile,
  crateDir = CRATE_DIR,
  platform = process.platform
) {
  if (typeof rawFile !== "string" || rawFile.trim() === "") {
    return "<crate>";
  }
  let normalized = rawFile.trim().replace(/\\/g, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }

  const isAbsolute =
    /^[a-zA-Z]:\//.test(normalized) ||
    normalized.startsWith("/") ||
    normalized.startsWith("//");
  if (isAbsolute) {
    const crateNorm = normalizeComparePath(crateDir, platform);
    const fileCompare =
      platform === "win32" ? normalized.toLowerCase() : normalized;
    const prefix = `${crateNorm}/`;
    if (fileCompare.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length);
    }
  }

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return platform === "win32" ? normalized.toLowerCase() : normalized;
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

function sortRecord(obj) {
  const sorted = {};
  for (const key of Object.keys(obj).sort(compareLex)) {
    sorted[key] = obj[key];
  }
  return sorted;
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

export function buildSummaryFromWarnings(warnings) {
  const sortedWarnings = [...warnings].sort(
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

  for (const w of sortedWarnings) {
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
    total: sortedWarnings.length,
    byLint: sortRecord(byLintRaw),
    byFile: sortRecord(byFileRaw),
    byFileLint,
    warnings: sortedWarnings,
  };
}

function isLibraryTargetKind(kinds) {
  if (!Array.isArray(kinds)) return false;
  return kinds.some(
    (k) => k === "lib" || k === "rlib" || k === "cdylib" || k === "staticlib"
  );
}

export function parseClippyOutput(
  stdout,
  {
    manifestPath = MANIFEST_ABS,
    crateDir = CRATE_DIR,
    platform = process.platform,
    clippyVersion = null,
    exitStatus = 0,
  } = {}
) {
  const targetManifestKey = normalizeComparePath(manifestPath, platform);
  const errors = [];
  const uniqueWarnings = new Map();

  let buildFinishedSeen = false;
  let buildFinishedFailed = false;
  let targetNonTestLibSeen = false;
  let targetTestLibSeen = false;
  let targetBinSeen = false;
  let targetNonBuildScriptArtifactCount = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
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

    if (!isPlainObject(record) || typeof record.reason !== "string") {
      throw new Error(
        `Malformed JSON record from cargo clippy stdout: ${line.slice(0, 160)}`
      );
    }

    if (record.reason === "build-finished") {
      buildFinishedSeen = true;
      if (record.success !== true) {
        buildFinishedFailed = true;
      }
      continue;
    }

    if (record.reason === "compiler-artifact") {
      if (
        typeof record.manifest_path === "string" &&
        normalizeComparePath(record.manifest_path, platform) ===
          targetManifestKey
      ) {
        const kinds = Array.isArray(record.target?.kind)
          ? record.target.kind
          : [];
        const isOnlyCustomBuild =
          kinds.length > 0 && kinds.every((k) => k === "custom-build");
        if (!isOnlyCustomBuild) {
          targetNonBuildScriptArtifactCount += 1;
          if (isLibraryTargetKind(kinds)) {
            if (record.profile?.test === true) {
              targetTestLibSeen = true;
            } else {
              targetNonTestLibSeen = true;
            }
          }
          if (kinds.includes("bin")) {
            targetBinSeen = true;
          }
        }
      }
      continue;
    }

    if (record.reason !== "compiler-message") {
      continue;
    }

    if (!isPlainObject(record.message)) {
      throw new Error(
        `Malformed compiler-message without message object: ${line.slice(0, 160)}`
      );
    }
    if (
      typeof record.manifest_path !== "string" ||
      record.manifest_path.trim() === ""
    ) {
      throw new Error(
        `compiler-message missing manifest_path: ${line.slice(0, 160)}`
      );
    }

    if (
      normalizeComparePath(record.manifest_path, platform) !== targetManifestKey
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
      file: primary
        ? normalizeFileKey(primary.file_name, crateDir, platform)
        : "<crate>",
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

  if (exitStatus !== 0 || errors.length > 0) {
    const errDetails = errors
      .map(
        (err) =>
          `error[${err.code}] ${err.file}:${err.line}:${err.column}: ${err.message}`
      )
      .join("\n");
    throw new Error(
      `cargo clippy failed (exit=${exitStatus ?? "signal"}, errors=${errors.length})${
        errDetails ? `\n${errDetails}` : ""
      }`
    );
  }

  if (!buildFinishedSeen) {
    throw new Error(
      "Incomplete cargo clippy output: missing `build-finished` record"
    );
  }
  if (buildFinishedFailed) {
    throw new Error(
      "cargo clippy reported `build-finished` with `success: false`"
    );
  }
  if (
    targetNonBuildScriptArtifactCount === 0 ||
    !targetNonTestLibSeen ||
    !targetTestLibSeen ||
    !targetBinSeen
  ) {
    throw new Error(
      `cargo clippy did not emit expected target crate artifacts for ${MANIFEST_REL} (artifacts=${targetNonBuildScriptArtifactCount}, lib=${targetNonTestLibSeen}, libTest=${targetTestLibSeen}, bin=${targetBinSeen})`
    );
  }

  const summary = buildSummaryFromWarnings([...uniqueWarnings.values()]);
  return {
    schemaVersion: 1,
    command: `cargo ${CLIPPY_ARGS.join(" ")}`,
    ...(clippyVersion ? { clippyVersion } : {}),
    ...summary,
  };
}

function getClippyVersion() {
  const res = spawnSync("cargo", ["clippy", "--version"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Failed to query cargo clippy --version: ${res.error?.message ?? res.stderr}`
    );
  }
  return res.stdout.trim();
}

function collectClippyDiagnostics() {
  const clippyVersion = getClippyVersion();
  const result = spawnSync("cargo", CLIPPY_ARGS, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`Failed to execute cargo clippy: ${result.error.message}`);
  }

  if (result.status !== 0 && result.stderr) {
    process.stderr.write(result.stderr);
  }

  return parseClippyOutput(result.stdout, {
    manifestPath: MANIFEST_ABS,
    crateDir: CRATE_DIR,
    platform: process.platform,
    clippyVersion,
    exitStatus: result.status,
  });
}

function assertCountMap(obj, label, sourceLabel) {
  if (!isPlainObject(obj)) {
    throw new Error(`Invalid clippy baseline "${label}" in ${sourceLabel}`);
  }
  for (const [key, val] of Object.entries(obj)) {
    if (!Number.isInteger(val) || val < 0) {
      throw new Error(
        `Invalid clippy baseline count at ${label}.${key} in ${sourceLabel}`
      );
    }
  }
}

function deepEqualRecords(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k)) return false;
    const va = a[k];
    const vb = b[k];
    if (isPlainObject(va) && isPlainObject(vb)) {
      if (!deepEqualRecords(va, vb)) return false;
    } else if (va !== vb) {
      return false;
    }
  }
  return true;
}

export function validateBaseline(parsed, sourceLabel = "<baseline>") {
  if (
    !isPlainObject(parsed) ||
    parsed.schemaVersion !== 1 ||
    !Number.isInteger(parsed.total) ||
    parsed.total < 0
  ) {
    throw new Error(`Invalid clippy baseline schema in ${sourceLabel}`);
  }
  assertCountMap(parsed.byLint, "byLint", sourceLabel);
  assertCountMap(parsed.byFile, "byFile", sourceLabel);
  if (!isPlainObject(parsed.byFileLint)) {
    throw new Error(`Invalid clippy baseline "byFileLint" in ${sourceLabel}`);
  }
  for (const [file, lintMap] of Object.entries(parsed.byFileLint)) {
    assertCountMap(lintMap, `byFileLint.${file}`, sourceLabel);
  }
  if (!Array.isArray(parsed.warnings)) {
    throw new Error(`Invalid clippy baseline "warnings" array in ${sourceLabel}`);
  }
  const seenKeys = new Set();
  for (let i = 0; i < parsed.warnings.length; i += 1) {
    const w = parsed.warnings[i];
    if (
      !isPlainObject(w) ||
      typeof w.file !== "string" ||
      w.file.trim() === "" ||
      w.file.includes("\\") ||
      !Number.isInteger(w.line) ||
      w.line < 0 ||
      !Number.isInteger(w.column) ||
      w.column < 0 ||
      typeof w.code !== "string" ||
      w.code.trim() === "" ||
      typeof w.message !== "string"
    ) {
      throw new Error(
        `Invalid clippy baseline warning entry at index ${i} in ${sourceLabel}`
      );
    }
    const key = `${w.file}\0${w.line}\0${w.column}\0${w.code}\0${w.message}`;
    if (seenKeys.has(key)) {
      throw new Error(
        `Duplicate clippy baseline warning entry at index ${i} in ${sourceLabel}`
      );
    }
    seenKeys.add(key);
  }

  const rebuilt = buildSummaryFromWarnings(parsed.warnings);
  if (
    rebuilt.total !== parsed.total ||
    !deepEqualRecords(rebuilt.byLint, parsed.byLint) ||
    !deepEqualRecords(rebuilt.byFile, parsed.byFile) ||
    !deepEqualRecords(rebuilt.byFileLint, parsed.byFileLint)
  ) {
    throw new Error(
      `Inconsistent clippy baseline in ${sourceLabel}: summary counts do not match warnings list`
    );
  }

  return parsed;
}

function readBaseline(baselinePath) {
  const raw = fs.readFileSync(baselinePath, "utf8");
  if (raw.charCodeAt(0) === 0xfeff) {
    throw new Error(
      `Invalid UTF-8 BOM in clippy baseline ${baselinePath}; save as UTF-8 without BOM`
    );
  }
  const parsed = JSON.parse(raw);
  return validateBaseline(parsed, baselinePath);
}

export function compareAgainstBaseline(current, baseline) {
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
  const baseline = writeBaseline ? null : readBaseline(baselinePath);
  const current = collectClippyDiagnostics();

  if (writeBaseline) {
    fs.writeFileSync(
      baselinePath,
      `${JSON.stringify(current, null, 2)}\n`,
      "utf8"
    );
    console.log(
      `[clippy-ratchet] Wrote bucket-count baseline (${current.total} unique warnings, ${current.clippyVersion}) to ${path.relative(REPO_ROOT, baselinePath)}`
    );
    return;
  }

  const { violations, offendingBuckets } = compareAgainstBaseline(
    current,
    baseline
  );

  if (violations.length > 0) {
    console.error(
      "[clippy-ratchet] FAILED: clippy bucket-count ceiling exceeded:"
    );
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
    `[clippy-ratchet] PASS (bucket-count ratchet): ${current.total}/${baseline.total} unique clippy warnings${deltaNote}`
  );
}

const isEntrypoint =
  process.argv[1] &&
  normalizeComparePath(process.argv[1]) === normalizeComparePath(SCRIPT_PATH);

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`[clippy-ratchet] ERROR: ${err.message}`);
    process.exit(1);
  }
}

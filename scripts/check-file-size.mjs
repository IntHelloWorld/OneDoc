#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");

export const DEFAULT_MAX_LINES = 800;

export const SCAN_EXTENSIONS = Object.freeze([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".rs", ".css",
]);

export const EXCLUDE_DIRS = Object.freeze([
  "node_modules", "target", "dist", ".git", ".agent-acceptance",
  ".agent-tasks", "coverage", "build", ".stitch",
]);

export const EXCLUDE_REL_DIRS = Object.freeze(["src-tauri/tests/fixtures"]);

export const ALLOWLIST = Object.freeze([
  Object.freeze({
    path: "src/presets/stylePresets.ts", maxLines: 900, category: "declarative-data-table",
    reason: "Pure declarative built-in style preset table intentionally kept whole per AGENTS.md.",
  }),
]);

const DEFAULT_SCAN_EXT_SET = new Set(SCAN_EXTENSIONS);
const DEFAULT_EXCLUDE_DIR_SET = new Set(EXCLUDE_DIRS);
const DEFAULT_EXCLUDE_REL_DIR_SET = new Set(EXCLUDE_REL_DIRS);

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePosixRel(relPath) {
  return String(relPath).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

/**
 * Count physical lines using exact editor line-number parity:
 * empty files return 0, and a trailing newline does not add an extra line.
 */
export function countPhysicalLines(text) {
  if (text.length === 0) return 0;
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

/**
 * Return true when a repository-relative path belongs to any test file or directory.
 * Test files are strictly prohibited from receiving size allowlist exemptions.
 */
export function isTestFilePath(relPath) {
  const rel = normalizePosixRel(relPath);
  if (!rel) return false;
  const base = path.posix.basename(rel);
  return (
    /(?:^|\/)__tests__\//.test(rel) ||
    /(?:^|\/)tests\//.test(rel) ||
    rel === "agent-sidecar/test" ||
    rel.startsWith("agent-sidecar/test/") ||
    rel === "src-tauri/tests" ||
    rel.startsWith("src-tauri/tests/") ||
    rel.includes(".test.") ||
    rel.includes(".spec.") ||
    base === "tests.rs" ||
    base.endsWith("_tests.rs")
  );
}

function collectScannedFiles(rootDir, { extSet, excludeDirSet, excludeRelDirSet }) {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`Root directory does not exist: ${rootDir}`);
  }
  const files = [];

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => compareLex(a.name, b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const rel = toPosixRel(rootDir, fullPath);
      if (entry.isDirectory()) {
        if (excludeDirSet.has(entry.name) || excludeRelDirSet.has(rel)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (!extSet.has(path.extname(entry.name).toLowerCase())) continue;
        files.push({
          path: rel,
          lines: countPhysicalLines(fs.readFileSync(fullPath, "utf8")),
        });
      }
    }
  }

  walk(rootDir);
  return files;
}

function isEscapingRelPath(rel) {
  return (
    path.posix.isAbsolute(rel) ||
    /^[a-zA-Z]:/.test(rel) ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.includes("/../")
  );
}

function validateAllowlistSchema(entry, rel, defaultMaxLines) {
  const errors = [];
  if (entry.category !== "declarative-data-table") {
    errors.push(
      `Allowlist entry "${rel}" has invalid category "${String(entry.category)}" (only "declarative-data-table" is permitted)`
    );
  }
  if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
    errors.push(`Allowlist entry "${rel}" must provide a non-empty reason`);
  }
  if (
    typeof entry.maxLines !== "number" ||
    !Number.isInteger(entry.maxLines) ||
    entry.maxLines <= defaultMaxLines
  ) {
    errors.push(
      `Allowlist entry "${rel}" has invalid maxLines (${String(entry.maxLines)}); must be an integer > ${defaultMaxLines}`
    );
  }
  if (isTestFilePath(rel)) {
    errors.push(
      `Allowlist entry "${rel}" is a test file path (test files cannot be allowlisted)`
    );
  }
  return errors;
}

function validateAllowlistEntries(allowlist, { rootDir, defaultMaxLines, scannedByPath }) {
  const allowlistErrors = [];
  const validEntriesByPath = new Map();
  const seenPaths = new Set();

  for (let i = 0; i < allowlist.length; i += 1) {
    const entry = allowlist[i];
    if (!entry || typeof entry !== "object") {
      allowlistErrors.push(`Allowlist entry #${i} must be an object`);
      continue;
    }
    if (typeof entry.path !== "string" || entry.path.trim().length === 0) {
      allowlistErrors.push(`Allowlist entry #${i} is missing a non-empty path`);
      continue;
    }

    const rawPath = entry.path.trim();
    const rel = normalizePosixRel(rawPath);
    if (isEscapingRelPath(rel)) {
      allowlistErrors.push(`Allowlist path "${rawPath}" must stay inside repository root`);
      continue;
    }
    if (seenPaths.has(rel)) {
      allowlistErrors.push(`Duplicate allowlist entry for "${rel}"`);
      continue;
    }
    seenPaths.add(rel);

    const schemaErrors = validateAllowlistSchema(entry, rel, defaultMaxLines);
    allowlistErrors.push(...schemaErrors);

    let stat = null;
    try {
      stat = fs.statSync(path.resolve(rootDir, rel));
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      allowlistErrors.push(`Allowlist entry "${rel}" does not exist on disk`);
      continue;
    }

    const scannedLines = scannedByPath.get(rel);
    if (scannedLines === undefined) {
      allowlistErrors.push(`Allowlist entry "${rel}" is outside scanned extensions/directories`);
      continue;
    }
    if (scannedLines <= defaultMaxLines) {
      allowlistErrors.push(
        `Stale allowlist entry "${rel}": actual ${scannedLines} lines <= default limit ${defaultMaxLines} (remove exemption)`
      );
      continue;
    }
    if (schemaErrors.length === 0) {
      validEntriesByPath.set(rel, {
        path: rel,
        maxLines: entry.maxLines,
        category: entry.category,
        reason: entry.reason.trim(),
        lines: scannedLines,
      });
    }
  }

  return { allowlistErrors, validEntriesByPath };
}

/**
 * Scan repository files and enforce the default 800-physical-line limit plus
 * strict anti-rot allowlist validation.
 */
export function checkFileSizes({
  rootDir = REPO_ROOT,
  maxLines = DEFAULT_MAX_LINES,
  allowlist = ALLOWLIST,
  extensions = SCAN_EXTENSIONS,
  excludeDirs = EXCLUDE_DIRS,
  excludeRelDirs = EXCLUDE_REL_DIRS,
} = {}) {
  if (typeof maxLines !== "number" || !Number.isInteger(maxLines) || maxLines <= 0) {
    throw new Error(`Invalid maxLines: ${String(maxLines)}`);
  }

  const extSet =
    extensions === SCAN_EXTENSIONS
      ? DEFAULT_SCAN_EXT_SET
      : new Set(extensions.map((ext) => ext.toLowerCase()));
  const excludeDirSet =
    excludeDirs === EXCLUDE_DIRS ? DEFAULT_EXCLUDE_DIR_SET : new Set(excludeDirs);
  const excludeRelDirSet =
    excludeRelDirs === EXCLUDE_REL_DIRS
      ? DEFAULT_EXCLUDE_REL_DIR_SET
      : new Set(excludeRelDirs.map(normalizePosixRel));

  const rawFiles = collectScannedFiles(rootDir, { extSet, excludeDirSet, excludeRelDirSet });
  const scannedByPath = new Map(rawFiles.map((f) => [f.path, f.lines]));
  const { allowlistErrors, validEntriesByPath } = validateAllowlistEntries(allowlist, {
    rootDir,
    defaultMaxLines: maxLines,
    scannedByPath,
  });

  const files = rawFiles.map((file) => {
    const exemption = validEntriesByPath.get(file.path);
    const limit = exemption ? exemption.maxLines : maxLines;
    return {
      path: file.path,
      lines: file.lines,
      maxLines: limit,
      allowlisted: Boolean(exemption),
      ...(exemption ? { category: exemption.category, reason: exemption.reason } : {}),
    };
  });

  files.sort((a, b) => (b.lines !== a.lines ? b.lines - a.lines : compareLex(a.path, b.path)));
  const violations = files.filter((f) => f.lines > f.maxLines);
  const allowlistedFiles = files
    .filter((f) => f.allowlisted)
    .sort((a, b) => compareLex(a.path, b.path));

  return {
    ok: violations.length === 0 && allowlistErrors.length === 0,
    defaultMaxLines: maxLines,
    scannedCount: files.length,
    files,
    violations,
    allowlistErrors,
    allowlistedFiles,
  };
}

export function parseArgs(argv) {
  let top = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--top") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        top = 20;
      } else if (/^\d+$/.test(next) && Number.parseInt(next, 10) > 0) {
        top = Number.parseInt(next, 10);
        i += 1;
      } else {
        throw new Error(`Invalid --top count "${next}" (expected positive integer)`);
      }
    } else if (arg.startsWith("--top=")) {
      const raw = arg.slice("--top=".length);
      if (!/^\d+$/.test(raw) || Number.parseInt(raw, 10) <= 0) {
        throw new Error(`Invalid --top count "${raw}" (expected positive integer)`);
      }
      top = Number.parseInt(raw, 10);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { top, help };
}

function formatTopSection(result, topCount) {
  const slice = result.files.slice(0, topCount);
  const lines = [
    `[check-file-size] Top ${slice.length} largest scanned files (of ${result.scannedCount}):`,
  ];
  for (let i = 0; i < slice.length; i += 1) {
    const entry = slice[i];
    const rank = String(i + 1).padStart(3, " ");
    const count = `${String(entry.lines).padStart(5, " ")}L`;
    const tag = entry.allowlisted
      ? ` [allowlist: ${entry.lines}/${entry.maxLines}]`
      : entry.lines > entry.maxLines
      ? ` [EXCEEDED: ${entry.lines}/${entry.maxLines}]`
      : "";
    lines.push(`${rank}. ${count}  ${entry.path}${tag}`);
  }
  return lines.join("\n");
}

function main() {
  const { top, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(
      "Usage: node scripts/check-file-size.mjs [--top [N]]\n" +
        `Enforces the ${DEFAULT_MAX_LINES}-line physical size cap across source & test files.`
    );
    return;
  }

  const result = checkFileSizes();
  if (top !== null) {
    console.log(formatTopSection(result, top));
  }

  if (!result.ok) {
    console.error(
      `[check-file-size] FAILED: ${result.violations.length} violation(s), ` +
        `${result.allowlistErrors.length} allowlist error(s):`
    );
    for (const v of result.violations) {
      const note = v.allowlisted ? ", allowlisted" : "";
      console.error(`  - [VIOLATION] ${v.path}: ${v.lines} lines (limit: ${v.maxLines}${note})`);
    }
    for (const err of result.allowlistErrors) {
      console.error(`  - [ALLOWLIST] ${err}`);
    }
    process.exit(1);
  }

  const allowSummary =
    result.allowlistedFiles.length === 0
      ? "0"
      : `${result.allowlistedFiles.length} (${result.allowlistedFiles
          .map((f) => `${f.path}: ${f.lines}/${f.maxLines}`)
          .join(", ")})`;
  console.log(
    `[check-file-size] PASS: scanned ${result.scannedCount} files (limit: ${result.defaultMaxLines}L) | ` +
      `allowlisted: ${allowSummary} | violations: 0`
  );
}

function isMainEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const entryHref = pathToFileURL(fs.realpathSync(process.argv[1])).href;
    const selfHref = pathToFileURL(fs.realpathSync(SCRIPT_PATH)).href;
    if (process.platform === "win32") {
      return entryHref.toLowerCase() === selfHref.toLowerCase();
    }
    return entryHref === selfHref;
  } catch {
    return false;
  }
}

if (isMainEntrypoint()) {
  try {
    main();
  } catch (err) {
    console.error(`[check-file-size] ERROR: ${err.message}`);
    process.exit(1);
  }
}

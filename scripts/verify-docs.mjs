#!/usr/bin/env node

/**
 * OneDoc Documentation Verification & Auto-Sync Script (Zero external deps).
 *
 * Modes:
 *   node scripts/verify-docs.mjs          Read-only verification (exits 0 on pass, 1 on failure)
 *   node scripts/verify-docs.mjs --write  Sync managed AUTO-GEN blocks, then verify
 *
 * Supported AUTO-GEN Marker Pairs:
 *   <!-- AUTO-GEN:<ID> --> ... <!-- /AUTO-GEN:<ID> -->
 *   <!-- AUTO-GEN:<ID>:START --> ... <!-- AUTO-GEN:<ID>:END -->
 *
 * Active Invariants (All 8 active):
 *   INV-1  Tauri commands sync (src-tauri/src/{commands/mod.rs,lib.rs} <-> docs/specs/IPC_AND_SIDECAR_RPC.md)
 *   INV-2  Agent tools sync (agent-sidecar/src/{protocol/toolSchemas.ts,tools.ts} <-> docs/specs/AGENT_TOOLS_AND_LINTER.md)
 *   INV-3  DocBlock variants three-way equality (TS == Rust == docs/specs/OD_FORMAT_AND_ODXML.md)
 *   INV-4  All repository Markdown relative links exist with exact case sensitivity (excluding .agent-tasks/ walk; forbids links into .agent-tasks/)
 *   INV-5  Stale Fact Guard across AGENTS.md, docs/INDEX.md, and docs/{architecture,specs,guides}/
 *   INV-6  Rust top-level modules & localStorage keys sync (<-> docs/architecture/OVERVIEW.md)
 *   INV-7  English-only documentation policy (all .md files except README.zh-CN.md and .agent-tasks/ must be in English)
 *   INV-8  Task workspace structural integrity, board/file bijection, dep closure & DONE SHA ancestry (.agent-tasks/)
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const SKIP_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  ".vite",
  ".agent-tasks",
  ".agent-acceptance",
]);

// ============================================================================
// Path & File Utilities (Windows + POSIX Portable)
// ============================================================================

export function normalizeComparePath(p, platform = process.platform) {
  let normalized = p.replace(/\\/g, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }
  const isAbsWin =
    /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("//");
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

function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function resolveFirstExisting(repoRoot, candidates) {
  for (const rel of candidates) {
    const abs = path.resolve(repoRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return { rel, abs };
    }
  }
  return null;
}

function readUtf8Lf(absPath) {
  return fs.readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
}

function writeUtf8Lf(absPath, content) {
  fs.writeFileSync(absPath, content.replace(/\r\n/g, "\n"), "utf8");
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function diffSets(leftSet, rightSet) {
  const onlyInLeft = [...leftSet]
    .filter((x) => !rightSet.has(x))
    .sort(compareLex);
  const onlyInRight = [...rightSet]
    .filter((x) => !leftSet.has(x))
    .sort(compareLex);
  return { onlyInLeft, onlyInRight };
}

export function pascalToSnake(name) {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

// ============================================================================
// Comment & String Helpers (for Accurate TS / Rust Source Parsing)
// ============================================================================

function skipQuotedLiteral(source, startIdx) {
  const quote = source[startIdx];
  let i = startIdx + 1;
  const n = source.length;
  while (i < n) {
    const c = source[i];
    i += 1;
    if (c === "\\" && i < n) {
      i += 1;
    } else if (c === quote) {
      return i;
    }
  }
  return n;
}

export function stripCStyleComments(
  source,
  { allowSingleQuoteStrings = false } = {}
) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === "/" && i + 1 < n && source[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (source[i] === "*" && i + 1 < n && source[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (source[i] === "\n") out += "\n";
          i += 1;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "`") {
      const end = skipQuotedLiteral(source, i);
      out += source.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "'") {
      if (allowSingleQuoteStrings) {
        const end = skipQuotedLiteral(source, i);
        out += source.slice(i, end);
        i = end;
        continue;
      }
      // Rust mode: handle single-char literals (`'a'`, `'\n'`) while skipping Rust lifetimes (`'a`, `'static`)
      if (i + 1 < n && source[i + 1] === "\\") {
        let end = i + 3;
        if (end < n && source[end] === "'") end += 1;
        out += source.slice(i, end);
        i = end;
        continue;
      }
      if (i + 2 < n && source[i + 2] === "'") {
        out += source.slice(i, i + 3);
        i += 3;
        continue;
      }
    }

    out += ch;
    i += 1;
  }
  return out;
}

// ============================================================================
// Managed AUTO-GEN Section Helpers
// Supports both:
//   <!-- AUTO-GEN:<ID> --> ... <!-- /AUTO-GEN:<ID> -->
//   <!-- AUTO-GEN:<ID>:START --> ... <!-- AUTO-GEN:<ID>:END -->
// ============================================================================

export function syncAutoGenBlock(
  markdown,
  blockId,
  generatedBody,
  { write, required = false } = {}
) {
  const shortStart = `<!-- AUTO-GEN:${blockId} -->`;
  const shortEnd = `<!-- /AUTO-GEN:${blockId} -->`;
  const longStart = `<!-- AUTO-GEN:${blockId}:START -->`;
  const longEnd = `<!-- AUTO-GEN:${blockId}:END -->`;

  const shortStartIdx = markdown.indexOf(shortStart);
  const shortEndIdx = markdown.indexOf(shortEnd);
  const longStartIdx = markdown.indexOf(longStart);
  const longEndIdx = markdown.indexOf(longEnd);

  const hasShort = shortStartIdx !== -1 || shortEndIdx !== -1;
  const hasLong = longStartIdx !== -1 || longEndIdx !== -1;

  if (hasShort && hasLong) {
    return {
      found: true,
      changed: false,
      updated: markdown,
      error: `Duplicate/mixed AUTO-GEN marker pairs for "${blockId}"`,
    };
  }

  if (!hasShort && !hasLong) {
    if (required) {
      return {
        found: false,
        changed: false,
        updated: markdown,
        error: `Missing required AUTO-GEN marker pair for "${blockId}"`,
      };
    }
    return { found: false, changed: false, updated: markdown, error: null };
  }

  const startTag = hasShort ? shortStart : longStart;
  const endTag = hasShort ? shortEnd : longEnd;
  const startIdx = hasShort ? shortStartIdx : longStartIdx;
  const endIdx = hasShort ? shortEndIdx : longEndIdx;

  if (
    startIdx === -1 ||
    endIdx === -1 ||
    endIdx < startIdx ||
    markdown.indexOf(startTag, startIdx + startTag.length) !== -1 ||
    markdown.indexOf(endTag, endIdx + endTag.length) !== -1
  ) {
    return {
      found: true,
      changed: false,
      updated: markdown,
      error: `Malformed or duplicate AUTO-GEN marker pair for "${blockId}"`,
    };
  }

  const contentStart = startIdx + startTag.length;
  const existingInner = markdown.slice(contentStart, endIdx);
  const expectedInner = `\n${generatedBody.trim()}\n`;

  if (existingInner === expectedInner) {
    return { found: true, changed: false, updated: markdown, error: null };
  }

  if (write) {
    const updated =
      markdown.slice(0, contentStart) + expectedInner + markdown.slice(endIdx);
    return { found: true, changed: true, updated, error: null };
  }

  return {
    found: true,
    changed: false,
    updated: markdown,
    error: `AUTO-GEN:${blockId} block is out of sync with source (run: node scripts/verify-docs.mjs --write)`,
  };
}

// ============================================================================
// INV-3: DocBlock 13-Variant Three-Way Equality (TS == Rust == Spec Doc)
// ============================================================================

export function extractTsDocBlockVariants(tsSource) {
  const cleaned = stripCStyleComments(tsSource, {
    allowSingleQuoteStrings: true,
  });
  const match = /\bexport\s+type\s+DocBlock\s*=/.exec(cleaned);
  if (!match) {
    throw new Error(
      "Could not locate `export type DocBlock =` in TypeScript source"
    );
  }

  let i = match.index + match[0].length;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const start = i;
  let end = -1;

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedLiteral(cleaned, i);
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth -= 1;
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth -= 1;
    else if (
      ch === ";" &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0
    ) {
      end = i;
      break;
    }
    i += 1;
  }

  if (end === -1) {
    throw new Error("Unterminated `export type DocBlock` declaration");
  }

  const unionBody = cleaned.slice(start, end);
  const variants = [];
  const seen = new Set();
  for (const m of unionBody.matchAll(/\btype\s*:\s*["']([a-z0-9_]+)["']/g)) {
    const variant = m[1];
    if (seen.has(variant)) {
      throw new Error(
        `Duplicate DocBlock type "${variant}" in TypeScript source`
      );
    }
    seen.add(variant);
    variants.push(variant);
  }
  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from TypeScript source");
  }
  return variants.sort(compareLex);
}

export function extractRustDocBlockVariants(rustSource) {
  const cleaned = stripCStyleComments(rustSource);
  const enumMatch = /\bpub\s+enum\s+DocBlock\s*\{/.exec(cleaned);
  if (!enumMatch) {
    throw new Error("Could not locate `pub enum DocBlock {` in Rust source");
  }

  const headerWindow = cleaned.slice(
    Math.max(0, enumMatch.index - 240),
    enumMatch.index
  );
  const hasSerdeTag =
    /#\[serde\([^)]*tag\s*=\s*"type"[^)]*rename_all\s*=\s*"snake_case"[^)]*\)\]/.test(
      headerWindow
    ) ||
    /#\[serde\([^)]*rename_all\s*=\s*"snake_case"[^)]*tag\s*=\s*"type"[^)]*\)\]/.test(
      headerWindow
    );
  if (!hasSerdeTag) {
    throw new Error(
      'Expected `#[serde(tag = "type", rename_all = "snake_case")]` on Rust `pub enum DocBlock`'
    );
  }

  let i = enumMatch.index + enumMatch[0].length;
  let depth = 1;
  const bodyStart = i;
  let bodyEnd = -1;
  while (i < cleaned.length && depth > 0) {
    if (cleaned[i] === '"') {
      i = skipQuotedLiteral(cleaned, i);
      continue;
    }
    if (cleaned[i] === "{") depth += 1;
    else if (cleaned[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        bodyEnd = i;
        break;
      }
    }
    i += 1;
  }
  if (bodyEnd === -1) {
    throw new Error("Unterminated `pub enum DocBlock` body in Rust source");
  }

  const body = cleaned.slice(bodyStart, bodyEnd);
  const variants = [];
  const seen = new Set();

  let pos = 0;
  let innerBrace = 0;
  let innerParen = 0;
  let innerBracket = 0;
  let expectVariant = true;
  let pendingRename = null;

  while (pos < body.length) {
    const ch = body[pos];
    if (ch === '"') {
      pos = skipQuotedLiteral(body, pos);
      continue;
    }
    if (innerBrace > 0 || innerParen > 0 || innerBracket > 0) {
      if (ch === "{") innerBrace += 1;
      else if (ch === "}") innerBrace -= 1;
      else if (ch === "(") innerParen += 1;
      else if (ch === ")") innerParen -= 1;
      else if (ch === "[") innerBracket += 1;
      else if (ch === "]") innerBracket -= 1;
      pos += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      pos += 1;
      continue;
    }
    if (ch === "#" && body[pos + 1] === "[") {
      const attrStart = pos;
      let attrDepth = 1;
      pos += 2;
      while (pos < body.length && attrDepth > 0) {
        if (body[pos] === '"') {
          pos = skipQuotedLiteral(body, pos);
          continue;
        }
        if (body[pos] === "[") attrDepth += 1;
        else if (body[pos] === "]") attrDepth -= 1;
        pos += 1;
      }
      const attrText = body.slice(attrStart, pos);
      const renameMatch = /#\[serde\([^)]*\brename\s*=\s*"([^"]+)"/.exec(
        attrText
      );
      if (renameMatch) {
        pendingRename = renameMatch[1];
      }
      continue;
    }
    if (ch === ",") {
      expectVariant = true;
      pendingRename = null;
      pos += 1;
      continue;
    }
    if (ch === "{") {
      innerBrace = 1;
      pos += 1;
      continue;
    }
    if (ch === "(") {
      innerParen = 1;
      pos += 1;
      continue;
    }

    if (expectVariant && /[A-Z]/.test(ch)) {
      let endIdent = pos + 1;
      while (endIdent < body.length && /[A-Za-z0-9_]/.test(body[endIdent])) {
        endIdent += 1;
      }
      const pascal = body.slice(pos, endIdent);
      const wireName = pendingRename ?? pascalToSnake(pascal);
      if (seen.has(wireName)) {
        throw new Error(
          `Duplicate DocBlock variant "${wireName}" in Rust source`
        );
      }
      seen.add(wireName);
      variants.push(wireName);
      expectVariant = false;
      pendingRename = null;
      pos = endIdent;
      continue;
    }

    pos += 1;
  }

  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from Rust source");
  }
  return variants.sort(compareLex);
}

export function extractSpecDocBlockVariants(markdown) {
  const startMarker = "<!-- VERIFY:DOCBLOCK-VARIANTS:START -->";
  const endMarker = "<!-- VERIFY:DOCBLOCK-VARIANTS:END -->";
  const startIdx = markdown.indexOf(startMarker);
  const endIdx = markdown.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Missing or malformed ${startMarker} ... ${endMarker} section in OD_FORMAT_AND_ODXML.md`
    );
  }

  const section = markdown.slice(startIdx + startMarker.length, endIdx);
  const variants = [];
  const seen = new Set();
  let seenSeparator = false;

  for (const rawLine of section.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    if (/^\|[\s:|-]+\|$/.test(line)) {
      seenSeparator = true;
      continue;
    }
    if (!seenSeparator) continue;

    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length === 0) continue;
    const firstCell = cells[0];
    const m = /^`([a-z0-9_]+)`$/.exec(firstCell);
    if (!m) {
      throw new Error(
        `Invalid DocBlock table first cell "${firstCell}" inside VERIFY:DOCBLOCK-VARIANTS`
      );
    }
    const variant = m[1];
    if (seen.has(variant)) {
      throw new Error(
        `Duplicate DocBlock variant "${variant}" in spec doc table`
      );
    }
    seen.add(variant);
    variants.push(variant);
  }

  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from spec doc table");
  }
  return variants.sort(compareLex);
}

function renderDocBlockIndex(variants) {
  const items = variants.map((v) => `\`${v}\``).join(" · ");
  return `> **Auto-verified index (${variants.length} variants, alphabetical):** ${items}`;
}

export function checkInv3DocBlock(repoRoot, { write = false } = {}) {
  const errors = [];
  const notes = [];

  const tsFile = resolveFirstExisting(repoRoot, ["src/types/document.ts"]);
  const rustCandidates = [
    "src-tauri/src/models/document.rs",
    "src-tauri/src/models.rs",
  ];
  const existingRustFiles = rustCandidates
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);
  const specFile = resolveFirstExisting(repoRoot, [
    "docs/specs/OD_FORMAT_AND_ODXML.md",
  ]);

  if (!tsFile) errors.push("INV-3: Missing src/types/document.ts");
  if (existingRustFiles.length === 0) {
    errors.push(
      "INV-3: Missing src-tauri/src/models/document.rs or src-tauri/src/models.rs"
    );
  }
  if (!specFile) {
    errors.push("INV-3: Missing docs/specs/OD_FORMAT_AND_ODXML.md");
  }
  if (errors.length > 0) {
    return { id: "INV-3", status: "fail", detail: "missing inputs", errors, notes };
  }

  let tsVariants;
  let rustVariants;
  let rustFile = null;
  let specVariants;
  const specMd = readUtf8Lf(specFile.abs);

  try {
    tsVariants = extractTsDocBlockVariants(readUtf8Lf(tsFile.abs));
    let lastLocateErr = null;
    for (const candidate of existingRustFiles) {
      try {
        rustVariants = extractRustDocBlockVariants(readUtf8Lf(candidate.abs));
        rustFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Could not locate `pub enum DocBlock {`")) {
          lastLocateErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!rustFile) {
      throw (
        lastLocateErr ??
        new Error("Could not locate `pub enum DocBlock {` in Rust source")
      );
    }
    specVariants = extractSpecDocBlockVariants(specMd);
  } catch (err) {
    return {
      id: "INV-3",
      status: "fail",
      detail: "parse error",
      errors: [`INV-3: ${err.message}`],
      notes,
    };
  }

  const tsSet = new Set(tsVariants);
  const rustSet = new Set(rustVariants);
  const specSet = new Set(specVariants);

  const tsVsRust = diffSets(tsSet, rustSet);
  if (tsVsRust.onlyInLeft.length > 0 || tsVsRust.onlyInRight.length > 0) {
    errors.push(
      `INV-3: TS (${tsFile.rel}) vs Rust (${rustFile.rel}) DocBlock mismatch — only in TS: [${tsVsRust.onlyInLeft.join(", ")}], only in Rust: [${tsVsRust.onlyInRight.join(", ")}]`
    );
  }

  const tsVsSpec = diffSets(tsSet, specSet);
  if (tsVsSpec.onlyInLeft.length > 0 || tsVsSpec.onlyInRight.length > 0) {
    errors.push(
      `INV-3: Code (${tsFile.rel}) vs Spec (${specFile.rel}) DocBlock mismatch — missing in doc: [${tsVsSpec.onlyInLeft.join(", ")}], phantom in doc: [${tsVsSpec.onlyInRight.join(", ")}]`
    );
  }

  if (tsVsRust.onlyInLeft.length === 0 && tsVsRust.onlyInRight.length === 0) {
    const syncRes = syncAutoGenBlock(
      specMd,
      "DOCBLOCK-INDEX",
      renderDocBlockIndex(tsVariants),
      { write }
    );
    if (syncRes.error) {
      errors.push(`INV-3: ${specFile.rel}: ${syncRes.error}`);
    } else if (syncRes.changed && write) {
      writeUtf8Lf(specFile.abs, syncRes.updated);
      notes.push(`Updated AUTO-GEN:DOCBLOCK-INDEX in ${specFile.rel}`);
    }
  }

  return {
    id: "INV-3",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${tsVariants.length} variants aligned across ${tsFile.rel}, ${rustFile.rel}, ${specFile.rel}`,
    errors,
    notes,
  };
}

// ============================================================================
// INV-4: Markdown Relative Link Validation (All Existing .md Files)
// ============================================================================

function walkMarkdownFiles(rootDir) {
  const results = [];
  function visit(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => compareLex(a.name, b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name)) continue;
        visit(path.join(currentDir, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        results.push(path.join(currentDir, entry.name));
      }
    }
  }
  visit(rootDir);
  return results;
}

function stripInlineCodeSpans(line) {
  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line[i] === "`") {
      let tickCount = 0;
      while (i + tickCount < n && line[i + tickCount] === "`") tickCount += 1;
      const closer = "`".repeat(tickCount);
      const closeIdx = line.indexOf(closer, i + tickCount);
      if (closeIdx !== -1) {
        out += " ".repeat(closeIdx + tickCount - i);
        i = closeIdx + tickCount;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function parseLinkDestination(rawInner) {
  const trimmed = rawInner.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    if (close !== -1) {
      return trimmed.slice(1, close).trim();
    }
  }
  const wsIdx = trimmed.search(/\s/);
  return wsIdx === -1 ? trimmed : trimmed.slice(0, wsIdx);
}

export function extractMarkdownLinks(markdownText) {
  const links = [];
  const lines = markdownText.replace(/\r\n/g, "\n").split("\n");

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const rawLine = lines[lineIdx];
    const lineNum = lineIdx + 1;

    if (!inFence) {
      const openFence = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
      if (openFence) {
        inFence = true;
        fenceChar = openFence[1][0];
        fenceLen = openFence[1].length;
        continue;
      }
    } else {
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(rawLine)) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const line = stripInlineCodeSpans(rawLine);

    // Reference-style link definition: [label]: target
    const refDef = /^ {0,3}\[[^\]]+\]:\s*(\S+)/.exec(line);
    if (refDef) {
      const dest = parseLinkDestination(refDef[1]);
      if (dest) {
        links.push({ line: lineNum, raw: dest });
      }
      continue;
    }

    // Inline links / images: scan every `](` boundary (supports nested brackets like [![img](a.png)](b.md))
    let pos = 0;
    while (pos < line.length) {
      const boundary = line.indexOf("](", pos);
      if (boundary === -1) break;
      if (boundary > 0 && line[boundary - 1] === "\\") {
        pos = boundary + 2;
        continue;
      }
      // Verify there is an unescaped `[` preceding this `]` on the same line
      if (line.lastIndexOf("[", boundary - 1) === -1) {
        pos = boundary + 2;
        continue;
      }

      let p = boundary + 2;
      let parenDepth = 1;
      while (p < line.length && parenDepth > 0) {
        if (line[p] === "\\" && p + 1 < line.length) {
          p += 2;
          continue;
        }
        if (line[p] === "(") parenDepth += 1;
        else if (line[p] === ")") parenDepth -= 1;
        p += 1;
      }
      if (parenDepth === 0) {
        const inner = line.slice(boundary + 2, p - 1);
        const dest = parseLinkDestination(inner);
        if (dest) {
          links.push({ line: lineNum, raw: dest });
        }
        pos = p;
      } else {
        pos = boundary + 2;
      }
    }
  }

  return links;
}

function createExactCaseChecker(repoRoot) {
  const dirCache = new Map();

  function getDirEntries(dirAbs) {
    let cached = dirCache.get(dirAbs);
    if (!cached) {
      const names = fs.readdirSync(dirAbs);
      const exactSet = new Set(names);
      const lowerMap = new Map();
      for (const name of names) {
        lowerMap.set(name.toLowerCase(), name);
      }
      cached = { exactSet, lowerMap };
      dirCache.set(dirAbs, cached);
    }
    return cached;
  }

  return function verifyTarget(absTarget) {
    const relFromRoot = path.relative(repoRoot, absTarget);
    if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
      return {
        ok: false,
        reason: `resolves outside repository root (${relFromRoot})`,
      };
    }
    if (relFromRoot === "") {
      return { ok: true };
    }

    const segments = relFromRoot.split(path.sep).filter(Boolean);
    let curDir = repoRoot;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (!fs.existsSync(curDir) || !fs.statSync(curDir).isDirectory()) {
        return { ok: false, reason: "target does not exist" };
      }
      const { exactSet, lowerMap } = getDirEntries(curDir);
      if (!exactSet.has(seg)) {
        const diskMatch = lowerMap.get(seg.toLowerCase());
        if (diskMatch) {
          return {
            ok: false,
            reason: `case mismatch (linked "${seg}" but disk has "${diskMatch}")`,
          };
        }
        return { ok: false, reason: "target does not exist" };
      }
      curDir = path.join(curDir, seg);
    }
    return { ok: true };
  };
}

export function checkInv4MarkdownLinks(repoRoot) {
  const errors = [];
  const mdFiles = walkMarkdownFiles(repoRoot);
  const verifyTarget = createExactCaseChecker(repoRoot);
  let checkedLinks = 0;

  for (const mdAbs of mdFiles) {
    const mdRel = toPosixRel(repoRoot, mdAbs);
    const mdDir = path.dirname(mdAbs);
    const content = readUtf8Lf(mdAbs);
    const links = extractMarkdownLinks(content);

    for (const link of links) {
      const raw = link.raw;
      if (raw.startsWith("#") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
        continue;
      }

      const pathPart = raw.split("#")[0].split("?")[0];
      if (!pathPart) continue;

      if (pathPart.includes("\\")) {
        errors.push(
          `INV-4: ${mdRel}:${link.line} link "${raw}" uses backslashes (use POSIX forward slashes "/")`
        );
        continue;
      }

      let decoded;
      try {
        decoded = decodeURIComponent(pathPart);
      } catch {
        errors.push(
          `INV-4: ${mdRel}:${link.line} malformed URL encoding in link "${raw}"`
        );
        continue;
      }

      if (decoded.startsWith("/")) {
        errors.push(
          `INV-4: ${mdRel}:${link.line} absolute-style link "${raw}" is forbidden (use relative path)`
        );
        continue;
      }

      checkedLinks += 1;
      const resolvedAbs = path.resolve(mdDir, decoded);
      const resolvedRel = toPosixRel(repoRoot, resolvedAbs).toLowerCase();
      if (resolvedRel === ".agent-tasks" || resolvedRel.startsWith(".agent-tasks/")) {
        errors.push(
          `INV-4: ${mdRel}:${link.line} link "${raw}" targets internal task workspace .agent-tasks/ (use an inline code span instead)`
        );
        continue;
      }
      if (
        resolvedRel === ".agent-acceptance" ||
        resolvedRel.startsWith(".agent-acceptance/")
      ) {
        errors.push(
          `INV-4: ${mdRel}:${link.line} link "${raw}" targets local acceptance directory .agent-acceptance/ (use an inline code span instead)`
        );
        continue;
      }
      const check = verifyTarget(resolvedAbs);
      if (!check.ok) {
        errors.push(
          `INV-4: ${mdRel}:${link.line} broken link "${raw}" — ${check.reason}`
        );
      }
    }
  }

  return {
    id: "INV-4",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `scanned ${mdFiles.length} markdown files, verified ${checkedLinks} relative links`,
    errors,
    notes: [],
  };
}

// ============================================================================
// INV-5: Stale Fact Guard (AGENTS.md, docs/INDEX.md, docs/{architecture,specs,guides}/)
// ============================================================================

export const STALE_FACT_RULES = [
  {
    id: "stale-command-count-21",
    pattern:
      /(?:^|[^\d])21\s*(?:个\s*)?(?:Tauri\s*|IPC\s*)?(?:后端|backend\s+)?(?:命令|Commands?\b)/i,
    reason: "Tauri command count is no longer 21 (check src-tauri/src/lib.rs)",
  },
  {
    id: "stale-tool-count-9",
    pattern:
      /(?:注册|暴露|内置|提供|共)\s*9\s*个\s*(?:文档语义|语义|结构化|Agent\s*)?工具|\b9\s+(?:structured\s+|semantic\s+|document\s+|agent\s+)?tools\b/i,
    reason:
      "Agent tool count is 15, not 9 (check agent-sidecar/src/protocol/toolSchemas.ts)",
  },
  {
    id: "stale-docblock-count-10",
    pattern:
      /(?:支持|共|仅)\s*10\s*种\s*(?:块级节点|语义块|DocBlock|块类型)|\b10\s+(?:DocBlock(?:\s+variants?)?|semantic\s+block\s+(?:types?|variants?)|block\s+(?:types?|variants?))\b/i,
    reason: "DocBlock has 13 variants, not 10 (check src/types/document.ts)",
  },
  {
    id: "stale-undo-steps-20",
    pattern:
      /(?:^|[^\d])20\s*步\s*`?undoStack`?|`?undoStack`?\s*(?:为|上限)\s*20\s*步|(?:^|[^\d])20[\s-]+steps?\s+(?:of\s+)?`?undoStack`?|`?undoStack`?[^\n.]{0,24}\b20\s*steps?\b|\bMAX_UNDO_STEPS\s*(?:=|is)\s*20\b/i,
    reason: "MAX_UNDO_STEPS is 50, not 20",
  },
  {
    id: "stale-styles-primary-storage",
    pattern:
      /(?:自定义样式|样式模板|主存储|存储于|保存在|写入)[^\n。]{0,24}\.onedoc\/styles\/|(?:custom\s+styles?|style\s+templates?|primary\s+storage|stored\s+in|saved\s+(?:in|to)|written\s+to)[^\n.]{0,28}\.onedoc\/styles\//i,
    reason:
      "Primary style storage moved to <app_data_dir>/styles/*.ods (not .onedoc/styles/)",
  },
  {
    id: "stale-phase2-planned-shipped",
    pattern:
      /(?:docx_patcher|patch_docx|workspace_search|export_docx_redline|无损增量\s*Patch|修订红线|工作区本地全文索引|lossless\s+incremental\s+patch|redline\s+export|workspace\s+full-text\s+search)[^\n。.]{0,36}(?:规划在\s*Phase\s*2|列为\s*Phase\s*2|planned\s+(?:for|in)\s+Phase\s*2|Phase\s*2\s*[（(]?\s*(?:规划中|Planned))/i,
    reason:
      "docx_patcher / redline export / workspace_search are already shipped, not Phase 2 Planned",
  },
  {
    id: "stale-modern-report-numbering",
    pattern:
      /modern-report[^\n]{0,60}(?:编号为|默认编号|defaults?\s+to|default\s+numbering[^\n]{0,16}(?:is|of|:))[^\n]{0,20}1\.1\.1/i,
    reason:
      'modern-report defaults to numbering.enabled = false (schemeId: "none"), not 1.1.1',
  },
  {
    id: "stale-provider-mode-two-way",
    pattern: /ProviderMode[^\n]{0,30}"builtin"\s*\|\s*"custom"/i,
    reason: 'ProviderMode is 3-way ("oauth" | "apikey" | "custom"), not 2-way',
  },
];

function collectInv5LiveDocs(repoRoot) {
  const files = [];
  for (const rel of ["AGENTS.md", "docs/INDEX.md"]) {
    const abs = path.resolve(repoRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push(abs);
    }
  }
  for (const sub of ["docs/architecture", "docs/specs", "docs/guides"]) {
    const dirAbs = path.resolve(repoRoot, sub);
    if (fs.existsSync(dirAbs) && fs.statSync(dirAbs).isDirectory()) {
      files.push(...walkMarkdownFiles(dirAbs));
    }
  }
  return files.sort((a, b) =>
    compareLex(toPosixRel(repoRoot, a), toPosixRel(repoRoot, b))
  );
}

export function checkInv5StaleFacts(repoRoot) {
  const errors = [];
  const targets = collectInv5LiveDocs(repoRoot);

  for (const abs of targets) {
    const rel = toPosixRel(repoRoot, abs);
    const lines = readUtf8Lf(abs).split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const rule of STALE_FACT_RULES) {
        const m = rule.pattern.exec(line);
        if (m) {
          errors.push(
            `INV-5: ${rel}:${idx + 1} [${rule.id}] matched "${m[0].trim()}" — ${rule.reason}`
          );
        }
      }
    }
  }

  return {
    id: "INV-5",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `guarded ${targets.length} live docs against ${STALE_FACT_RULES.length} stale-fact rules`,
    errors,
    notes: [],
  };
}

// ============================================================================
// INV-1 (IPC Commands), INV-2 (Agent Tools), INV-6 (Overview — Wave D2 Hook)
// Path-resilient source extractors iterate candidates until the active
// registry/definition block is matched (safe across Phase 3/4 splits).
// ============================================================================

export function extractRustTauriCommands(rustSource) {
  const cleaned = stripCStyleComments(rustSource);
  const match = /(?:tauri::)?generate_handler!\s*\[([\s\S]*?)\]/.exec(cleaned);
  if (!match) {
    throw new Error(
      "Could not locate `generate_handler![...]` in Rust source"
    );
  }
  const commands = [];
  const seen = new Set();
  for (const rawItem of match[1].split(",")) {
    const trimmed = rawItem.trim();
    if (!trimmed) continue;
    const cmdName = trimmed.split("::").pop().trim();
    if (!/^[a-z0-9_]+$/.test(cmdName)) {
      throw new Error(
        `Unexpected command identifier "${trimmed}" in generate_handler!`
      );
    }
    if (!seen.has(cmdName)) {
      seen.add(cmdName);
      commands.push(cmdName);
    }
  }
  return commands.sort(compareLex);
}

export function extractSidecarAgentTools(tsSource) {
  const cleaned = stripCStyleComments(tsSource, {
    allowSingleQuoteStrings: true,
  });
  const tools = [];
  const seen = new Set();
  for (const m of cleaned.matchAll(
    /\bname\s*:\s*["']([a-z][a-z0-9_]*)["']\s*,\s*\n?\s*label\s*:/g
  )) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.add(name);
      tools.push(name);
    }
  }
  if (tools.length === 0) {
    throw new Error("Zero Agent tools extracted from sidecar tool definitions");
  }
  return tools.sort(compareLex);
}

export function extractRustTopLevelModules(libSource) {
  const cleaned = stripCStyleComments(libSource);
  const mods = [];
  const seen = new Set();
  for (const m of cleaned.matchAll(/^\s*pub\s+mod\s+([a-z0-9_]+)\s*;/gm)) {
    const modName = m[1];
    if (!seen.has(modName)) {
      seen.add(modName);
      mods.push(modName);
    }
  }
  return mods.sort(compareLex);
}

export function extractLocalStorageKeys(repoRoot) {
  const srcDir = path.resolve(repoRoot, "src");
  const keys = new Set();
  if (!fs.existsSync(srcDir)) return [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
        const text = readUtf8Lf(full);
        for (const m of text.matchAll(/\bonedoc\.[A-Za-z0-9_]+\.v1\b/g)) {
          keys.add(m[0]);
        }
      }
    }
  }
  walk(srcDir);
  return [...keys].sort(compareLex);
}

function renderInlineIndexBlock(title, items) {
  const formatted = items.map((item) => `\`${item}\``).join(" · ");
  return `> **${title} (${items.length} total, alphabetical):** ${formatted}`;
}

export function checkInv1IpcCommands(repoRoot, { write = false } = {}) {
  const candidateFiles = [
    "src-tauri/src/commands/mod.rs",
    "src-tauri/src/lib.rs",
  ]
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);

  if (candidateFiles.length === 0) {
    return {
      id: "INV-1",
      status: "fail",
      detail: "missing Rust command registry",
      errors: [
        "INV-1: Missing src-tauri/src/commands/mod.rs and src-tauri/src/lib.rs",
      ],
      notes: [],
    };
  }

  let rustFile = null;
  let commands;
  let lastLocateErr = null;
  try {
    for (const candidate of candidateFiles) {
      try {
        commands = extractRustTauriCommands(readUtf8Lf(candidate.abs));
        rustFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Could not locate `generate_handler![...]`")) {
          lastLocateErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!rustFile) {
      throw (
        lastLocateErr ??
        new Error("Could not locate `generate_handler![...]` in Rust source")
      );
    }
  } catch (err) {
    return {
      id: "INV-1",
      status: "fail",
      detail: "parse error",
      errors: [`INV-1: ${err.message}`],
      notes: [],
    };
  }

  const targetDoc = resolveFirstExisting(repoRoot, [
    "docs/specs/IPC_AND_SIDECAR_RPC.md",
  ]);
  if (!targetDoc) {
    return {
      id: "INV-1",
      status: "pending",
      detail: `${commands.length} Tauri commands discovered in ${rustFile.rel}; awaiting docs/specs/IPC_AND_SIDECAR_RPC.md`,
      errors: [],
      notes: [],
    };
  }

  const errors = [];
  const notes = [];
  let md = readUtf8Lf(targetDoc.abs);
  const syncRes = syncAutoGenBlock(
    md,
    "IPC-COMMANDS",
    renderInlineIndexBlock("Auto-verified Tauri Commands Index", commands),
    { write, required: true }
  );
  if (syncRes.error) {
    errors.push(`INV-1: ${targetDoc.rel}: ${syncRes.error}`);
  } else if (syncRes.changed && write) {
    writeUtf8Lf(targetDoc.abs, syncRes.updated);
    md = syncRes.updated;
    notes.push(`Updated AUTO-GEN:IPC-COMMANDS in ${targetDoc.rel}`);
  }

  for (const cmd of commands) {
    if (!md.includes(`\`${cmd}\``)) {
      errors.push(`INV-1: ${targetDoc.rel} missing Tauri command \`${cmd}\``);
    }
  }

  return {
    id: "INV-1",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${commands.length} Tauri commands (${rustFile.rel}) synced against ${targetDoc.rel}`,
    errors,
    notes,
  };
}

export function checkInv2AgentTools(repoRoot, { write = false } = {}) {
  const candidateFiles = [
    "agent-sidecar/src/protocol/toolSchemas.ts",
    "agent-sidecar/src/tools.ts",
  ]
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);

  if (candidateFiles.length === 0) {
    return {
      id: "INV-2",
      status: "fail",
      detail: "missing sidecar tool definitions",
      errors: [
        "INV-2: Missing agent-sidecar/src/protocol/toolSchemas.ts and agent-sidecar/src/tools.ts",
      ],
      notes: [],
    };
  }

  let toolsFile = null;
  let tools;
  let lastEmptyErr = null;
  try {
    for (const candidate of candidateFiles) {
      try {
        tools = extractSidecarAgentTools(readUtf8Lf(candidate.abs));
        toolsFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Zero Agent tools extracted")) {
          lastEmptyErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!toolsFile) {
      throw (
        lastEmptyErr ??
        new Error("Zero Agent tools extracted from sidecar tool definitions")
      );
    }
  } catch (err) {
    return {
      id: "INV-2",
      status: "fail",
      detail: "parse error",
      errors: [`INV-2: ${err.message}`],
      notes: [],
    };
  }

  const targetDoc = resolveFirstExisting(repoRoot, [
    "docs/specs/AGENT_TOOLS_AND_LINTER.md",
  ]);
  if (!targetDoc) {
    return {
      id: "INV-2",
      status: "pending",
      detail: `${tools.length} Agent tools discovered in ${toolsFile.rel}; awaiting docs/specs/AGENT_TOOLS_AND_LINTER.md`,
      errors: [],
      notes: [],
    };
  }

  const errors = [];
  const notes = [];
  let md = readUtf8Lf(targetDoc.abs);
  const syncRes = syncAutoGenBlock(
    md,
    "AGENT-TOOLS",
    renderInlineIndexBlock("Auto-verified Agent Tools Index", tools),
    { write, required: true }
  );
  if (syncRes.error) {
    errors.push(`INV-2: ${targetDoc.rel}: ${syncRes.error}`);
  } else if (syncRes.changed && write) {
    writeUtf8Lf(targetDoc.abs, syncRes.updated);
    md = syncRes.updated;
    notes.push(`Updated AUTO-GEN:AGENT-TOOLS in ${targetDoc.rel}`);
  }

  for (const tool of tools) {
    if (!md.includes(`\`${tool}\``)) {
      errors.push(`INV-2: ${targetDoc.rel} missing Agent tool \`${tool}\``);
    }
  }

  return {
    id: "INV-2",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${tools.length} Agent tools (${toolsFile.rel}) synced against ${targetDoc.rel}`,
    errors,
    notes,
  };
}

export function checkInv6OverviewInventory(repoRoot) {
  const libFile = resolveFirstExisting(repoRoot, ["src-tauri/src/lib.rs"]);
  if (!libFile) {
    return {
      id: "INV-6",
      status: "fail",
      detail: "missing src-tauri/src/lib.rs",
      errors: ["INV-6: Missing src-tauri/src/lib.rs"],
      notes: [],
    };
  }
  const mods = extractRustTopLevelModules(readUtf8Lf(libFile.abs));
  const keys = extractLocalStorageKeys(repoRoot);
  const targetDoc = resolveFirstExisting(repoRoot, [
    "docs/architecture/OVERVIEW.md",
  ]);
  if (!targetDoc) {
    return {
      id: "INV-6",
      status: "pending",
      detail: `${mods.length} Rust pub mods & ${keys.length} localStorage keys discovered; awaiting docs/architecture/OVERVIEW.md`,
      errors: [],
      notes: [],
    };
  }

  const errors = [];
  const md = readUtf8Lf(targetDoc.abs);
  for (const modName of mods) {
    if (!md.includes(modName)) {
      errors.push(
        `INV-6: ${targetDoc.rel} missing Rust top-level module "${modName}"`
      );
    }
  }
  for (const key of keys) {
    if (!md.includes(key)) {
      errors.push(
        `INV-6: ${targetDoc.rel} missing localStorage key "${key}"`
      );
    }
  }

  return {
    id: "INV-6",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${mods.length} Rust mods & ${keys.length} localStorage keys verified against ${targetDoc.rel}`,
    errors,
    notes: [],
  };
}

// ============================================================================
// INV-7: English-Only Documentation Policy (All .md except README.zh-CN.md)
// ============================================================================

const CJK_OR_FULLWIDTH_RE =
  /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF01-\uFF5E]/;

function isReadmeZhCnLinkTarget(rawDest, mdDir, readmeZhCmp) {
  if (!rawDest || rawDest.startsWith("#") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawDest)) {
    return false;
  }
  const pathPart = rawDest.split("#")[0].split("?")[0];
  if (!pathPart) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return false;
  }
  const resolvedAbs = path.resolve(mdDir, decoded);
  return normalizeComparePath(resolvedAbs) === readmeZhCmp;
}

function stripNonCodeCommentAndCode(line, state) {
  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (state.inHtmlComment) {
      const closeIdx = line.indexOf("-->", i);
      if (closeIdx === -1) {
        return out;
      }
      out += " ".repeat(closeIdx + 3 - i);
      i = closeIdx + 3;
      state.inHtmlComment = false;
      continue;
    }

    if (line[i] === "`") {
      let tickCount = 0;
      while (i + tickCount < n && line[i + tickCount] === "`") tickCount += 1;
      const closer = "`".repeat(tickCount);
      const closeIdx = line.indexOf(closer, i + tickCount);
      if (closeIdx !== -1) {
        out += " ".repeat(closeIdx + tickCount - i);
        i = closeIdx + tickCount;
        continue;
      }
    }

    if (line.startsWith("<!--", i)) {
      state.inHtmlComment = true;
      out += "    ";
      i += 4;
      continue;
    }

    out += line[i];
    i += 1;
  }
  return out;
}

function findMatchingOpenBracket(line, closeBracketIdx) {
  let depth = 1;
  let i = closeBracketIdx - 1;
  while (i >= 0) {
    const ch = line[i];
    const isEscaped = i > 0 && line[i - 1] === "\\";
    if (!isEscaped) {
      if (ch === "]") depth += 1;
      else if (ch === "[") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    i -= 1;
  }
  return -1;
}

function stripReadmeZhCnLinks(line, mdDir, readmeZhCmp) {
  let out = line;
  let pos = 0;
  while (pos < out.length) {
    const boundary = out.indexOf("](", pos);
    if (boundary === -1) break;
    if (boundary > 0 && out[boundary - 1] === "\\") {
      pos = boundary + 2;
      continue;
    }

    let p = boundary + 2;
    let parenDepth = 1;
    while (p < out.length && parenDepth > 0) {
      if (out[p] === "\\" && p + 1 < out.length) {
        p += 2;
        continue;
      }
      if (out[p] === "(") parenDepth += 1;
      else if (out[p] === ")") parenDepth -= 1;
      p += 1;
    }
    if (parenDepth !== 0) {
      pos = boundary + 2;
      continue;
    }

    const inner = out.slice(boundary + 2, p - 1);
    const dest = parseLinkDestination(inner);
    if (isReadmeZhCnLinkTarget(dest, mdDir, readmeZhCmp)) {
      const openBracket = findMatchingOpenBracket(out, boundary);
      if (openBracket !== -1) {
        out =
          out.slice(0, openBracket) +
          " ".repeat(p - openBracket) +
          out.slice(p);
      }
    }
    pos = p;
  }
  return out;
}

export function checkInv7EnglishDocsPolicy(repoRoot) {
  const errors = [];
  const mdFiles = walkMarkdownFiles(repoRoot);
  const readmeZhCmp = normalizeComparePath(
    path.resolve(repoRoot, "README.zh-CN.md")
  );
  let checkedFiles = 0;

  for (const mdAbs of mdFiles) {
    const mdRel = toPosixRel(repoRoot, mdAbs);
    if (mdRel === "README.zh-CN.md") continue;

    checkedFiles += 1;
    const mdDir = path.dirname(mdAbs);
    const lines = readUtf8Lf(mdAbs).split("\n");
    let inFence = false;
    let fenceChar = "";
    let fenceLen = 0;
    const commentState = { inHtmlComment: false };

    for (let idx = 0; idx < lines.length; idx += 1) {
      const rawLine = lines[idx];
      const lineNum = idx + 1;

      if (!inFence) {
        if (!commentState.inHtmlComment) {
          const openFence = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
          if (openFence) {
            inFence = true;
            fenceChar = openFence[1][0];
            fenceLen = openFence[1].length;
            continue;
          }
        }
      } else {
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(rawLine)) {
          inFence = false;
          fenceChar = "";
          fenceLen = 0;
        }
        continue;
      }

      const stripped = stripNonCodeCommentAndCode(rawLine, commentState);
      const prose = stripReadmeZhCnLinks(stripped, mdDir, readmeZhCmp);
      const match = CJK_OR_FULLWIDTH_RE.exec(prose);
      if (match) {
        const start = Math.max(0, match.index - 12);
        const end = Math.min(prose.length, match.index + 24);
        const snippet = prose.slice(start, end).trim();
        errors.push(
          `INV-7: ${mdRel}:${lineNum} non-English/CJK text found outside code spans ("${snippet}") — all docs except README.zh-CN.md must be in English`
        );
      }
    }
  }

  return {
    id: "INV-7",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `verified English-only prose across ${checkedFiles} markdown file(s) (README.zh-CN.md exempt)`,
    errors,
    notes: [],
  };
}

// ============================================================================
// INV-8: Task Workspace Integrity (.agent-tasks/)
// ============================================================================

const BOARD_EXPECTED_HEADER =
  "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |";
const ALLOWED_TASK_ROOT_ENTRIES = new Set([
  "BOARD.md",
  "README.md",
  "active",
  "archive",
]);
const EPIC_BOARD_STATES = new Set(["PLANNING", "TODO"]);
const SUBTASK_BOARD_STATES = new Set([
  "TODO",
  "IN_PROGRESS",
  "BLOCKED",
  "IN_REVIEW",
  "DONE",
]);
const SUBTASK_KINDS = new Set([
  "[refactor]",
  "[fix]",
  "[perf]",
  "[feat]",
  "[docs]",
  "[chore]",
  "[test]",
  "[spike]",
]);

function unwrapBackticks(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("`") && trimmed.endsWith("`")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseSingleBoardTable(boardText, errors) {
  const lines = boardText.split("\n");
  let inFence = false;
  let tableCount = 0;
  let inTable = false;
  let sawSeparator = false;
  const rows = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const raw = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const trimmed = raw.trim();
    if (!trimmed.startsWith("|")) {
      if (inTable) {
        inTable = false;
        sawSeparator = false;
      }
      continue;
    }

    if (!inTable) {
      inTable = true;
      sawSeparator = false;
      tableCount += 1;
      if (tableCount > 1) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${lineNum} multiple tables detected (must keep strictly one table)`
        );
      }
      if (trimmed !== BOARD_EXPECTED_HEADER) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${lineNum} header mismatch (expected "${BOARD_EXPECTED_HEADER}")`
        );
      }
      continue;
    }

    if (!sawSeparator) {
      if (!/^\|(?:\s*:?-+:?\s*\|)+$/.test(trimmed)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${lineNum} invalid markdown table separator`
        );
      }
      sawSeparator = true;
      continue;
    }

    const cells = trimmed.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length !== 7) {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${lineNum} expected 7 columns, found ${cells.length}`
      );
      continue;
    }

    rows.push({
      lineNum,
      id: unwrapBackticks(cells[0]),
      summary: cells[1],
      kind: unwrapBackticks(cells[2]),
      status: unwrapBackticks(cells[3]),
      depsRaw: cells[4],
      ownerRaw: cells[5],
      detailRaw: cells[6],
    });
  }

  if (tableCount === 0) {
    errors.push("INV-8: .agent-tasks/BOARD.md missing master markdown table");
  }
  return rows;
}

function collectTaskMarkdownFiles(dirAbs) {
  const out = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTaskMarkdownFiles(abs));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(abs);
    }
  }
  return out;
}

function hasGitHead(repoRoot) {
  if (!fs.existsSync(path.join(repoRoot, ".git"))) return false;
  const res = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return res.status === 0;
}

export function checkInv8TaskWorkspace(repoRoot) {
  const tasksAbs = path.join(repoRoot, ".agent-tasks");
  if (!fs.existsSync(tasksAbs)) {
    return {
      id: "INV-8",
      status: "pass",
      detail: "no .agent-tasks/ directory present (skipped)",
      errors: [],
      notes: [],
    };
  }
  if (!fs.statSync(tasksAbs).isDirectory()) {
    return {
      id: "INV-8",
      status: "fail",
      detail: ".agent-tasks exists but is not a directory",
      errors: ["INV-8: .agent-tasks must be a directory"],
      notes: [],
    };
  }

  const errors = [];
  const verifyTarget = createExactCaseChecker(repoRoot);

  // 1. Validate root entries and required paths
  const rootEntries = fs.readdirSync(tasksAbs, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (!ALLOWED_TASK_ROOT_ENTRIES.has(entry.name)) {
      errors.push(
        `INV-8: .agent-tasks/${entry.name} is forbidden at workspace root`
      );
    }
  }
  const boardAbs = path.join(tasksAbs, "BOARD.md");
  const readmeAbs = path.join(tasksAbs, "README.md");
  const activeAbs = path.join(tasksAbs, "active");
  const archiveAbs = path.join(tasksAbs, "archive");

  for (const [reqPath, label] of [
    [boardAbs, "BOARD.md"],
    [readmeAbs, "README.md"],
  ]) {
    if (!fs.existsSync(reqPath) || !fs.statSync(reqPath).isFile()) {
      errors.push(`INV-8: .agent-tasks/${label} is missing`);
    }
  }
  if (!fs.existsSync(activeAbs) || !fs.statSync(activeAbs).isDirectory()) {
    errors.push("INV-8: .agent-tasks/active/ directory is missing");
  }

  // 2. Scan active/ and archive/ directories
  const activeEpics = new Map();
  if (fs.existsSync(activeAbs) && fs.statSync(activeAbs).isDirectory()) {
    for (const entry of fs.readdirSync(activeAbs, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        errors.push(
          `INV-8: .agent-tasks/active/${entry.name} loose file forbidden at active/ root`
        );
        continue;
      }
      const m = /^(E\d{2})-.+$/.exec(entry.name);
      if (!m) {
        errors.push(
          `INV-8: .agent-tasks/active/${entry.name} must match E0X-<slug>`
        );
        continue;
      }
      const epicId = m[1];
      if (activeEpics.has(epicId)) {
        errors.push(
          `INV-8: duplicate active Epic directory for ${epicId}`
        );
        continue;
      }
      const epicDirAbs = path.join(activeAbs, entry.name);
      const children = fs.readdirSync(epicDirAbs, { withFileTypes: true });
      const tFiles = new Set();
      let hasEpicMd = false;
      for (const child of children) {
        if (child.isDirectory()) {
          errors.push(
            `INV-8: .agent-tasks/active/${entry.name}/${child.name} subdirectories are forbidden`
          );
          continue;
        }
        if (child.name === "EPIC.md") {
          hasEpicMd = true;
          const epicTxt = readUtf8Lf(path.join(epicDirAbs, "EPIC.md"));
          if (
            /^- \*\*(状态|进度|当前形态)\*\*：/m.test(epicTxt) ||
            /^##\s+(?:\d+\.\s*)?进度日志/m.test(epicTxt) ||
            /\bPLANNING\b/.test(epicTxt)
          ) {
            errors.push(
              `INV-8: .agent-tasks/active/${entry.name}/EPIC.md must remain static (no status, PLANNING tag, counters, or logs)`
            );
          }
        } else if (/^T\d{2}-.+\.md$/.test(child.name)) {
          tFiles.add(child.name);
          const tTxt = readUtf8Lf(path.join(epicDirAbs, child.name));
          if (/^- \*\*状态\*\*：/m.test(tTxt)) {
            errors.push(
              `INV-8: .agent-tasks/active/${entry.name}/${child.name} must not duplicate status header`
            );
          }
          if (!/接力现场（Handoff/.test(tTxt)) {
            errors.push(
              `INV-8: .agent-tasks/active/${entry.name}/${child.name} missing Handoff section`
            );
          }
        } else {
          errors.push(
            `INV-8: .agent-tasks/active/${entry.name}/${child.name} unexpected file (only EPIC.md and T0Y-*.md allowed)`
          );
        }
      }
      if (!hasEpicMd) {
        errors.push(
          `INV-8: .agent-tasks/active/${entry.name}/EPIC.md is missing`
        );
      }
      activeEpics.set(epicId, { dirName: entry.name, dirAbs: epicDirAbs, tFiles });
    }
  }

  const archivedEpics = new Set();
  if (fs.existsSync(archiveAbs)) {
    if (!fs.statSync(archiveAbs).isDirectory()) {
      errors.push("INV-8: .agent-tasks/archive must be a directory");
    } else {
      for (const entry of fs.readdirSync(archiveAbs, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          errors.push(
            `INV-8: .agent-tasks/archive/${entry.name} loose file forbidden (no archive index)`
          );
          continue;
        }
        const m = /^\d{4}-\d{2}-(E\d{2})-.+$/.exec(entry.name);
        if (!m) {
          errors.push(
            `INV-8: .agent-tasks/archive/${entry.name} must match YYYY-MM-E0X-<slug>`
          );
          continue;
        }
        if (activeEpics.has(m[1])) {
          errors.push(
            `INV-8: ${m[1]} exists in both active/ and archive/`
          );
        }
        archivedEpics.add(m[1]);
      }
    }
  }

  // 3. Parse BOARD.md and validate rows, bijection, deps & DONE SHA ancestry
  const rows = fs.existsSync(boardAbs)
    ? parseSingleBoardTable(readUtf8Lf(boardAbs), errors)
    : [];

  const boardIds = new Set();
  const epicRows = new Map();
  const subtaskRows = [];

  for (const row of rows) {
    if (boardIds.has(row.id)) {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} duplicate ID "${row.id}"`
      );
      continue;
    }
    boardIds.add(row.id);

    if (/^E\d{2}$/.test(row.id)) {
      epicRows.set(row.id, row);
      if (row.kind !== "Epic") {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} Epic ${row.id} has invalid type "${row.kind}"`
        );
      }
      if (!EPIC_BOARD_STATES.has(row.status)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} Epic ${row.id} status "${row.status}" must be PLANNING or TODO`
        );
      }
    } else if (/^E\d{2}-T\d{2}$/.test(row.id)) {
      subtaskRows.push(row);
      if (!SUBTASK_KINDS.has(row.kind)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} has invalid type "${row.kind}"`
        );
      }
      if (!SUBTASK_BOARD_STATES.has(row.status)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} has invalid status "${row.status}"`
        );
      }
    } else {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} invalid task ID "${row.id}"`
      );
    }
  }

  const seenSubtaskFiles = new Map();
  for (const [epicId, info] of activeEpics) {
    seenSubtaskFiles.set(epicId, new Set());
    const epicRow = epicRows.get(epicId);
    if (!epicRow) {
      errors.push(
        `INV-8: active/${info.dirName} has no Epic row in .agent-tasks/BOARD.md`
      );
      continue;
    }
    if (epicRow.status === "PLANNING" && info.tFiles.size > 0) {
      errors.push(
        `INV-8: PLANNING Epic ${epicId} must not contain expanded T0Y files (${[...info.tFiles].join(", ")})`
      );
    }
    if (epicRow.status === "TODO" && info.tFiles.size === 0) {
      errors.push(
        `INV-8: expanded TODO Epic ${epicId} has no T0Y-*.md files in active/${info.dirName}`
      );
    }
  }

  for (const [epicId, row] of epicRows) {
    const info = activeEpics.get(epicId);
    const linkMatch = /^\[[^\]]+\]\(([^)]+)\)$/.exec(row.detailRaw);
    if (!linkMatch) {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} Epic ${epicId} missing detail link`
      );
    } else if (info) {
      const expectedTarget = `./active/${info.dirName}/EPIC.md`;
      if (linkMatch[1] !== expectedTarget) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} Epic ${epicId} link "${linkMatch[1]}" must point to "${expectedTarget}"`
        );
      }
    } else {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} Epic ${epicId} missing active directory`
      );
    }
  }

  const gitReady = hasGitHead(repoRoot);
  for (const row of subtaskRows) {
    const parentEpicId = row.id.slice(0, 3);
    const parentRow = epicRows.get(parentEpicId);
    const parentInfo = activeEpics.get(parentEpicId);
    if (!parentRow) {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} references missing Epic ${parentEpicId}`
      );
    } else if (parentRow.status === "PLANNING") {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} cannot exist under PLANNING Epic ${parentEpicId}`
      );
    }

    const linkMatch = /^\[[^\]]+\]\(([^)]+)\)$/.exec(row.detailRaw);
    if (!linkMatch) {
      errors.push(
        `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} missing detail link`
      );
    } else if (parentInfo) {
      const relPrefix = `./active/${parentInfo.dirName}/`;
      if (!linkMatch[1].startsWith(relPrefix)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} subtask ${row.id} link "${linkMatch[1]}" must target ${relPrefix}`
        );
      } else {
        const fileName = linkMatch[1].slice(relPrefix.length);
        const seen = seenSubtaskFiles.get(parentEpicId);
        if (seen.has(fileName)) {
          errors.push(
            `INV-8: .agent-tasks/BOARD.md:${row.lineNum} duplicate link to ${relPrefix}${fileName}`
          );
        }
        seen.add(fileName);
        if (!parentInfo.tFiles.has(fileName)) {
          errors.push(
            `INV-8: .agent-tasks/BOARD.md:${row.lineNum} target ${relPrefix}${fileName} missing on disk`
          );
        }
      }
    }

    if (row.status === "DONE" && row.kind !== "[spike]") {
      const shaMatch = /\b([0-9a-f]{7,40})\b/i.exec(row.ownerRaw);
      if (!shaMatch) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} DONE task ${row.id} must record a landed commit SHA in 认领 / 分支`
        );
      } else if (gitReady) {
        const sha = shaMatch[1];
        const anc = spawnSync(
          "git",
          ["merge-base", "--is-ancestor", sha, "HEAD"],
          { cwd: repoRoot, encoding: "utf8" }
        );
        if (anc.error == null && anc.status !== 0) {
          errors.push(
            `INV-8: .agent-tasks/BOARD.md:${row.lineNum} DONE task ${row.id} SHA "${sha}" is not an ancestor of HEAD`
          );
        }
      }
    }
  }

  for (const [epicId, info] of activeEpics) {
    const seen = seenSubtaskFiles.get(epicId);
    for (const fileName of info.tFiles) {
      if (!seen.has(fileName)) {
        errors.push(
          `INV-8: active/${info.dirName}/${fileName} is an orphan file not listed in BOARD.md`
        );
      }
    }
  }

  // 4. Validate dependency tokens and closure against BOARD.md / archive/
  for (const row of rows) {
    const depsText = row.depsRaw.trim();
    if (depsText === "-") continue;
    const deps = depsText.split(",").map((d) => unwrapBackticks(d));
    for (const dep of deps) {
      const depMatch = /^(E\d{2})(?:-T\d{2})?$/.exec(dep);
      if (!depMatch) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} invalid dependency token "${dep}"`
        );
        continue;
      }
      const parentEpic = depMatch[1];
      const inBoard = boardIds.has(dep);
      const inArchive = archivedEpics.has(parentEpic);
      if (!inBoard && !inArchive) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${row.lineNum} unresolved dependency "${dep}" (neither in BOARD.md nor archive/)`
        );
      }
    }
  }

  // 5. Verify internal Markdown links across .agent-tasks/**/*.md
  const taskMdFiles = collectTaskMarkdownFiles(tasksAbs);
  for (const mdAbs of taskMdFiles) {
    const mdRel = toPosixRel(repoRoot, mdAbs);
    const mdDir = path.dirname(mdAbs);
    const links = extractMarkdownLinks(readUtf8Lf(mdAbs));
    for (const link of links) {
      const raw = link.raw;
      if (/^file:/i.test(raw)) {
        errors.push(
          `INV-8: ${mdRel}:${link.line} file:// link "${raw}" is forbidden`
        );
        continue;
      }
      if (raw.startsWith("#") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
        continue;
      }
      const pathPart = raw.split("#")[0].split("?")[0];
      if (!pathPart) continue;
      if (pathPart.includes("\\") || pathPart.startsWith("/")) {
        errors.push(
          `INV-8: ${mdRel}:${link.line} link "${raw}" must be a POSIX relative path`
        );
        continue;
      }
      let decoded;
      try {
        decoded = decodeURIComponent(pathPart);
      } catch {
        errors.push(
          `INV-8: ${mdRel}:${link.line} malformed link encoding "${raw}"`
        );
        continue;
      }
      const check = verifyTarget(path.resolve(mdDir, decoded));
      if (!check.ok) {
        errors.push(
          `INV-8: ${mdRel}:${link.line} broken link "${raw}" — ${check.reason}`
        );
      }
    }
  }

  // 6. Forbid committing .agent-tasks/ changes on non-main branches
  if (gitReady) {
    const brRes = spawnSync(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: repoRoot, encoding: "utf8" }
    );
    const branch = brRes.status === 0 ? brRes.stdout.trim() : "";
    if (branch && branch !== "HEAD" && branch !== "main") {
      const hasMain =
        spawnSync("git", ["rev-parse", "--verify", "main"], {
          cwd: repoRoot,
          encoding: "utf8",
        }).status === 0;
      if (hasMain) {
        const baseRes = spawnSync("git", ["merge-base", "HEAD", "main"], {
          cwd: repoRoot,
          encoding: "utf8",
        });
        const baseSha = baseRes.status === 0 ? baseRes.stdout.trim() : "";
        if (baseSha) {
          const diffRes = spawnSync(
            "git",
            ["diff", "--name-only", baseSha, "HEAD", "--", ".agent-tasks/"],
            { cwd: repoRoot, encoding: "utf8" }
          );
          const touched =
            diffRes.status === 0 ? diffRes.stdout.trim() : "";
          if (touched) {
            const files = touched.split(/\r?\n/).filter(Boolean).join(", ");
            errors.push(
              `INV-8: non-main branch "${branch}" must not commit changes under .agent-tasks/ (${files})`
            );
          }
        }
      }
    }
  }

  return {
    id: "INV-8",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `validated ${rows.length} board rows, ${activeEpics.size} active epic(s), ${archivedEpics.size} archived epic(s) across ${taskMdFiles.length} task file(s)`,
    errors,
    notes: [],
  };
}

// ============================================================================
// Orchestrator & CLI Entrypoint
// ============================================================================

export function parseArgs(argv) {
  let write = false;
  let repoRoot = DEFAULT_REPO_ROOT;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--write") {
      write = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing directory path after --root");
      }
      repoRoot = path.resolve(process.cwd(), next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { write, repoRoot };
}

export function runVerifyDocs({
  repoRoot = DEFAULT_REPO_ROOT,
  write = false,
} = {}) {
  const results = [
    checkInv1IpcCommands(repoRoot, { write }),
    checkInv2AgentTools(repoRoot, { write }),
    checkInv3DocBlock(repoRoot, { write }),
    checkInv4MarkdownLinks(repoRoot),
    checkInv5StaleFacts(repoRoot),
    checkInv6OverviewInventory(repoRoot),
    checkInv7EnglishDocsPolicy(repoRoot),
    checkInv8TaskWorkspace(repoRoot),
  ];

  // If --write modified any AUTO-GEN block, re-verify read-only to guarantee post-write consistency
  const anyNotes = results.some((r) => r.notes.length > 0);
  if (write && anyNotes) {
    const postResults = [
      checkInv1IpcCommands(repoRoot, { write: false }),
      checkInv2AgentTools(repoRoot, { write: false }),
      checkInv3DocBlock(repoRoot, { write: false }),
      checkInv4MarkdownLinks(repoRoot),
      checkInv5StaleFacts(repoRoot),
      checkInv6OverviewInventory(repoRoot),
      checkInv7EnglishDocsPolicy(repoRoot),
      checkInv8TaskWorkspace(repoRoot),
    ];
    for (let i = 0; i < postResults.length; i += 1) {
      postResults[i].notes = results[i].notes;
    }
    return postResults;
  }

  return results;
}

function main() {
  const { write, repoRoot } = parseArgs(process.argv.slice(2));
  const startMs = Date.now();
  const results = runVerifyDocs({ repoRoot, write });
  const elapsedMs = Date.now() - startMs;

  const allErrors = [];
  for (const res of results) {
    const tag =
      res.status === "pass"
        ? "PASS"
        : res.status === "pending"
        ? "PENDING"
        : "FAIL";
    console.log(
      `[verify-docs] ${tag.padEnd(7)} ${res.id} — ${res.detail ?? ""}`
    );
    for (const note of res.notes) {
      console.log(`  [write] ${note}`);
    }
    for (const err of res.errors) {
      allErrors.push(err);
    }
  }

  if (allErrors.length > 0) {
    console.error(
      `\n[verify-docs] FAILED (${allErrors.length} error(s), ${elapsedMs}ms):`
    );
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const activeCount = results.filter((r) => r.status === "pass").length;
  const pendingCount = results.filter((r) => r.status === "pending").length;
  console.log(
    `[verify-docs] OK (${activeCount} active passed, ${pendingCount} reserved hooks pending, ${elapsedMs}ms)`
  );
}

const isEntrypoint =
  process.argv[1] &&
  normalizeComparePath(process.argv[1]) === normalizeComparePath(SCRIPT_PATH);

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`[verify-docs] ERROR: ${err.message}`);
    process.exit(1);
  }
}

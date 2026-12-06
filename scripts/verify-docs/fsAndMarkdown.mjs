import fs from "node:fs";
import path from "node:path";

/**
 * Shared filesystem, path, comment-stripping, AUTO-GEN block, and Markdown
 * helper utilities used across OneDoc documentation invariants (INV-1..INV-8).
 */

export const SKIP_WALK_DIRS = new Set([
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

export function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

export function resolveFirstExisting(repoRoot, candidates) {
  for (const rel of candidates) {
    const abs = path.resolve(repoRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return { rel, abs };
    }
  }
  return null;
}

export function readUtf8Lf(absPath) {
  return fs.readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
}

export function writeUtf8Lf(absPath, content) {
  fs.writeFileSync(absPath, content.replace(/\r\n/g, "\n"), "utf8");
}

export function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function diffSets(leftSet, rightSet) {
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

export function skipQuotedLiteral(source, startIdx) {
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

export function renderInlineIndexBlock(title, items) {
  const formatted = items.map((item) => `\`${item}\``).join(" · ");
  return `> **${title} (${items.length} total, alphabetical):** ${formatted}`;
}

// ============================================================================
// Markdown Walking, Link Parsing & Exact-Case Path Resolution
// ============================================================================

export function walkMarkdownFiles(rootDir) {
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

export function parseLinkDestination(rawInner) {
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

export function createExactCaseChecker(repoRoot) {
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

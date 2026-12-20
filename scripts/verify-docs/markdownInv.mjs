import fs from "node:fs";
import path from "node:path";
import { readTauriCommandRegistry } from "./contractsInv.mjs";
import {
  compareLex,
  createExactCaseChecker,
  extractMarkdownLinks,
  normalizeComparePath,
  parseLinkDestination,
  readUtf8Lf,
  toPosixRel,
  walkMarkdownFiles,
} from "./fsAndMarkdown.mjs";

/**
 * Markdown documentation policy & link invariants (INV-4, INV-5, INV-7):
 * - INV-4: Relative Markdown links exist with exact case sensitivity & isolation
 * - INV-5: Stale fact guard across AGENTS.md, docs/INDEX.md, and live docs
 * - INV-7: English-only documentation policy (README.zh-CN.md exempt)
 */

// ============================================================================
// INV-4: Markdown Relative Link Validation (All Existing .md Files)
// ============================================================================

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

// Domain subtotals and Sidecar RPC commands have their own inventories.
const TAURI_TOTAL = /(?<![\w.])(\d+)\s*(?:个\s*)?(?:(?:Tauri|IPC|Rust)\s*)?(?:后端|(?:backend|active)\s+)?(?:命令|commands?\b)/gi;

export const STALE_FACT_RULES = [
  {
    id: "stale-tool-count-9",
    pattern:
      /(?:注册|暴露|内置|提供|共)\s*9\s*个\s*(?:文档语义|语义|结构化|Agent\s*)?工具|\b9\s+(?:structured\s+|semantic\s+|document\s+|agent\s+)?tools\b/i,
    reason:
      "Agent tool count is 13, not 9 (check agent-sidecar/src/protocol/toolSchemas.ts)",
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
      "Primary template storage moved to <app_data_dir>/templates/*.dotx and .odtpl (not .onedoc/styles/)",
  },
  {
    id: "stale-phase2-planned-shipped",
    pattern:
      /(?:docx_patcher|workspace_search|export_docx_redline|无损增量\s*Patch|修订红线|工作区本地全文索引|lossless\s+incremental\s+patch|redline\s+export|workspace\s+full-text\s+search)[^\n。.]{0,36}(?:规划在\s*Phase\s*2|列为\s*Phase\s*2|planned\s+(?:for|in)\s+Phase\s*2|Phase\s*2\s*[（(]?\s*(?:规划中|Planned))/i,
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
  let commandCount;
  try {
    commandCount = readTauriCommandRegistry(repoRoot).commands.length;
  } catch (err) {
    errors.push(`INV-5: Cannot verify Tauri command totals. ${err.message}`);
  }

  for (const abs of targets) {
    const rel = toPosixRel(repoRoot, abs);
    const lines = readUtf8Lf(abs).split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const [claim, count] of line.matchAll(TAURI_TOTAL)) {
        if (/^\d+\s+commands?$/i.test(claim) && /\bRPC\b|\bRpcCommand\b/i.test(line)) continue;
        if (commandCount !== undefined && Number(count) !== commandCount) {
          errors.push(
            `INV-5: ${rel}:${idx + 1} [stale-command-count] "${claim}" conflicts with ${commandCount} registered commands. Link to the generated IPC index.`
          );
        }
      }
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
    detail: `checked Tauri totals and ${STALE_FACT_RULES.length} other stale-fact rules in ${targets.length} live docs`,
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

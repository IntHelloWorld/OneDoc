#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

/**
 * Explicit ratchet whitelist of historical circular dependencies in `src/`.
 * Only allowed to shrink as refactoring progresses — any new cycle fails the gate.
 */
export const KNOWN_CYCLES = Object.freeze([
  "src/lib/agentEngine.ts -> src/store/useAppStore.ts -> src/lib/agentEngine.ts",
]);

/**
 * Explicit ratchet whitelist of historical DAG boundary violations in `src/`.
 * Only allowed to shrink as refactoring progresses — any new violation fails the gate.
 */
export const KNOWN_DAG_VIOLATIONS = Object.freeze([
  "store-no-agent: src/store/useAppStore.ts -> src/lib/agentEngine.ts",
  "pure-lib-no-tauri: src/lib/workspaceSync.ts -> src/lib/tauriBridge.ts",
]);

const NON_PURE_LIB_EXACT = new Set([
  "src/lib/agentEngine.ts",
  "src/lib/tauriBridge.ts",
  "src/lib/odPreviewController.ts",
  "src/lib/providerUtils.ts",
]);

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "new",
  "else",
  "do",
  "export",
  "default",
]);

const REGEX_PREV_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "?",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
]);

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function normalizeComparePath(p, platform = process.platform) {
  let normalized = path.resolve(p).replace(/\\/g, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }
  normalized = normalized.replace(/\/+$/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isProductionSourceFile(relPath) {
  if (!/\.(ts|tsx)$/.test(relPath)) return false;
  if (relPath.endsWith(".d.ts")) return false;
  if (/\.(test|spec)\.(ts|tsx)$/.test(relPath)) return false;
  if (/(^|\/)__tests__\//.test(relPath)) return false;
  return true;
}

function collectSourceFiles(srcDir, rootDir) {
  const files = [];
  if (!fs.existsSync(srcDir)) return files;

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => compareLex(a.name, b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "node_modules") {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        const rel = toPosixRel(rootDir, fullPath);
        if (isProductionSourceFile(rel)) {
          files.push({ rel, abs: fullPath });
        }
      }
    }
  }

  walk(srcDir);
  return files;
}

/**
 * Strip comments, regex literals, and template literal text, while replacing single/double
 * quoted string literals with indexed placeholder tokens (`__STR_<id>__`).
 *
 * This guarantees string contents (e.g. `"; import x from './fake'"` or `"localStorage"`)
 * can never create false-positive imports or `localStorage` hits, while preserving exact
 * module specifier strings for import/export extraction.
 */
export function tokenizeForStaticScan(source, { isTsx = false } = {}) {
  const out = [];
  const strings = [];
  const len = source.length;
  let i = 0;
  let lastTokenType = "punct";
  let lastTokenValue = ";";
  const templateBraceDepths = [];

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    // Single-line comment
    if (ch === "/" && next === "/") {
      out.push(" ", " ");
      i += 2;
      while (i < len && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < len) {
        if (source[i] === "*" && i + 1 < len && source[i + 1] === "/") {
          out.push(" ", " ");
          i += 2;
          break;
        }
        out.push(source[i] === "\n" ? "\n" : " ");
        i += 1;
      }
      continue;
    }

    // JSX closing tag `</...` in .tsx files must not trigger regex scanning on `/`
    if (isTsx && ch === "<" && next === "/") {
      out.push("</");
      i += 2;
      lastTokenType = "punct";
      lastTokenValue = "</";
      continue;
    }

    // Regex literal (when `/` cannot be division)
    if (
      ch === "/" &&
      ((lastTokenType === "punct" && REGEX_PREV_PUNCT.has(lastTokenValue)) ||
        (lastTokenType === "ident" && REGEX_PREV_KEYWORDS.has(lastTokenValue)))
    ) {
      out.push(" ");
      i += 1;
      let inClass = false;
      while (i < len && source[i] !== "\n") {
        const c = source[i];
        if (c === "\\") {
          out.push(" ");
          i += 1;
          if (i < len && source[i] !== "\n") {
            out.push(" ");
            i += 1;
          }
          continue;
        }
        if (c === "[") {
          inClass = true;
        } else if (c === "]") {
          inClass = false;
        } else if (c === "/" && !inClass) {
          out.push(" ");
          i += 1;
          while (i < len && /[a-z]/i.test(source[i])) {
            out.push(" ");
            i += 1;
          }
          break;
        }
        out.push(" ");
        i += 1;
      }
      lastTokenType = "literal";
      lastTokenValue = "regex";
      continue;
    }

    // Single or double quoted string (terminates on unescaped newline so JSX apostrophes stay local)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let value = "";
      let closed = false;
      i += 1;
      while (i < len && source[i] !== "\n" && source[i] !== "\r") {
        const c = source[i];
        if (c === "\\") {
          i += 1;
          if (i < len) {
            if (source[i] !== "\n" && source[i] !== "\r") {
              value += source[i];
            }
            i += 1;
          }
          continue;
        }
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        value += c;
        i += 1;
      }
      if (closed) {
        const id = strings.length;
        strings.push(value);
        out.push(` __STR_${id}__ `);
      } else {
        out.push(" ");
      }
      lastTokenType = "literal";
      lastTokenValue = "string";
      continue;
    }

    // Template literal (preserve `${...}` code expressions, mask raw text)
    if (ch === "`") {
      out.push(" ");
      i += 1;
      while (i < len) {
        const c = source[i];
        if (c === "\\") {
          out.push(" ");
          i += 1;
          if (i < len) {
            out.push(source[i] === "\n" ? "\n" : " ");
            i += 1;
          }
          continue;
        }
        if (c === "$" && i + 1 < len && source[i + 1] === "{") {
          out.push(" ", "{");
          i += 2;
          templateBraceDepths.push(1);
          lastTokenType = "punct";
          lastTokenValue = "{";
          break;
        }
        if (c === "`") {
          out.push(" ");
          i += 1;
          lastTokenType = "literal";
          lastTokenValue = "template";
          break;
        }
        out.push(c === "\n" ? "\n" : " ");
        i += 1;
      }
      continue;
    }

    // Track braces inside template `${...}` expressions
    if (templateBraceDepths.length > 0 && ch === "{") {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      out.push(ch);
      i += 1;
      lastTokenType = "punct";
      lastTokenValue = "{";
      continue;
    }
    if (templateBraceDepths.length > 0 && ch === "}") {
      templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      out.push(ch);
      i += 1;
      if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
        templateBraceDepths.pop();
        while (i < len) {
          const c = source[i];
          if (c === "\\") {
            out.push(" ");
            i += 1;
            if (i < len) {
              out.push(source[i] === "\n" ? "\n" : " ");
              i += 1;
            }
            continue;
          }
          if (c === "$" && i + 1 < len && source[i + 1] === "{") {
            out.push(" ", "{");
            i += 2;
            templateBraceDepths.push(1);
            lastTokenType = "punct";
            lastTokenValue = "{";
            break;
          }
          if (c === "`") {
            out.push(" ");
            i += 1;
            lastTokenType = "literal";
            lastTokenValue = "template";
            break;
          }
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      lastTokenType = "punct";
      lastTokenValue = "}";
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_$]/.test(source[end])) {
        end += 1;
      }
      const word = source.slice(i, end);
      out.push(word);
      lastTokenType = "ident";
      lastTokenValue = word;
      i = end;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[0-9a-fA-FxXoObBn._]/.test(source[end])) {
        end += 1;
      }
      out.push(source.slice(i, end));
      lastTokenType = "literal";
      lastTokenValue = "number";
      i = end;
      continue;
    }

    // Whitespace
    if (/\s/.test(ch)) {
      out.push(ch);
      i += 1;
      continue;
    }

    // Arrow `=>` allows a following regex literal
    if (ch === "=" && next === ">") {
      out.push("=>");
      lastTokenType = "punct";
      lastTokenValue = "=";
      i += 2;
      continue;
    }

    out.push(ch);
    lastTokenType = "punct";
    lastTokenValue = ch;
    i += 1;
  }

  return { code: out.join(""), strings };
}

function isNamedClauseAllTypeOnly(clause) {
  const trimmed = clause.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return false;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return true;
  const parts = inner
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => /^type\s+/.test(p));
}

/**
 * Extract all static ESM imports, re-exports, and dynamic `import(...)` specifiers from TS/TSX source.
 * Returns `{ specifier: string, typeOnly: boolean }[]`.
 */
export function extractImports(source, { isTsx = false } = {}) {
  const { code, strings } = tokenizeForStaticScan(source, { isTsx });
  const results = [];
  const seen = new Map();

  function record(strId, typeOnly) {
    const specifier = strings[Number(strId)];
    if (typeof specifier !== "string" || specifier.length === 0) return;
    const prev = seen.get(specifier);
    if (prev === undefined) {
      seen.set(specifier, typeOnly);
    } else if (prev && !typeOnly) {
      // A runtime import upgrades a prior type-only import of the same specifier.
      seen.set(specifier, false);
    }
  }

  // 1. Side-effect static imports: `import "./foo";`
  const sideEffectRe = /(?:^|[;\n])\s*import\s+__STR_(\d+)__/g;
  let m;
  while ((m = sideEffectRe.exec(code)) !== null) {
    record(m[1], false);
  }

  // 2. Static `import ... from "..."` with strict import-clause grammar (never spans across statements)
  const importFromRe =
    /(?:^|[;\n])\s*import\s+(type\s+)?([A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s+as\s+[A-Za-z_$][\w$]*|\{[^;{}]*\}))?|\*\s+as\s+[A-Za-z_$][\w$]*|\{[^;{}]*\})\s+from\s+__STR_(\d+)__/g;
  while ((m = importFromRe.exec(code)) !== null) {
    const hasLeadingType = Boolean(m[1]);
    const clause = m[2].trim();
    const typeOnly = hasLeadingType || isNamedClauseAllTypeOnly(clause);
    record(m[3], typeOnly);
  }

  // 3. Static `export ... from "..."` re-exports
  const exportFromRe =
    /(?:^|[;\n])\s*export\s+(type\s+)?(\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^;{}]*\})\s+from\s+__STR_(\d+)__/g;
  while ((m = exportFromRe.exec(code)) !== null) {
    const hasLeadingType = Boolean(m[1]);
    const clause = m[2].trim();
    const typeOnly = hasLeadingType || isNamedClauseAllTypeOnly(clause);
    record(m[3], typeOnly);
  }

  // 4. Dynamic imports: `import("./foo")` (excluding property calls like `obj.import(...)`)
  const dynamicRe = /(?<![.\w$])import\s*\(\s*__STR_(\d+)__\s*\)/g;
  while ((m = dynamicRe.exec(code)) !== null) {
    record(m[1], false);
  }

  for (const [specifier, typeOnly] of seen.entries()) {
    results.push({ specifier, typeOnly });
  }
  results.sort((a, b) => compareLex(a.specifier, b.specifier));
  return results;
}

/**
 * Detect actual identifier references to `localStorage` outside comments, strings, and regexes.
 */
export function detectLocalStorageAccess(source, { isTsx = false } = {}) {
  const { code } = tokenizeForStaticScan(source, { isTsx });
  return /\blocalStorage\b/.test(code);
}

/**
 * Resolve a relative specifier from `fromRel` (POSIX path relative to `rootDir`) to a known
 * production source file in `knownFilesSet`, or `null` for non-TS assets (e.g. `.css`).
 */
export function resolveRelativeImport(fromRel, specifier, knownFilesSet) {
  if (!specifier.startsWith(".")) return null;

  const fromDir = path.posix.dirname(fromRel);
  const rawJoined = path.posix.normalize(path.posix.join(fromDir, specifier));

  const ext = path.posix.extname(rawJoined);
  if (ext) {
    if (knownFilesSet.has(rawJoined)) return rawJoined;
    if (ext === ".js" || ext === ".mjs") {
      const stem = rawJoined.slice(0, -ext.length);
      for (const candidateExt of [".ts", ".tsx"]) {
        const candidate = `${stem}${candidateExt}`;
        if (knownFilesSet.has(candidate)) return candidate;
      }
    }
    return null;
  }

  for (const suffix of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = `${rawJoined}${suffix}`;
    if (knownFilesSet.has(candidate)) return candidate;
  }

  return null;
}

/**
 * Find all canonical elementary directed cycles in `adjacency: Map<string, string[]>`.
 * Each cycle is normalized to start at its lexicographically smallest vertex: `a -> b -> a`.
 */
export function findCycles(adjacency) {
  const nodes = [...adjacency.keys()].sort(compareLex);
  const indexMap = new Map(nodes.map((n, idx) => [n, idx]));

  let nextIdx = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, nextIdx);
    lowlink.set(v, nextIdx);
    nextIdx += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adjacency.get(v) ?? []) {
      if (!indexMap.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  }

  for (const n of nodes) {
    if (!indices.has(n)) {
      strongConnect(n);
    }
  }

  const cycles = new Set();

  for (const comp of sccs) {
    comp.sort(compareLex);
    const compSet = new Set(comp);

    if (comp.length === 1) {
      const single = comp[0];
      if ((adjacency.get(single) ?? []).includes(single)) {
        cycles.add(`${single} -> ${single}`);
      }
      continue;
    }

    for (let si = 0; si < comp.length; si += 1) {
      const start = comp[si];
      const allowed = new Set(comp.slice(si));
      const pathStack = [start];
      const inPath = new Set([start]);

      function dfs(current) {
        for (const next of adjacency.get(current) ?? []) {
          if (!compSet.has(next) || !allowed.has(next)) continue;
          if (next === start) {
            cycles.add([...pathStack, start].join(" -> "));
          } else if (!inPath.has(next)) {
            inPath.add(next);
            pathStack.push(next);
            dfs(next);
            pathStack.pop();
            inPath.delete(next);
          }
        }
      }

      dfs(start);
    }
  }

  return [...cycles].sort(compareLex);
}

function isStoreFile(f) {
  return f.startsWith("src/store/");
}

function isAgentFile(f) {
  return f === "src/lib/agentEngine.ts" || f.startsWith("src/lib/agent/");
}

function isComponentFile(f) {
  return f.startsWith("src/components/") || f === "src/App.tsx";
}

function isCommonComponentFile(f) {
  return f.startsWith("src/components/common/");
}

function isBusinessComponentFile(f) {
  return (
    (f.startsWith("src/components/") &&
      !f.startsWith("src/components/common/")) ||
    f === "src/App.tsx"
  );
}

function isTauriBridgeFile(f) {
  return f === "src/lib/tauriBridge.ts" || f.startsWith("src/lib/tauri/");
}

function isTypesFile(f) {
  return f.startsWith("src/types/");
}

export function isPureLibFile(f) {
  if (!f.startsWith("src/lib/")) return false;
  if (NON_PURE_LIB_EXACT.has(f)) return false;
  if (f.startsWith("src/lib/agent/")) return false;
  if (f.startsWith("src/lib/tauri/")) return false;
  return true;
}

/**
 * Analyze a list of `{ rel, source }` production modules for circular dependencies and DAG violations.
 */
export function analyzeModules(
  modules,
  {
    knownCycles = KNOWN_CYCLES,
    knownDagViolations = KNOWN_DAG_VIOLATIONS,
  } = {}
) {
  const knownFilesSet = new Set(modules.map((m) => m.rel));
  const runtimeAdjacency = new Map();
  const dagViolations = new Set();

  for (const mod of modules) {
    runtimeAdjacency.set(mod.rel, []);
  }

  for (const mod of modules) {
    const isTsx = mod.rel.endsWith(".tsx");
    const imports = extractImports(mod.source, { isTsx });
    const runtimeTargets = new Set();

    for (const imp of imports) {
      const target = resolveRelativeImport(
        mod.rel,
        imp.specifier,
        knownFilesSet
      );
      if (!target) continue;

      if (!imp.typeOnly) {
        runtimeTargets.add(target);
      }

      if (isStoreFile(mod.rel) && isAgentFile(target)) {
        dagViolations.add(`store-no-agent: ${mod.rel} -> ${target}`);
      }
      if (isStoreFile(mod.rel) && isComponentFile(target)) {
        dagViolations.add(`store-no-components: ${mod.rel} -> ${target}`);
      }
      if (isPureLibFile(mod.rel) && isStoreFile(target)) {
        dagViolations.add(`pure-lib-no-store: ${mod.rel} -> ${target}`);
      }
      if (isPureLibFile(mod.rel) && isTauriBridgeFile(target)) {
        dagViolations.add(`pure-lib-no-tauri: ${mod.rel} -> ${target}`);
      }
      if (isCommonComponentFile(mod.rel) && isStoreFile(target)) {
        dagViolations.add(`common-no-store: ${mod.rel} -> ${target}`);
      }
      if (isCommonComponentFile(mod.rel) && isBusinessComponentFile(target)) {
        dagViolations.add(
          `common-no-feature-components: ${mod.rel} -> ${target}`
        );
      }
      if (isTypesFile(mod.rel) && !isTypesFile(target)) {
        dagViolations.add(`types-no-upward: ${mod.rel} -> ${target}`);
      }
    }

    if (isPureLibFile(mod.rel) && detectLocalStorageAccess(mod.source, { isTsx })) {
      dagViolations.add(`pure-lib-no-localstorage: ${mod.rel}`);
    }

    runtimeAdjacency.set(mod.rel, [...runtimeTargets].sort(compareLex));
  }

  const cycles = findCycles(runtimeAdjacency);
  const sortedDagViolations = [...dagViolations].sort(compareLex);

  const knownCycleSet = new Set(knownCycles);
  const knownDagSet = new Set(knownDagViolations);

  const unexpectedCycles = cycles.filter((c) => !knownCycleSet.has(c));
  const resolvedCycles = knownCycles.filter((c) => !cycles.includes(c));

  const unexpectedDagViolations = sortedDagViolations.filter(
    (v) => !knownDagSet.has(v)
  );
  const resolvedDagViolations = knownDagViolations.filter(
    (v) => !sortedDagViolations.includes(v)
  );

  return {
    fileCount: modules.length,
    cycles,
    dagViolations: sortedDagViolations,
    unexpectedCycles,
    resolvedCycles,
    unexpectedDagViolations,
    resolvedDagViolations,
    ok: unexpectedCycles.length === 0 && unexpectedDagViolations.length === 0,
  };
}

export function checkWorkspaceCycles(rootDir = REPO_ROOT) {
  const srcDir = path.join(rootDir, "src");
  const files = collectSourceFiles(srcDir, rootDir);
  const modules = files.map((f) => ({
    rel: f.rel,
    source: fs.readFileSync(f.abs, "utf8"),
  }));
  return analyzeModules(modules);
}

function main() {
  const result = checkWorkspaceCycles(REPO_ROOT);

  if (!result.ok) {
    console.error(
      "[check-cycles] FAILED: architectural cycle or DAG violation detected:"
    );
    for (const cycle of result.unexpectedCycles) {
      console.error(`  - [NEW CYCLE] ${cycle}`);
    }
    for (const violation of result.unexpectedDagViolations) {
      console.error(`  - [DAG VIOLATION] ${violation}`);
    }
    process.exit(1);
  }

  const resolvedCount =
    result.resolvedCycles.length + result.resolvedDagViolations.length;
  console.log(
    `[check-cycles] PASS: scanned ${result.fileCount} src/ modules | ` +
      `cycles ${result.cycles.length}/${KNOWN_CYCLES.length} | ` +
      `dag-ratchet ${result.dagViolations.length}/${KNOWN_DAG_VIOLATIONS.length}`
  );
  if (resolvedCount > 0) {
    console.log(
      `[check-cycles] Ratchet notice: ${resolvedCount} historical item(s) resolved — remove from whitelist in scripts/check-cycles.mjs:`
    );
    for (const c of result.resolvedCycles) {
      console.log(`  - resolved cycle: ${c}`);
    }
    for (const v of result.resolvedDagViolations) {
      console.log(`  - resolved dag violation: ${v}`);
    }
  }
}

const isEntrypoint =
  process.argv[1] &&
  normalizeComparePath(process.argv[1]) === normalizeComparePath(SCRIPT_PATH);

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`[check-cycles] ERROR: ${err.message}`);
    process.exit(1);
  }
}

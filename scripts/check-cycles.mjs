#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { importViolation, isPureLibFile } from "./check-cycles/boundaries.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

/**
 * Explicit ratchet whitelist of historical circular dependencies in `src/`.
 * Only allowed to shrink as refactoring progresses — any new cycle fails the gate.
 */
export const KNOWN_CYCLES = Object.freeze([]);

/**
 * Explicit ratchet whitelist of historical DAG boundary violations in `src/`.
 * Only allowed to shrink as refactoring progresses — any new violation fails the gate.
 */
export const KNOWN_DAG_VIOLATIONS = Object.freeze([]);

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

function allTypeOnly(bindings) {
  const items = bindings?.elements;
  return Boolean(items?.length) && items.every((item) => item.isTypeOnly);
}

function literalArgument(expr) {
  while (expr && (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isNonNullExpression(expr)
  )) {
    expr = expr.expression;
  }
  return expr;
}

/** Parse each module once for both dependency edges and storage access. */
function scanModule(source, { isTsx = false } = {}) {
  const file = ts.createSourceFile(
    isTsx ? "module.tsx" : "module.ts",
    source,
    ts.ScriptTarget.Latest
  );
  const seen = new Map();
  let usesLocalStorage = false;

  function record(literal, typeOnly) {
    if (!literal || !ts.isStringLiteralLike(literal) || !literal.text) return;
    // A single runtime use takes precedence over any type-only references.
    if (!seen.has(literal.text) || !typeOnly) seen.set(literal.text, typeOnly);
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly = clause?.isTypeOnly || (!clause?.name && allTypeOnly(clause?.namedBindings));
      record(node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier, node.isTypeOnly || allTypeOnly(node.exportClause));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      record(node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node.argument.literal, true);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      record(literalArgument(node.arguments[0]), false);
    } else if (ts.isIdentifier(node) && node.text === "localStorage") {
      usesLocalStorage = true;
    }
    ts.forEachChild(node, visit);
  }

  visit(file);
  const imports = Array.from(seen, ([specifier, typeOnly]) => ({ specifier, typeOnly }));
  imports.sort((a, b) => compareLex(a.specifier, b.specifier));
  return { imports, usesLocalStorage };
}

export function extractImports(source, options) {
  return scanModule(source, options).imports;
}

export function detectLocalStorageAccess(source, options) {
  return scanModule(source, options).usesLocalStorage;
}

/**
 * Resolve imports relative to the module, TypeScript baseUrl or Vite root.
 * Only production files present in the graph can contribute edges.
 */
export function resolveRelativeImport(fromRel, specifier, knownFilesSet) {
  let rawJoined;
  if (specifier.startsWith(".")) {
    rawJoined = path.posix.join(path.posix.dirname(fromRel), specifier);
  } else if (/^\/?src\//.test(specifier)) {
    rawJoined = path.posix.normalize(specifier.replace(/^\//, ""));
  } else {
    return null;
  }

  if (knownFilesSet.has(rawJoined)) return rawJoined;
  const ext = path.posix.extname(rawJoined);
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs") {
    const stem = rawJoined.slice(0, -ext.length);
    for (const suffix of [".ts", ".tsx"]) {
      const candidate = `${stem}${suffix}`;
      if (knownFilesSet.has(candidate)) return candidate;
    }
  }

  // The last dot may belong to a basename such as "Internal.view.tsx".
  const suffixes = rawJoined.endsWith("/")
    ? ["index.ts", "index.tsx"]
    : [".ts", ".tsx", "/index.ts", "/index.tsx"];
  for (const suffix of suffixes) {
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
    const { imports, usesLocalStorage } = scanModule(mod.source, { isTsx });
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

      const violation = importViolation(mod.rel, target);
      if (violation) dagViolations.add(`${violation}: ${mod.rel} -> ${target}`);
    }

    if (isPureLibFile(mod.rel) && usesLocalStorage) {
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

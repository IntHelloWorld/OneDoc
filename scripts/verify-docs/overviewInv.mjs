import fs from "node:fs";
import path from "node:path";
import {
  SKIP_WALK_DIRS,
  compareLex,
  readUtf8Lf,
  resolveFirstExisting,
  stripCStyleComments,
} from "./fsAndMarkdown.mjs";

/**
 * Architecture overview inventory invariant (INV-6):
 * Verifies Rust top-level `pub mod` declarations in `src-tauri/src/lib.rs`
 * and `onedoc.<key>.v1` localStorage keys in `src/` against
 * `docs/architecture/OVERVIEW.md`.
 */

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

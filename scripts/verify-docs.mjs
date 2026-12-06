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

import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeComparePath } from "./verify-docs/fsAndMarkdown.mjs";
import {
  checkInv1IpcCommands,
  checkInv2AgentTools,
  checkInv3DocBlock,
} from "./verify-docs/contractsInv.mjs";
import {
  checkInv4MarkdownLinks,
  checkInv5StaleFacts,
  checkInv7EnglishDocsPolicy,
} from "./verify-docs/markdownInv.mjs";
import { checkInv6OverviewInventory } from "./verify-docs/overviewInv.mjs";
import { checkInv8TaskWorkspace } from "./verify-docs/taskWorkspaceInv.mjs";

export {
  extractMarkdownLinks,
  normalizeComparePath,
  pascalToSnake,
  stripCStyleComments,
  syncAutoGenBlock,
} from "./verify-docs/fsAndMarkdown.mjs";

export {
  checkInv1IpcCommands,
  checkInv2AgentTools,
  checkInv3DocBlock,
  extractRustDocBlockVariants,
  extractRustTauriCommands,
  extractSidecarAgentTools,
  extractSpecDocBlockVariants,
  extractTsDocBlockVariants,
} from "./verify-docs/contractsInv.mjs";

export {
  STALE_FACT_RULES,
  checkInv4MarkdownLinks,
  checkInv5StaleFacts,
  checkInv7EnglishDocsPolicy,
} from "./verify-docs/markdownInv.mjs";

export {
  checkInv6OverviewInventory,
  extractLocalStorageKeys,
  extractRustTopLevelModules,
} from "./verify-docs/overviewInv.mjs";

export { checkInv8TaskWorkspace } from "./verify-docs/taskWorkspaceInv.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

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

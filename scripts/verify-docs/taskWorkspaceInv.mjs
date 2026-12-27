import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  createExactCaseChecker,
  extractMarkdownLinks,
  readUtf8Lf,
  toPosixRel,
} from "./fsAndMarkdown.mjs";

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
      if (inTable && trimmed.includes("|")) {
        errors.push(`INV-8: .agent-tasks/BOARD.md:${lineNum} table row missing leading pipe`);
      }
      inTable = false;
      continue;
    }

    if (!inTable) {
      inTable = true;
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
      const separator = lines[i + 1]?.trim();
      if (!separator || !/^\|(?:\s*:?-+:?\s*\|){7}$/.test(separator)) {
        errors.push(
          `INV-8: .agent-tasks/BOARD.md:${lineNum + 1} invalid markdown table separator (expected 7 columns)`
        );
      } else {
        i += 1;
      }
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
  const activeEntry = rootEntries.find((entry) => entry.name === "active");
  if (activeEntry && !activeEntry.isDirectory()) {
    errors.push("INV-8: .agent-tasks/active must be a directory");
  }

  // 2. Scan active/ and archive/ directories
  const activeEpics = new Map();
  if (activeEntry?.isDirectory()) {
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
  // Git omits the empty active/ directory after the last Epic is archived.
  if (rows.length > 0 && !activeEntry) {
    errors.push("INV-8: .agent-tasks/active/ directory is missing");
  }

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

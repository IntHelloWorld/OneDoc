import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkInv1IpcCommands,
  checkInv2AgentTools,
  checkInv3DocBlock,
  checkInv4MarkdownLinks,
  checkInv5StaleFacts,
  checkInv7EnglishDocsPolicy,
  checkInv8TaskWorkspace,
  syncAutoGenBlock,
} from "../../scripts/verify-docs.mjs";

function withTempRepo(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-verify-docs-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(root, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("scripts/verify-docs.mjs", () => {
  it("INV-5 catches stale facts in both English and Chinese live docs", () => {
    withTempRepo(
      {
        "src-tauri/src/lib.rs": "tauri::generate_handler![open, save]",
        "docs/architecture/OVERVIEW.md": [
          "Tauri backend exposes 21 Tauri commands.",
          "Sidecar exposes 9 agent tools and 10 DocBlock variants.",
          "History keeps 20 steps of `undoStack` (MAX_UNDO_STEPS is 20).",
          "Custom styles primary storage is .onedoc/styles/.",
          "docx_patcher is planned for Phase 2.",
          "modern-report defaults to 1.1.1.",
          'ProviderMode = "builtin" | "custom".',
        ].join("\n"),
      },
      (root) => {
        const res = checkInv5StaleFacts(root);
        expect(res.status).toBe("fail");
        expect(res.errors.length).toBeGreaterThanOrEqual(8);
        expect(res.errors.some((e) => e.includes("[stale-command-count]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-tool-count-9]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-docblock-count-10]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-undo-steps-20]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-styles-primary-storage]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-phase2-planned-shipped]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-modern-report-numbering]"))).toBe(true);
        expect(res.errors.some((e) => e.includes("[stale-provider-mode-two-way]"))).toBe(true);
      }
    );
  });

  it("INV-5 allows accurate live English descriptions without false positives", () => {
    withTempRepo(
      {
        "src-tauri/src/lib.rs": "tauri::generate_handler![open, save]",
        "AGENTS.md": "# Charter\n2 Tauri commands and 13 Agent tools.\n",
        "docs/specs/STYLE_AND_OOXML.md": [
          "Primary template storage lives in `<app_data_dir>/templates/*.dotx` (`.odtpl` exchange).",
          "Legacy workspace style folders are read once during migration.",
          "`modern-report` defaults to `numbering.enabled = false` (`schemeId: \"none\"`).",
          "`ProviderMode` supports `oauth`, `apikey`, and `custom`.",
        ].join("\n"),
      },
      (root) => {
        const res = checkInv5StaleFacts(root);
        expect(res.status).toBe("pass");
        expect(res.errors).toEqual([]);
      }
    );
  });

  it("INV-5 compares every stated total to the current handler registry", () => {
    withTempRepo(
      {
        "src-tauri/src/commands/mod.rs": "pub mod workspace;",
        "src-tauri/src/lib.rs": "tauri::generate_handler![open, save]",
        "docs/INDEX.md": [
          "53 Tauri commands and 53 Rust commands",
          "2 IPC commands",
          "64 个 Tauri 命令",
          "20 RPC commands",
          "21 commands",
          "64 Active Commands",
          "Inbound RPC (20 Commands · `KNOWN_RPC_COMMAND_TYPES`)",
          "### 1.2 Commands by Domain",
        ].join("\n"),
        "docs/adr/history.md": "21 Tauri commands",
      },
      (root) => {
        const { errors } = checkInv5StaleFacts(root);
        expect(errors).toHaveLength(5);
        expect(errors.every((line) => line.includes("2 registered commands"))).toBe(true);
        fs.writeFileSync(path.join(root, "src-tauri/src/lib.rs"), "tauri::generate_handler![open]");
        expect(checkInv5StaleFacts(root).errors).toHaveLength(6);
      }
    );
  });

  it("INV-7 allows Chinese in README.zh-CN.md and CJK literals in code/comments/links", () => {
    withTempRepo(
      {
        "README.zh-CN.md": "# OneDoc\n\n面向文档工程的桌面端工作台。\n",
        "README.md": [
          "# OneDoc",
          "",
          "**English** | [简体中文](./README.zh-CN.md)",
          "",
          "See [README (简体中文)](./README.zh-CN.md#文档导航).",
        ].join("\n"),
        "docs/specs/STYLE_AND_OOXML.md": [
          "# Style Spec",
          "",
          "<!-- 内部注释：允许在 HTML 注释中忽略 -->",
          "<!--",
          "多行注释同样忽略",
          "-->",
          "",
          "Default Chinese font literal: `仿宋_GB2312` and pattern `{zh1}、`.",
          "Reference prefix guard protects `2024年工作总结` and `《民法典》`.",
          "",
          "```xml",
          "<!-- 示例代码块 -->",
          "<od-toc title=\"目 录\" />",
          "```",
        ].join("\n"),
      },
      (root) => {
        const res = checkInv7EnglishDocsPolicy(root);
        expect(res.status).toBe("pass");
        expect(res.errors).toEqual([]);
      }
    );
  });

  it("INV-7 flags CJK prose and fullwidth CJK punctuation outside exempt contexts", () => {
    withTempRepo(
      {
        "README.zh-CN.md": "# 中文说明\n",
        "docs/guide.md": [
          "# Guide",
          "",
          "This line has 中文 prose.",
          "This line uses fullwidth comma，here.",
          "Link to non-exempt file [中文](./other.md) fails.",
        ].join("\n"),
      },
      (root) => {
        const res = checkInv7EnglishDocsPolicy(root);
        expect(res.status).toBe("fail");
        expect(res.errors).toHaveLength(3);
        expect(res.errors[0]).toContain("docs/guide.md:3");
        expect(res.errors[1]).toContain("docs/guide.md:4");
        expect(res.errors[2]).toContain("docs/guide.md:5");
      }
    );
  });

  it("writes English AUTO-GEN headers for INV-1, INV-2, and INV-3", () => {
    withTempRepo(
      {
        "src-tauri/src/lib.rs":
          "pub fn run() { let _ = tauri::generate_handler![commands::doc::alpha_cmd]; }\n",
        "docs/specs/IPC_AND_SIDECAR_RPC.md":
          "<!-- AUTO-GEN:IPC-COMMANDS -->\nstale\n<!-- /AUTO-GEN:IPC-COMMANDS -->\n",
        "agent-sidecar/src/protocol/toolSchemas.ts":
          'export const ONEDOC_TOOL_DEFINITIONS = [{ name: "od_read", label: "Read" }] as const;\n',
        "docs/specs/AGENT_TOOLS_AND_LINTER.md":
          "<!-- AUTO-GEN:AGENT-TOOLS -->\nstale\n<!-- /AUTO-GEN:AGENT-TOOLS -->\n",
        "src/types/document.ts":
          'export type DocBlock = { type: "paragraph"; id: string };\n',
        "src-tauri/src/models/document.rs":
          '#[derive(Serialize)]\n#[serde(tag = "type", rename_all = "snake_case")]\npub enum DocBlock { Paragraph { id: String } }\n',
        "docs/specs/OD_FORMAT_AND_ODXML.md": [
          "<!-- AUTO-GEN:DOCBLOCK-INDEX:START -->",
          "stale",
          "<!-- AUTO-GEN:DOCBLOCK-INDEX:END -->",
          "<!-- VERIFY:DOCBLOCK-VARIANTS:START -->",
          "| `type` | Variant |",
          "| :--- | :--- |",
          "| `paragraph` | `Paragraph` |",
          "<!-- VERIFY:DOCBLOCK-VARIANTS:END -->",
        ].join("\n"),
      },
      (root) => {
        const r1 = checkInv1IpcCommands(root, { write: true });
        const r2 = checkInv2AgentTools(root, { write: true });
        const r3 = checkInv3DocBlock(root, { write: true });
        expect(r1.status).toBe("pass");
        expect(r2.status).toBe("pass");
        expect(r3.status).toBe("pass");

        const ipcDoc = fs.readFileSync(
          path.join(root, "docs/specs/IPC_AND_SIDECAR_RPC.md"),
          "utf8"
        );
        const toolsDoc = fs.readFileSync(
          path.join(root, "docs/specs/AGENT_TOOLS_AND_LINTER.md"),
          "utf8"
        );
        const odDoc = fs.readFileSync(
          path.join(root, "docs/specs/OD_FORMAT_AND_ODXML.md"),
          "utf8"
        );

        expect(ipcDoc).toContain(
          "> **Auto-verified Tauri Commands Index (1 total, alphabetical):** `alpha_cmd`"
        );
        expect(toolsDoc).toContain(
          "> **Auto-verified Agent Tools Index (1 total, alphabetical):** `od_read`"
        );
        expect(odDoc).toContain(
          "> **Auto-verified index (1 variants, alphabetical):** `paragraph`"
        );

        const noop = syncAutoGenBlock(
          "<!-- AUTO-GEN:X -->\n> **Test**\n<!-- /AUTO-GEN:X -->\n",
          "X",
          "> **Test**",
          { write: false }
        );
        expect(noop.error).toBeNull();
      }
    );
  });

  it("INV-4 and INV-7 ignore internal .agent-tasks/ markdown files", () => {
    withTempRepo(
      {
        "README.md": "# OneDoc\n",
        ".agent-tasks/BOARD.md": "# 任务看板\n\n见 [不存在的草稿](./draft.md)。\n",
      },
      (root) => {
        const r4 = checkInv4MarkdownLinks(root);
        const r7 = checkInv7EnglishDocsPolicy(root);
        expect(r4.status).toBe("pass");
        expect(r4.errors).toEqual([]);
        expect(r7.status).toBe("pass");
        expect(r7.errors).toEqual([]);
      }
    );
  });

  it("INV-4 rejects links from public docs into internal .agent-tasks/", () => {
    withTempRepo(
      {
        "README.md":
          "# OneDoc\n\nSee [board](./.agent-tasks/BOARD.md) and [dir](./.agent-tasks).\n",
        ".agent-tasks/BOARD.md": "# Board\n",
      },
      (root) => {
        const r4 = checkInv4MarkdownLinks(root);
        expect(r4.status).toBe("fail");
        expect(r4.errors.length).toBe(2);
        expect(r4.errors.some((e) => e.includes(".agent-tasks/"))).toBe(true);
      }
    );
  });

  it("INV-8 skips cleanly when .agent-tasks/ is absent", () => {
    withTempRepo({ "README.md": "# OneDoc\n" }, (root) => {
      const r8 = checkInv8TaskWorkspace(root);
      expect(r8.status).toBe("pass");
      expect(r8.errors).toEqual([]);
    });
  });

  describe("INV-8 after archiving the last Epic", () => {
    const header = "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |";
    const separator = "| :--- | :--- | :---: | :---: | :--- | :--- | :--- |";
    const board = [header, separator, ""].join("\n");
    const archive = ".agent-tasks/archive/2026-12-E01-demo/EPIC.md";
    const files = {
      ".agent-tasks/README.md": "# Protocol\n",
      ".agent-tasks/BOARD.md": board,
      [archive]: "# E01 archived\n",
    };

    it("accepts a zero-row table with or without the empty active directory", () => {
      withTempRepo(files, (root) => {
        expect(checkInv8TaskWorkspace(root).errors).toEqual([]);
        fs.mkdirSync(path.join(root, ".agent-tasks/active"));
        expect(checkInv8TaskWorkspace(root).errors).toEqual([]);
      });
    });

    it.each([
      ["# Board\n", "missing master markdown table"],
      ["| ID |\n" + separator, "header mismatch"],
      [header, "invalid markdown table separator"],
      [header + "\n\n", "invalid markdown table separator"],
      [header + "\n| --- |", "invalid markdown table separator"],
      [header + "\n" + separator + " --- |", "invalid markdown table separator"],
      [board + "E02 | Next | Epic | PLANNING | - | - | -", "missing leading pipe"],
      [
        board + "| E02 | Next | Epic | PLANNING | - | - | [Next](./active/E02-next/EPIC.md) |",
        "active/ directory is missing",
      ],
    ])("rejects an invalid or nonempty board without active/ (case %#)", (text, reason) => {
      withTempRepo({ ...files, ".agent-tasks/BOARD.md": text }, (root) => {
        expect(checkInv8TaskWorkspace(root).errors).toContainEqual(expect.stringContaining(reason));
      });
    });

    it.each([
      [".agent-tasks/active", "file", "active must be a directory"],
      [".agent-tasks/active/.gitkeep", "", "loose file forbidden"],
      [".agent-tasks/active/E02-next/EPIC.md", "# E02", "has no Epic row"],
      [archive, "[Missing](./missing.md)", "broken link"],
    ])("still checks %s on an empty board", (file, text, reason) => {
      withTempRepo({ ...files, [file]: text }, (root) => {
        expect(checkInv8TaskWorkspace(root).errors).toContainEqual(expect.stringContaining(reason));
      });
    });
  });

  it("INV-8 validates board bijection, PLANNING stubs, archive deps, and [spike] DONE", () => {
    withTempRepo(
      {
        ".agent-tasks/README.md": "# Protocol\n",
        ".agent-tasks/BOARD.md": [
          "# Board",
          "",
          "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |",
          "| :--- | :--- | :---: | :---: | :--- | :--- | :--- |",
          "| `E02` | E02 summary | Epic | `TODO` | `E01-T01` | - | [EPIC.md](./active/E02-demo/EPIC.md) |",
          "| `E02-T01` | Spike summary | `[spike]` | `DONE` | - | spike concluded | [T01-spike-gate.md](./active/E02-demo/T01-spike-gate.md) |",
          "| `E02-T02` | Feat summary | `[feat]` | `TODO` | `E02-T01` | - | [T02-feat-impl.md](./active/E02-demo/T02-feat-impl.md) |",
          "| `E03` | E03 planning | Epic | `PLANNING` | `E02` | - | [EPIC.md](./active/E03-next/EPIC.md) |",
          "",
        ].join("\n"),
        ".agent-tasks/active/E02-demo/EPIC.md": "# E02\n",
        ".agent-tasks/active/E02-demo/T01-spike-gate.md":
          "# T01\n\n## 接力现场（Handoff，暂停时覆盖写）\n- ok\n",
        ".agent-tasks/active/E02-demo/T02-feat-impl.md":
          "# T02\n\n## 接力现场（Handoff，暂停时覆盖写）\n- ok\n",
        ".agent-tasks/active/E03-next/EPIC.md": "# E03\n",
        ".agent-tasks/archive/2026-12-E01-done/EPIC.md": "# E01 archived\n",
      },
      (root) => {
        const r8 = checkInv8TaskWorkspace(root);
        expect(r8.errors).toEqual([]);
        expect(r8.status).toBe("pass");
      }
    );
  });

  it("INV-8 catches invalid Epic state, expanded PLANNING files, orphans, missing dep & missing SHA", () => {
    withTempRepo(
      {
        ".agent-tasks/README.md": "# Protocol\n",
        ".agent-tasks/BOARD.md": [
          "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |",
          "| :--- | :--- | :---: | :---: | :--- | :--- | :--- |",
          "| `E01` | Bad epic state | Epic | `IN_PROGRESS` | `E99` | - | [EPIC.md](./active/E01-bad/EPIC.md) |",
          "| `E01-T01` | Missing SHA | `[feat]` | `DONE` | - | merged | [T01-feat-a.md](./active/E01-bad/T01-feat-a.md) |",
          "| `E02` | Expanded planning | Epic | `PLANNING` | - | - | [EPIC.md](./active/E02-plan/EPIC.md) |",
          "",
        ].join("\n"),
        ".agent-tasks/active/E01-bad/EPIC.md": "# E01\n- **状态**：`TODO`\n",
        ".agent-tasks/active/E01-bad/T01-feat-a.md": "# T01\n- **状态**：`DONE`\n",
        ".agent-tasks/active/E01-bad/T02-orphan.md":
          "# T02\n## 接力现场（Handoff）\n",
        ".agent-tasks/active/E02-plan/EPIC.md": "# E02\n",
        ".agent-tasks/active/E02-plan/T01-premature.md":
          "# T01\n## 接力现场（Handoff）\n",
      },
      (root) => {
        const r8 = checkInv8TaskWorkspace(root);
        expect(r8.status).toBe("fail");
        expect(r8.errors.some((e) => e.includes('must be PLANNING or TODO'))).toBe(true);
        expect(r8.errors.some((e) => e.includes('unresolved dependency "E99"'))).toBe(true);
        expect(r8.errors.some((e) => e.includes("must record a landed commit SHA"))).toBe(true);
        expect(r8.errors.some((e) => e.includes("must not contain expanded T0Y files"))).toBe(true);
        expect(r8.errors.some((e) => e.includes("orphan file"))).toBe(true);
        expect(r8.errors.some((e) => e.includes("must remain static"))).toBe(true);
        expect(r8.errors.some((e) => e.includes("must not duplicate status header"))).toBe(true);
        expect(r8.errors.some((e) => e.includes("missing Handoff section"))).toBe(true);
      }
    );
  });

  it("INV-8 verifies DONE commit SHA ancestry against git HEAD", () => {
    withTempRepo({ "README.md": "# OneDoc\n" }, (root) => {
      const git = (args) =>
        spawnSync("git", args, { cwd: root, encoding: "utf8" });
      if (git(["init"]).status !== 0) return;
      git(["config", "user.email", "test@onedoc.local"]);
      git(["config", "user.name", "OneDoc Test"]);
      git(["add", "README.md"]);
      git(["commit", "-m", "feat: baseline"]);
      const headSha = git(["rev-parse", "--short=7", "HEAD"]).stdout.trim();

      const writeTaskFiles = (ownerCell) => {
        fs.mkdirSync(path.join(root, ".agent-tasks/active/E01-git"), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(root, ".agent-tasks/README.md"),
          "# Protocol\n",
          "utf8"
        );
        fs.writeFileSync(
          path.join(root, ".agent-tasks/active/E01-git/EPIC.md"),
          "# E01\n",
          "utf8"
        );
        fs.writeFileSync(
          path.join(root, ".agent-tasks/active/E01-git/T01-feat-git.md"),
          "# T01\n\n## 接力现场（Handoff，暂停时覆盖写）\n- ok\n",
          "utf8"
        );
        fs.writeFileSync(
          path.join(root, ".agent-tasks/BOARD.md"),
          [
            "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |",
            "| :--- | :--- | :---: | :---: | :--- | :--- | :--- |",
            "| `E01` | E01 | Epic | `TODO` | - | - | [EPIC.md](./active/E01-git/EPIC.md) |",
            `| \`E01-T01\` | Feat | \`[feat]\` | \`DONE\` | - | ${ownerCell} | [T01-feat-git.md](./active/E01-git/T01-feat-git.md) |`,
            "",
          ].join("\n"),
          "utf8"
        );
      };

      writeTaskFiles(`\`${headSha}\` feat: baseline`);
      const okRes = checkInv8TaskWorkspace(root);
      expect(okRes.errors).toEqual([]);
      expect(okRes.status).toBe("pass");

      writeTaskFiles("`deadbee` feat: rebased-away");
      const badRes = checkInv8TaskWorkspace(root);
      expect(badRes.status).toBe("fail");
      expect(badRes.errors.some((e) => e.includes("not an ancestor of HEAD"))).toBe(true);
    });
  });

  it("INV-8 rejects .agent-tasks/ commits on non-main branches while allowing code-only task branches", () => {
    withTempRepo(
      {
        "README.md": "# OneDoc\n",
        ".agent-tasks/README.md": "# Protocol\n",
        ".agent-tasks/BOARD.md": [
          "| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |",
          "| :--- | :--- | :---: | :---: | :--- | :--- | :--- |",
          "| `E01` | E01 | Epic | `TODO` | - | - | [EPIC.md](./active/E01-git/EPIC.md) |",
          "| `E01-T01` | Feat | `[feat]` | `TODO` | - | - | [T01-feat-git.md](./active/E01-git/T01-feat-git.md) |",
          "",
        ].join("\n"),
        ".agent-tasks/active/E01-git/EPIC.md": "# E01\n",
        ".agent-tasks/active/E01-git/T01-feat-git.md":
          "# T01\n\n## 接力现场（Handoff，暂停时覆盖写）\n- ok\n",
      },
      (root) => {
        const git = (args) =>
          spawnSync("git", args, { cwd: root, encoding: "utf8" });
        if (git(["init"]).status !== 0) return;
        git(["config", "user.email", "test@onedoc.local"]);
        git(["config", "user.name", "OneDoc Test"]);
        git(["add", "."]);
        git(["commit", "-m", "chore: baseline"]);
        git(["branch", "-M", "main"]);

        expect(git(["checkout", "-b", "task/e01-t01-demo"]).status).toBe(0);
        fs.writeFileSync(path.join(root, "README.md"), "# OneDoc v2\n", "utf8");
        git(["add", "README.md"]);
        git(["commit", "-m", "feat: code only"]);

        const codeOnlyRes = checkInv8TaskWorkspace(root);
        expect(codeOnlyRes.errors).toEqual([]);
        expect(codeOnlyRes.status).toBe("pass");

        fs.appendFileSync(
          path.join(root, ".agent-tasks/BOARD.md"),
          "",
          "utf8"
        );
        const origBoard = fs.readFileSync(
          path.join(root, ".agent-tasks/BOARD.md"),
          "utf8"
        );
        fs.writeFileSync(
          path.join(root, ".agent-tasks/BOARD.md"),
          origBoard.replace("| E01 |", "| E01-edited |").replace("| `E01` | E01 |", "| `E01` | E01 edited |"),
          "utf8"
        );
        git(["add", ".agent-tasks/BOARD.md"]);
        git(["commit", "-m", "chore: bad board edit on branch"]);

        const badBranchRes = checkInv8TaskWorkspace(root);
        expect(badBranchRes.status).toBe("fail");
        expect(
          badBranchRes.errors.some((e) =>
            e.includes(
              'non-main branch "task/e01-t01-demo" must not commit changes under .agent-tasks/'
            )
          )
        ).toBe(true);
      }
    );
  });

  it("INV-4 and INV-7 skip .agent-acceptance/ while rejecting public links into .agent-acceptance/", () => {
    withTempRepo(
      {
        "README.md":
          "# OneDoc\n\nSee [bad link](./.agent-acceptance/2026-12-05-E01/report.md).\n",
        ".agent-acceptance/2026-12-05-E01/report.md":
          "# 本地桌面端功能验收报告\n\n验收通过。\n",
      },
      (root) => {
        const inv7 = checkInv7EnglishDocsPolicy(root);
        expect(inv7.status).toBe("pass");
        expect(inv7.errors).toEqual([]);

        const inv4 = checkInv4MarkdownLinks(root);
        expect(inv4.status).toBe("fail");
        expect(
          inv4.errors.some((e) =>
            e.includes("targets local acceptance directory .agent-acceptance/")
          )
        ).toBe(true);
      }
    );
  });
});

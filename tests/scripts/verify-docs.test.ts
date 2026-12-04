import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkInv1IpcCommands,
  checkInv2AgentTools,
  checkInv3DocBlock,
  checkInv5StaleFacts,
  checkInv7EnglishDocsPolicy,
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
        expect(res.errors.some((e) => e.includes("[stale-command-count-21]"))).toBe(true);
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
        "AGENTS.md": "# Charter\n43 Tauri commands and 15 Agent tools.\n",
        "docs/specs/STYLE_AND_OOXML.md": [
          "Primary style storage lives in `<app_data_dir>/styles/*.ods`.",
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
});

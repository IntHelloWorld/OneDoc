import { useAppStore } from "../store/useAppStore";
import { cloneStyleProfile } from "../presets/stylePresets";
import { autoFixLintIssues, lintDocument } from "./docLinter";
import {
  findReferencesToChangedNumbers,
  renumberDocumentHeadings,
} from "./headingNumbering";
import { parseInlineRuns } from "./markdownCodec";
import {
  applyOdXmlEdit,
  blocksToOdXml,
  buildVirtualOutline,
  computeOdXmlRevision,
  odXmlToBlocks,
  readOdXmlSlice,
} from "./odXmlCodec";
import {
  checkInstalledFonts,
  extractDocxText,
  extractOdText,
  extractPdfText,
  inspectDocxParagraphs,
  isTauriRuntime,
  llmCancelStream,
  llmChatStream,
  openExternalUrl,
  patchDocx,
  piSendCommand,
  piStartSidecar,
  readTextFile,
  searchWorkspace,
  subscribeLlmStream,
  subscribePiAgentEvent,
  subscribePiToolRequest,
} from "./tauriBridge";
import type {
  AgentMessage,
  AuthPromptUi,
  LlmApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  RestoredUiMessage,
  SessionSummary,
  ToolExecutionLog,
} from "../types/agent";
import type {
  DocBlock,
  DocxPatchOperation,
  FontCheckResult,
  TextRun,
} from "../types/document";
import type { FileTreeNode } from "../types/workspace";

interface ChatApiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[];
}

const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "od_tree",
      description:
        "【首选】获取当前 .od/语义文档的虚拟章节大纲（含每节 sectionId、标题、起止行号、块数、字数）、总行数、文档版本号 docRevision、内嵌图片资产文件名清单，以及绑定模板名称、类别与多级标题编号规范。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "od_read",
      description:
        "【首选】按虚拟章节 ID（sectionId）或 1-based 行号区间（startLine/endLine）读取当前文档的受限 XHTML 语义源码切片，返回带行号的内容、节级 revision 与整篇 docRevision。",
      parameters: {
        type: "object",
        properties: {
          sectionId: {
            type: "string",
            description:
              "章节或区块 ID（来自 od_tree，如 h1 / __preamble__；省略则按行号或全文读取）",
          },
          startLine: {
            type: "number",
            description: "起始行号（1-based，含，可选）",
          },
          endLine: {
            type: "number",
            description: "结束行号（1-based，含，可选）",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "od_edit",
      description:
        "【首选】对当前文档的受限 XHTML 语义源码执行精确文本替换（支持节级乐观锁 expectedRevision 与 sectionId 限定范围）。oldText 必须为不含行号前缀的原始 XML 片段且唯一匹配；newText 严禁包含 style/font/size/class 等细节样式属性。修改后会自动校验规范化、在启用编号规范时确定性重排标题并检查过期交叉引用，提交至画布可视 Diff 审阅。禁止用于外部只读 .docx/.pdf。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次修改的简短中文摘要" },
          oldText: {
            type: "string",
            description:
              "待替换的原始 XML 片段（不含行号前缀，必须在目标节或全文中唯一匹配）",
          },
          newText: {
            type: "string",
            description:
              "替换后的新受限 XHTML 语义片段（严禁写 style/font/size/class 等细节样式属性；删除内容可传空字符串）",
          },
          sectionId: {
            type: "string",
            description:
              "可选，限定在指定章节 ID 内替换（配合节级 revision 避免跨节冲突）",
          },
          expectedRevision: {
            type: "string",
            description:
              "可选，od_read 返回的乐观锁 revision（传 sectionId 时传节级 revision，否则传 docRevision）",
          },
        },
        required: ["summary", "oldText", "newText"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "od_write",
      description:
        "【首选】用于整篇起草文档（省略 sectionId，写入完整 <od-doc version=\"1\">...</od-doc>）或整章重写指定章节（传入 sectionId；须包含该节标题行含原 id，否则自动保留原标题行）。自动经过 XML 规范化、剥离禁用样式属性、确定性重排标题编号并检查过期交叉引用，提交至画布可视 Diff 审阅。禁止用于外部只读 .docx/.pdf。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次起草或整章重写的简短中文摘要" },
          xml: {
            type: "string",
            description:
              "受限 XHTML 语义源码（整篇起草传完整 <od-doc version=\"1\">...</od-doc>；指定 sectionId 时须包含该节标题行，否则自动保留原标题行；严禁包含 style/font/size 等细节样式属性）",
          },
          sectionId: {
            type: "string",
            description:
              "可选；若提供则仅替换该章节（含其下属子节），省略则替换整篇文档",
          },
          expectedRevision: {
            type: "string",
            description:
              "可选，od_read 返回的乐观锁 revision（传 sectionId 时传节级 revision，否则传 docRevision）",
          },
        },
        required: ["summary", "xml"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_style_profile",
      description:
        "查看当前激活的 StyleProfile 排版规范（页面边距、字体字号、行距、缩进、编号规则、表格风格及可用样式 ID）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_document_outline",
      description:
        "获取当前文档的标题、样式 ID、各区块 ID 与摘要大纲（兼容旧接口；处理 .od 语义文档推荐优先使用 od_tree）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "read_document_blocks",
      description:
        "读取当前文档中指定 blockIds 或指定索引区间的完整结构化块内容（兼容旧接口；推荐优先使用 od_read）。",
      parameters: {
        type: "object",
        properties: {
          blockIds: {
            type: "array",
            items: { type: "string" },
            description: "要读取的区块 ID 列表",
          },
          startIndex: { type: "number", description: "起始索引（可选）" },
          endIndex: { type: "number", description: "结束索引（含，可选）" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_workspace_files",
      description:
        "列出当前本地工作区中的全部支持文件（.od / .docx / .md / .txt / .pdf / .onedoc.json）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "read_workspace_file",
      description:
        "读取工作区中指定文件的内容（自动解析 .od / .docx / .md / .txt / .pdf / .onedoc.json 可读文本），支持 offset/limit 分段读取大文件。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径或工作区相对路径" },
          offset: { type: "number", description: "起始字符偏移量（可选，默认 0）" },
          limit: {
            type: "number",
            description: "最多读取字符数（可选，默认 12000）",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_workspace",
      description:
        "在本地工作区的全部文档文件（.od / .onedoc.json / .docx / .md / .txt / .pdf）中全文检索关键词，返回命中行号与上下文片段。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "要搜索的关键词或短语" },
          maxResults: {
            type: "number",
            description: "最多返回命中条数（可选，默认 30）",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "replace_document",
      description:
        "（兼容旧接口，优先使用 od_write）生成或整体重构当前文档的内容块序列并提交可视化 Diff 审阅。禁止用于外部只读 .docx/.pdf。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次修改或生成摘要" },
          title: { type: "string", description: "文档总标题" },
          blocks: {
            type: "array",
            description: "DocBlock 语义块数组",
            items: { type: "object" },
          },
        },
        required: ["summary", "blocks"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "upsert_blocks",
      description:
        "（兼容旧接口，优先使用 od_edit）在当前文档中局部替换、插入、追加、删除（delete）或按起止区块 ID 范围替换（replace_range）内容区块。禁止用于外部只读 .docx/.pdf。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次局部修改摘要" },
          mode: {
            type: "string",
            enum: ["replace", "insert_after", "append", "delete", "replace_range"],
            description: "操作模式",
          },
          targetBlockId: {
            type: "string",
            description: "目标区块 ID（replace / insert_after / delete 时可用）",
          },
          targetBlockIds: {
            type: "array",
            items: { type: "string" },
            description: "要批量删除的区块 ID 列表（delete 模式可选）",
          },
          startBlockId: {
            type: "string",
            description: "起始区块 ID（replace_range 模式必填）",
          },
          endBlockId: {
            type: "string",
            description: "结束区块 ID（含，replace_range 模式必填）",
          },
          blocks: {
            type: "array",
            description: "要写入的 DocBlock 数组（delete 模式可省略）",
            items: { type: "object" },
          },
        },
        required: ["summary", "mode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_style_profile",
      description:
        "切换当前文档绑定的样式模板（styleId）或仅对当前文档微调覆写参数（正文字号、中文字体、行距、首行缩进、表格风格、编号管理开关），不会污染本机全局模板库。",
      parameters: {
        type: "object",
        properties: {
          styleId: {
            type: "string",
            description: "切换到指定样式模板 ID（可选）",
          },
          bodyFontZh: { type: "string", description: "正文中文字体（可选）" },
          bodySizePt: { type: "number", description: "正文字号磅值（可选）" },
          bodyLineSpacingValue: { type: "number", description: "正文行距值（可选）" },
          bodyFirstLineIndentChars: {
            type: "number",
            description: "正文首行缩进字符数（可选）",
          },
          tableStyle: {
            type: "string",
            enum: ["three_line", "zebra", "grid"],
            description: "表格样式（可选）",
          },
          numberingEnabled: {
            type: "boolean",
            description: "是否启用标题编号规范管理（可选）",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lint_document",
      description:
        "对当前文档执行智能排版合规检查（标题跳级、编号规范合规性、过期交叉引用、图表题注序列、表格列数、空块、公文 GB/T 9704 规范、推荐目录、系统字体检查），可选自动修复。",
      parameters: {
        type: "object",
        properties: {
          autoFix: {
            type: "boolean",
            description: "是否自动修复可修复的问题（可选）",
          },
          checkFonts: {
            type: "boolean",
            description: "是否同时检查操作系统字体安装情况（可选）",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_docx_structure",
      description:
        "无损检查外部只读 .docx 文件的段落索引、文本、样式 ID、表格与图片分布，用于 patch_existing_docx 精准修补。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: ".docx 文件路径（绝对或工作区相对路径）" },
          startIndex: { type: "number", description: "起始段落索引（可选，默认 0）" },
          limit: { type: "number", description: "返回段落数量上限（可选，默认 80）" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "patch_existing_docx",
      description:
        "无损修补现有 .docx 文件（保留原主题、图片、页眉页脚与样式表），支持按段落修订（Track Changes w:ins/w:del）、查找替换、插入、删除段落及添加 Word 批注（Comments）。",
      parameters: {
        type: "object",
        properties: {
          sourcePath: { type: "string", description: "源 .docx 文件路径" },
          outputPath: {
            type: "string",
            description: "输出 .docx 路径（可选，默认生成 _patched.docx）",
          },
          author: { type: "string", description: "修订/批注作者名（可选）" },
          operations: {
            type: "array",
            description: "修补操作列表",
            items: {
              type: "object",
              properties: {
                op: {
                  type: "string",
                  enum: [
                    "replace_paragraph",
                    "find_replace",
                    "insert_after",
                    "delete_paragraph",
                    "add_comment",
                  ],
                },
                paragraphIndex: { type: "number" },
                newText: { type: "string" },
                find: { type: "string" },
                replace: { type: "string" },
                occurrence: { type: "number" },
                text: { type: "string" },
                styleId: { type: "string" },
                targetText: { type: "string" },
                comment: { type: "string" },
                author: { type: "string" },
                asTrackChange: { type: "boolean" },
              },
              required: ["op"],
            },
          },
        },
        required: ["sourcePath", "operations"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "export_docx",
      description: "将当前文档按激活的样式方案确定性编译导出为标准 .docx 文件。",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "可选输出文件名（如 汇报材料.docx），不填则弹出保存对话框",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "export_pdf",
      description: "将当前文档导出为标准 PDF 文件（自动选择本地转换引擎或系统打印）。",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "可选输出文件名（如 汇报材料.pdf），不填则弹出保存对话框",
          },
        },
      },
    },
  },
];

function checkEditableDocumentOwnership(): string | null {
  const { activeFileKind, activeFileName } = useAppStore.getState();
  if (activeFileKind === "docx") {
    return `当前打开的「${activeFileName}」是外部只读 .docx 文件，严禁直接改写其内容。如需保留原格式生成无损修订副本，请调用 inspect_docx_structure + patch_existing_docx；如需使用 OneDoc 模板深度重编，请提示用户先在界面中将其转换为 .od 文档。`;
  }
  if (activeFileKind === "pdf") {
    return `当前打开的「${activeFileName}」是只读 .pdf 文件，禁止直接编辑改写。`;
  }
  return null;
}

/**
 * Collect the complete set of baseline block IDs (including all blocks in
 * `document.blocks`, any active `pendingDiff.baseBlocks`, and `pendingDiff.proposedBlocks`)
 * so `odXmlToBlocks` and `applyOdXmlEdit` never recycle a deleted block's ID and confuse `docDiff`.
 */
function collectBaselineBlockIds(): Set<string> {
  const state = useAppStore.getState();
  const ids = new Set<string>();
  for (const b of state.document.blocks) {
    if (b.id) ids.add(b.id);
  }
  if (state.pendingDiff) {
    for (const b of state.pendingDiff.baseBlocks) {
      if (b.id) ids.add(b.id);
    }
    for (const b of state.pendingDiff.proposedBlocks) {
      if (b.id) ids.add(b.id);
    }
  }
  return ids;
}

function getWorkingDocumentBlocks(): DocBlock[] {
  const state = useAppStore.getState();
  return state.pendingDiff
    ? state.pendingDiff.proposedBlocks
    : state.document.blocks;
}

function getCanonicalCurrentOdXml(): { xml: string; corruptError: string | null } {
  const state = useAppStore.getState();
  if (state.odCorruptError && !state.pendingDiff) {
    return { xml: state.odDocXml, corruptError: state.odCorruptError };
  }
  return { xml: blocksToOdXml(getWorkingDocumentBlocks()), corruptError: null };
}

function unwrapOdDocBodyIfPresent(raw: string): string {
  const trimmed = raw
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, "")
    .trim();
  const match = trimmed.match(/^<od-doc\b[^>]*>([\s\S]*)<\/od-doc>$/i);
  return match ? match[1].trim() : trimmed;
}

function formatNumberedXml(content: string, startLine: number): string {
  const lines = content.split("\n");
  return lines.map((line, idx) => `${startLine + idx}: ${line}`).join("\n");
}

function flattenTree(
  nodes: FileTreeNode[]
): { path: string; relativePath: string; kind: string }[] {
  const out: { path: string; relativePath: string; kind: string }[] = [];
  for (const n of nodes) {
    if (n.isDir && n.children) {
      out.push(...flattenTree(n.children));
    } else if (!n.isDir) {
      out.push({ path: n.path, relativePath: n.relativePath, kind: n.kind });
    }
  }
  return out;
}

function normalizePathSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function resolveWorkspacePath(inputPath: string): string {
  const store = useAppStore.getState();
  const flat = flattenTree(store.fileTree);
  const normInput = normalizePathSlashes(inputPath.trim());
  const matched =
    flat.find(
      (f) =>
        f.path === inputPath ||
        f.relativePath === inputPath ||
        normalizePathSlashes(f.path) === normInput ||
        normalizePathSlashes(f.relativePath) === normInput
    ) ?? null;
  if (matched) return matched.path;

  const isAbs = /^[a-zA-Z]:[\\/]|^\\\\|^\//.test(inputPath);
  if (!isAbs && store.workspacePath) {
    const sep = store.workspacePath.includes("/") && !store.workspacePath.includes("\\") ? "/" : "\\";
    return `${store.workspacePath.replace(/[\\/]+$/, "")}${sep}${inputPath.replace(/^[\\/]+/, "")}`;
  }
  return inputPath;
}

function normalizeRuns(rawRuns: unknown[]): TextRun[] {
  return rawRuns.map((r) => {
    if (typeof r === "string") return { text: r };
    const obj = (r ?? {}) as Record<string, unknown>;
    const run: TextRun = { text: String(obj.text ?? "") };
    if (obj.bold) run.bold = true;
    if (obj.italic) run.italic = true;
    if (obj.underline) run.underline = true;
    if (obj.code) run.code = true;
    if (typeof obj.color === "string" && obj.color.trim()) {
      run.color = obj.color.trim();
    }
    return run;
  });
}

function normalizeColAlign(val: unknown): "left" | "center" | "right" {
  if (val === "center" || val === "right") return val;
  return "left";
}

function normalizeBlock(raw: Record<string, unknown>, idx: number): DocBlock {
  const type = String(raw.type || "paragraph");
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id
      : `ai-${Date.now().toString(36)}-${idx}`;

  switch (type) {
    case "title":
      return { type: "title", id, text: String(raw.text ?? "") };
    case "subtitle":
      return { type: "subtitle", id, text: String(raw.text ?? "") };
    case "heading": {
      const lvl = Math.min(4, Math.max(1, Number(raw.level ?? 1))) as
        | 1
        | 2
        | 3
        | 4;
      const numPrefixRaw = raw.numPrefix ?? raw.num_prefix;
      const numPrefix =
        typeof numPrefixRaw === "string" && numPrefixRaw.length > 0
          ? numPrefixRaw
          : undefined;
      const numbered =
        typeof raw.numbered === "boolean" ? raw.numbered : undefined;
      return {
        type: "heading",
        id,
        level: lvl,
        text: String(raw.text ?? ""),
        ...(numPrefix ? { numPrefix } : {}),
        ...(numbered !== undefined ? { numbered } : {}),
      };
    }
    case "list": {
      const rawItems = Array.isArray(raw.items) ? raw.items : [];
      const items = rawItems.map((it) => {
        if (typeof it === "string") return parseInlineRuns(it);
        if (Array.isArray(it)) return normalizeRuns(it);
        return [{ text: String(it ?? "") }];
      });
      return { type: "list", id, ordered: Boolean(raw.ordered), items };
    }
    case "quote": {
      const variant =
        raw.variant === "warning" || raw.variant === "tip"
          ? raw.variant
          : "note";
      return {
        type: "quote",
        id,
        title: raw.title ? String(raw.title) : undefined,
        text: String(raw.text ?? ""),
        variant,
      };
    }
    case "code_block":
      return {
        type: "code_block",
        id,
        language: raw.language ? String(raw.language) : undefined,
        code: String(raw.code ?? ""),
      };
    case "table": {
      const rawColWidths = raw.colWidths ?? raw.col_widths;
      const rawColAligns = raw.colAligns ?? raw.col_aligns;
      const rawHeaderRuns = raw.headerRuns ?? raw.header_runs;
      const rawRowRuns = raw.rowRuns ?? raw.row_runs;

      const colWidths = Array.isArray(rawColWidths)
        ? rawColWidths.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : undefined;
      const colAligns = Array.isArray(rawColAligns)
        ? rawColAligns.map(normalizeColAlign)
        : undefined;
      const headerRuns = Array.isArray(rawHeaderRuns)
        ? rawHeaderRuns.map((cell) =>
            Array.isArray(cell) ? normalizeRuns(cell) : parseInlineRuns(String(cell ?? ""))
          )
        : undefined;
      const rowRuns = Array.isArray(rawRowRuns)
        ? rawRowRuns.map((row) =>
            Array.isArray(row)
              ? row.map((cell) =>
                  Array.isArray(cell)
                    ? normalizeRuns(cell)
                    : parseInlineRuns(String(cell ?? ""))
                )
              : []
          )
        : undefined;

      const headers = Array.isArray(raw.headers)
        ? raw.headers.map(String)
        : headerRuns
        ? headerRuns.map((runs) => runs.map((r) => r.text).join(""))
        : [];
      const rows = Array.isArray(raw.rows)
        ? raw.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]))
        : rowRuns
        ? rowRuns.map((row) => row.map((runs) => runs.map((r) => r.text).join("")))
        : [];

      return {
        type: "table",
        id,
        caption: raw.caption ? String(raw.caption) : undefined,
        headers,
        rows,
        ...(colWidths && colWidths.length > 0 ? { colWidths } : {}),
        ...(colAligns && colAligns.length > 0 ? { colAligns } : {}),
        ...(headerRuns && headerRuns.length > 0 ? { headerRuns } : {}),
        ...(rowRuns && rowRuns.length > 0 ? { rowRuns } : {}),
      };
    }
    case "image": {
      const widthRaw = raw.widthMm ?? raw.width_mm;
      const widthMm =
        widthRaw !== undefined && Number.isFinite(Number(widthRaw))
          ? Number(widthRaw)
          : undefined;
      const align =
        raw.align === "left" || raw.align === "center" || raw.align === "right"
          ? raw.align
          : undefined;
      return {
        type: "image",
        id,
        src: String(raw.src ?? ""),
        ...(raw.alt ? { alt: String(raw.alt) } : {}),
        ...(raw.caption ? { caption: String(raw.caption) } : {}),
        ...(widthMm !== undefined ? { widthMm } : {}),
        ...(align ? { align } : {}),
      };
    }
    case "toc": {
      const maxLvlRaw = raw.maxLevel ?? raw.max_level;
      const maxLevel =
        maxLvlRaw !== undefined
          ? (Math.min(4, Math.max(1, Number(maxLvlRaw))) as 1 | 2 | 3 | 4)
          : undefined;
      return {
        type: "toc",
        id,
        ...(raw.title ? { title: String(raw.title) } : {}),
        ...(maxLevel ? { maxLevel } : {}),
      };
    }
    case "section_break": {
      const rawBreak = raw.breakType ?? raw.break_type;
      const breakType =
        rawBreak === "nextPage" ||
        rawBreak === "continuous" ||
        rawBreak === "evenPage" ||
        rawBreak === "oddPage"
          ? rawBreak
          : undefined;
      const orientation =
        raw.orientation === "portrait" || raw.orientation === "landscape"
          ? raw.orientation
          : undefined;
      const rawNumStyle = raw.pageNumberStyle ?? raw.page_number_style;
      const pageNumberStyle =
        rawNumStyle === "decimal" ||
        rawNumStyle === "lowerRoman" ||
        rawNumStyle === "upperRoman" ||
        rawNumStyle === "none"
          ? rawNumStyle
          : undefined;
      const rawNumStart = raw.pageNumberStart ?? raw.page_number_start;
      const pageNumberStart =
        rawNumStart !== undefined && Number.isFinite(Number(rawNumStart))
          ? Number(rawNumStart)
          : undefined;
      const rawDiffFirst = raw.differentFirstPage ?? raw.different_first_page;
      const headerText = raw.headerText ?? raw.header_text;
      const footerText = raw.footerText ?? raw.footer_text;
      return {
        type: "section_break",
        id,
        ...(breakType ? { breakType } : {}),
        ...(orientation ? { orientation } : {}),
        ...(pageNumberStyle ? { pageNumberStyle } : {}),
        ...(pageNumberStart !== undefined ? { pageNumberStart } : {}),
        ...(typeof rawDiffFirst === "boolean"
          ? { differentFirstPage: rawDiffFirst }
          : {}),
        ...(headerText !== undefined ? { headerText: String(headerText) } : {}),
        ...(footerText !== undefined ? { footerText: String(footerText) } : {}),
        ...(raw.label !== undefined ? { label: String(raw.label) } : {}),
      };
    }
    case "divider":
      return {
        type: "divider",
        id,
        style: raw.style === "double_red" ? "double_red" : "solid",
      };
    case "page_break":
      return { type: "page_break", id };
    default: {
      const align =
        raw.align === "left" ||
        raw.align === "center" ||
        raw.align === "right" ||
        raw.align === "justify"
          ? raw.align
          : undefined;
      if (Array.isArray(raw.runs)) {
        return {
          type: "paragraph",
          id,
          runs: normalizeRuns(raw.runs),
          indent: typeof raw.indent === "boolean" ? raw.indent : undefined,
          ...(align ? { align } : {}),
        };
      }
      return {
        type: "paragraph",
        id,
        runs: parseInlineRuns(String(raw.text ?? "")),
        indent: typeof raw.indent === "boolean" ? raw.indent : undefined,
        ...(align ? { align } : {}),
      };
    }
  }
}

function summarizeBlock(b: DocBlock): string {
  switch (b.type) {
    case "title":
    case "subtitle":
    case "heading":
      return b.text.slice(0, 60);
    case "paragraph":
      return b.runs.map((r) => r.text).join("").slice(0, 60);
    case "quote":
      return `${b.title ? b.title + ": " : ""}${b.text}`.slice(0, 60);
    case "table":
      return `${b.caption ?? "表格"} (${b.headers.length}列×${b.rows.length}行)`;
    case "list":
      return `${b.ordered ? "有序" : "无序"}列表 (${b.items.length}项)`;
    case "code_block":
      return `代码块 (${b.language ?? "text"})`;
    case "image":
      return `图片 (${b.caption || b.alt || b.src.slice(0, 32)})`;
    case "toc":
      return `自动目录 (${b.title ?? "目 录"}, 1-${b.maxLevel ?? 3}级)`;
    case "section_break":
      return `分节符 (${b.label || b.orientation || b.breakType || "nextPage"})`;
    case "divider":
      return b.style === "double_red" ? "红头双分割线" : "分割线";
    case "page_break":
      return "分页符";
  }
}

function collectStyleFontList(): string[] {
  const style = useAppStore.getState().getActiveStyle();
  const seen = new Set<string>();
  const fonts: string[] = [];
  for (const spec of Object.values(style.typography)) {
    for (const f of [spec.fontZh, spec.fontEn]) {
      const clean = f?.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        fonts.push(clean);
      }
    }
  }
  return fonts;
}

function normalizePatchOperations(rawOps: unknown[]): DocxPatchOperation[] {
  const ops: DocxPatchOperation[] = [];
  for (const item of rawOps) {
    const r = (item ?? {}) as Record<string, unknown>;
    const op = String(r.op ?? r.type ?? "");
    const paragraphIndex = Number(r.paragraphIndex ?? r.paragraph_index ?? 0);
    const asTrackChange =
      r.asTrackChange !== undefined
        ? Boolean(r.asTrackChange)
        : r.as_track_change !== undefined
        ? Boolean(r.as_track_change)
        : undefined;

    switch (op) {
      case "replace_paragraph":
        ops.push({
          op: "replace_paragraph",
          paragraphIndex,
          newText: String(r.newText ?? r.new_text ?? ""),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "find_replace":
        ops.push({
          op: "find_replace",
          find: String(r.find ?? ""),
          replace: String(r.replace ?? ""),
          ...(r.occurrence !== undefined ? { occurrence: Number(r.occurrence) } : {}),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "insert_after":
        ops.push({
          op: "insert_after",
          paragraphIndex,
          text: String(r.text ?? ""),
          ...(r.styleId ?? r.style_id
            ? { styleId: String(r.styleId ?? r.style_id) }
            : {}),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "delete_paragraph":
        ops.push({
          op: "delete_paragraph",
          paragraphIndex,
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "add_comment":
        ops.push({
          op: "add_comment",
          paragraphIndex,
          ...(r.targetText ?? r.target_text
            ? { targetText: String(r.targetText ?? r.target_text) }
            : {}),
          comment: String(r.comment ?? ""),
          ...(r.author ? { author: String(r.author) } : {}),
        });
        break;
    }
  }
  return ops;
}

async function executeTool(name: string, argsRaw: string): Promise<string> {
  const store = useAppStore.getState();
  let args: Record<string, unknown> = {};
  try {
    args = argsRaw.trim() ? JSON.parse(argsRaw) : {};
  } catch {
    return JSON.stringify({ error: "工具参数 JSON 解析失败" });
  }

  switch (name) {
    case "od_tree": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const workingBlocks = getWorkingDocumentBlocks();
      const { xml, corruptError } = getCanonicalCurrentOdXml();
      const docRevision = computeOdXmlRevision(xml);
      const totalLines = xml ? xml.split("\n").length : 0;
      const sections = corruptError
        ? []
        : buildVirtualOutline(xml, workingBlocks).map((s) => ({
            sectionId: s.sectionId,
            level: s.level,
            displayTitle: s.displayTitle,
            startLine: s.startLine,
            endLine: s.endLine,
            blockCount: s.blockCount,
            charCount: s.charCount,
          }));
      // Asset filenames ONLY — NEVER expose base64 data URIs!
      const assets = Object.keys(store.odAssets).sort();
      // Slim template metadata ONLY — NEVER dump font/size/margin/color noise!
      const activeStyle = store.getActiveStyle();
      const template = {
        id: activeStyle.id,
        name: activeStyle.name,
        category: activeStyle.category,
        numbering: {
          enabled: activeStyle.numbering.enabled,
          h1Pattern: activeStyle.numbering.h1Pattern,
          h2Pattern: activeStyle.numbering.h2Pattern,
          h3Pattern: activeStyle.numbering.h3Pattern,
          h4Pattern: activeStyle.numbering.h4Pattern,
        },
      };
      return JSON.stringify({
        title: store.document.title,
        fileName: store.activeFileName,
        fileKind: store.activeFileKind,
        docRevision,
        totalLines,
        blockCount: workingBlocks.length,
        hasPendingDiff: Boolean(store.pendingDiff),
        sections,
        assets,
        template,
        ...(corruptError ? { corruptError } : {}),
      });
    }

    case "od_read": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const { xml, corruptError } = getCanonicalCurrentOdXml();
      const sectionId =
        typeof args.sectionId === "string" && args.sectionId.trim()
          ? args.sectionId.trim()
          : undefined;
      const startLine =
        args.startLine !== undefined && Number.isFinite(Number(args.startLine))
          ? Number(args.startLine)
          : undefined;
      const endLine =
        args.endLine !== undefined && Number.isFinite(Number(args.endLine))
          ? Number(args.endLine)
          : undefined;

      const slice = readOdXmlSlice(xml, { sectionId, startLine, endLine });
      if (slice.error) {
        return JSON.stringify({
          error: slice.error,
          totalLines: slice.totalLines,
          docRevision: slice.docRevision,
        });
      }

      return JSON.stringify({
        sectionId: sectionId ?? null,
        startLine: slice.startLine,
        endLine: slice.endLine,
        totalLines: slice.totalLines,
        revision: slice.revision,
        docRevision: slice.docRevision,
        content: formatNumberedXml(slice.content, slice.startLine),
        ...(corruptError ? { corruptError } : {}),
      });
    }

    case "od_edit": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const { xml } = getCanonicalCurrentOdXml();
      const activeStyle = store.getActiveStyle();
      const existingIds = collectBaselineBlockIds();
      const sectionId =
        typeof args.sectionId === "string" && args.sectionId.trim()
          ? args.sectionId.trim()
          : undefined;
      const expectedRevision =
        typeof args.expectedRevision === "string" && args.expectedRevision.trim()
          ? args.expectedRevision.trim()
          : undefined;

      const editRes = applyOdXmlEdit(xml, {
        oldText: String(args.oldText ?? ""),
        newText: String(args.newText ?? ""),
        sectionId,
        expectedRevision,
        numbering: activeStyle.numbering,
        existingIds,
      });

      if (!editRes.ok) {
        return JSON.stringify({
          ok: false,
          error: editRes.error ?? "XML 编辑校验失败",
          ...(editRes.errorLine !== undefined ? { errorLine: editRes.errorLine } : {}),
          ...(editRes.conflict ? { conflict: true } : {}),
          docRevision: editRes.revision,
          ...(editRes.sectionRevision
            ? { sectionRevision: editRes.sectionRevision }
            : {}),
          warnings: editRes.warnings,
        });
      }

      let proposedBlocks = editRes.blocks;
      let headingsRenumbered = 0;
      let staleReferences: {
        blockId: string;
        referenceText: string;
        message: string;
        suggestion: string;
      }[] = [];

      if (activeStyle.numbering.enabled) {
        const renum = renumberDocumentHeadings(
          proposedBlocks,
          activeStyle.numbering
        );
        proposedBlocks = renum.blocks;
        headingsRenumbered = renum.changes.length;
        if (renum.changes.length > 0) {
          staleReferences = findReferencesToChangedNumbers(
            proposedBlocks,
            renum.changes
          ).map((h) => ({
            blockId: h.blockId,
            referenceText: h.referenceText,
            message: h.message,
            suggestion: h.suggestion,
          }));
        }
      }

      const finalXml = blocksToOdXml(proposedBlocks);
      const finalDocRevision = computeOdXmlRevision(finalXml);
      let finalSectionRevision = editRes.sectionRevision;
      if (sectionId) {
        const updatedSlice = readOdXmlSlice(finalXml, { sectionId });
        if (!updatedSlice.error) {
          finalSectionRevision = updatedSlice.revision;
        }
      }

      const titleBlock = proposedBlocks.find((b) => b.type === "title");
      const newTitle =
        titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
          ? titleBlock.text
          : undefined;
      const summary = String(args.summary ?? "局部编辑文档 XML");
      store.applyAgentProposal(summary, proposedBlocks, newTitle);

      return JSON.stringify({
        ok: true,
        blockCount: proposedBlocks.length,
        docRevision: finalDocRevision,
        ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
        warnings: editRes.warnings,
        ...(headingsRenumbered > 0 ? { headingsRenumbered } : {}),
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        note: "已提交至画布可视化 Diff 审阅区（含编号折叠卡；若原文档为空已自动生效）",
      });
    }

    case "od_write": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const rawXml = String(args.xml ?? "").trim();
      if (!rawXml) {
        return JSON.stringify({ error: "xml 内容不能为空" });
      }
      const { xml: currentXml } = getCanonicalCurrentOdXml();
      const activeStyle = store.getActiveStyle();
      const existingIds = collectBaselineBlockIds();
      const sectionId =
        typeof args.sectionId === "string" && args.sectionId.trim()
          ? args.sectionId.trim()
          : undefined;
      const expectedRevision =
        typeof args.expectedRevision === "string" && args.expectedRevision.trim()
          ? args.expectedRevision.trim()
          : undefined;

      let proposedBlocks: DocBlock[];
      let warnings: unknown[];

      if (sectionId) {
        const slice = readOdXmlSlice(currentXml, { sectionId });
        if (slice.error) {
          return JSON.stringify({
            ok: false,
            error: slice.error,
            docRevision: slice.docRevision,
          });
        }
        let replacementBody = unwrapOdDocBodyIfPresent(rawXml);
        const extraWarnings: { kind: string; blockId?: string; message: string }[] = [];

        // Preserve section heading if the target section starts with a heading block
        // and the LLM's replacement does not begin with that heading (id === sectionId).
        const workingBlocks = getWorkingDocumentBlocks();
        const isHeadingSection =
          sectionId !== "__preamble__" &&
          workingBlocks.some((b) => b.id === sectionId && b.type === "heading");
        if (isHeadingSection) {
          const origHeadingMatch = slice.content.match(
            /^[ \t]*<h([1-4])\b[^>]*>[\s\S]*?<\/h\1>/i
          );
          if (origHeadingMatch) {
            const probeXml = `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${replacementBody}\n</od-doc>\n`;
            const probeParsed = odXmlToBlocks(probeXml, {
              numbering: activeStyle.numbering,
              existingIds,
            });
            if (!probeParsed.error) {
              const firstBlock = probeParsed.blocks[0];
              const keepsSectionHeading =
                firstBlock?.type === "heading" && firstBlock.id === sectionId;
              if (!keepsSectionHeading) {
                replacementBody = `${origHeadingMatch[0]}\n${replacementBody}`;
                extraWarnings.push({
                  kind: "preserved-section-heading",
                  blockId: sectionId,
                  message: `od_write 重写章节 "${sectionId}" 时首块未包含原章节标题（id="${sectionId}"），已自动保留原标题行以防误删`,
                });
              }
            }
          }
        }

        const editRes = applyOdXmlEdit(currentXml, {
          oldText: slice.content,
          newText: replacementBody,
          sectionId,
          expectedRevision,
          numbering: activeStyle.numbering,
          existingIds,
        });
        if (!editRes.ok) {
          return JSON.stringify({
            ok: false,
            error: editRes.error ?? "整章重写 XML 校验失败",
            ...(editRes.errorLine !== undefined
              ? { errorLine: editRes.errorLine }
              : {}),
            ...(editRes.conflict ? { conflict: true } : {}),
            docRevision: editRes.revision,
            ...(editRes.sectionRevision
              ? { sectionRevision: editRes.sectionRevision }
              : {}),
            warnings: [...extraWarnings, ...editRes.warnings],
          });
        }
        proposedBlocks = editRes.blocks;
        warnings = [...extraWarnings, ...editRes.warnings];
      } else {
        const currentDocRevision = computeOdXmlRevision(currentXml);
        if (expectedRevision && expectedRevision !== currentDocRevision) {
          return JSON.stringify({
            ok: false,
            conflict: true,
            docRevision: currentDocRevision,
            error: `文档版本已变更（乐观锁拒绝）：期望版本 ${expectedRevision}，当前版本 ${currentDocRevision}，请重新读取后再写入`,
          });
        }

        const candidateXml = /<od-doc\b/i.test(rawXml)
          ? rawXml
          : `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${rawXml}\n</od-doc>\n`;
        const parsed = odXmlToBlocks(candidateXml, {
          numbering: activeStyle.numbering,
          existingIds,
        });
        if (parsed.error) {
          return JSON.stringify({
            ok: false,
            error: parsed.error,
            ...(parsed.errorLine !== undefined
              ? { errorLine: parsed.errorLine }
              : {}),
            docRevision: currentDocRevision,
            warnings: parsed.warnings,
          });
        }
        proposedBlocks = parsed.blocks;
        warnings = parsed.warnings;
      }

      let headingsRenumbered = 0;
      let staleReferences: {
        blockId: string;
        referenceText: string;
        message: string;
        suggestion: string;
      }[] = [];

      if (activeStyle.numbering.enabled) {
        const renum = renumberDocumentHeadings(
          proposedBlocks,
          activeStyle.numbering
        );
        proposedBlocks = renum.blocks;
        headingsRenumbered = renum.changes.length;
        if (renum.changes.length > 0) {
          staleReferences = findReferencesToChangedNumbers(
            proposedBlocks,
            renum.changes
          ).map((h) => ({
            blockId: h.blockId,
            referenceText: h.referenceText,
            message: h.message,
            suggestion: h.suggestion,
          }));
        }
      }

      const finalXml = blocksToOdXml(proposedBlocks);
      const finalDocRevision = computeOdXmlRevision(finalXml);
      let finalSectionRevision: string | undefined;
      if (sectionId) {
        const updatedSlice = readOdXmlSlice(finalXml, { sectionId });
        if (!updatedSlice.error) {
          finalSectionRevision = updatedSlice.revision;
        }
      }

      const titleBlock = proposedBlocks.find((b) => b.type === "title");
      const newTitle =
        titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
          ? titleBlock.text
          : undefined;
      const summary = String(
        args.summary ?? (sectionId ? `整章重写 ${sectionId}` : "起草/重写整篇文档")
      );
      store.applyAgentProposal(summary, proposedBlocks, newTitle);

      return JSON.stringify({
        ok: true,
        blockCount: proposedBlocks.length,
        docRevision: finalDocRevision,
        ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
        warnings,
        ...(headingsRenumbered > 0 ? { headingsRenumbered } : {}),
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        note: "已提交至画布可视化 Diff 审阅区（含编号折叠卡；若原文档为空已自动生效）",
      });
    }

    case "inspect_style_profile": {
      const active = store.getActiveStyle();
      const all = store.getAllStyles().map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
      }));
      return JSON.stringify({ activeStyle: active, availableStyles: all });
    }

    case "get_document_outline": {
      const doc = store.document;
      return JSON.stringify({
        title: doc.title,
        styleProfileId: store.activeStyleId,
        blockCount: doc.blocks.length,
        outline: doc.blocks.map((b, idx) => ({
          index: idx,
          id: b.id,
          type: b.type,
          level: b.type === "heading" ? b.level : undefined,
          preview: summarizeBlock(b),
        })),
      });
    }

    case "read_document_blocks": {
      const blocks = store.document.blocks;
      const ids = Array.isArray(args.blockIds) ? (args.blockIds as string[]) : null;
      if (ids && ids.length > 0) {
        return JSON.stringify(blocks.filter((b) => ids.includes(b.id)));
      }
      const start = Math.max(0, Number(args.startIndex ?? 0));
      const end = Math.min(blocks.length - 1, Number(args.endIndex ?? start + 15));
      return JSON.stringify(blocks.slice(start, end + 1));
    }

    case "list_workspace_files": {
      return JSON.stringify({
        workspacePath: store.workspacePath,
        files: flattenTree(store.fileTree),
      });
    }

    case "read_workspace_file": {
      const inputPath = String(args.path ?? "");
      const resolved = resolveWorkspacePath(inputPath);
      if (!isTauriRuntime()) {
        return JSON.stringify({
          error: "当前处于纯浏览器预览模式，无法读取本地文件系统",
        });
      }
      try {
        const lower = resolved.toLowerCase();
        const text = lower.endsWith(".od")
          ? await extractOdText(resolved)
          : lower.endsWith(".docx")
          ? await extractDocxText(resolved)
          : lower.endsWith(".pdf")
          ? await extractPdfText(resolved)
          : await readTextFile(resolved);
        const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0));
        const limit = Math.min(
          50000,
          Math.max(100, Math.floor(Number(args.limit ?? 12000) || 12000))
        );
        const content = text.slice(offset, offset + limit);
        const hasMore = offset + content.length < text.length;
        return JSON.stringify({
          path: resolved,
          totalLength: text.length,
          offset,
          limit,
          content,
          hasMore,
          truncated: hasMore,
        });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    }

    case "search_workspace": {
      const query = String(args.query ?? "").trim();
      if (!query) {
        return JSON.stringify({ error: "搜索关键词 query 不能为空" });
      }
      if (!isTauriRuntime()) {
        return JSON.stringify({
          error: "当前处于纯浏览器预览模式，无法搜索本地工作区",
        });
      }
      if (!store.workspacePath) {
        return JSON.stringify({ error: "尚未打开本地工作区目录" });
      }
      try {
        const maxResults =
          args.maxResults !== undefined ? Number(args.maxResults) : 30;
        const hits = await searchWorkspace(store.workspacePath, query, maxResults);
        return JSON.stringify({ query, totalHits: hits.length, hits });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    }

    case "replace_document": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const rawBlocks = Array.isArray(args.blocks) ? args.blocks : [];
      let blocks = rawBlocks.map((b, i) =>
        normalizeBlock((b ?? {}) as Record<string, unknown>, i)
      );
      const activeStyle = store.getActiveStyle();
      const norm = odXmlToBlocks(blocksToOdXml(blocks), {
        numbering: activeStyle.numbering,
        existingIds: collectBaselineBlockIds(),
      });
      if (!norm.error) blocks = norm.blocks;
      let staleReferences: { blockId: string; referenceText: string; message: string }[] = [];
      if (activeStyle.numbering.enabled) {
        const renum = renumberDocumentHeadings(blocks, activeStyle.numbering);
        blocks = renum.blocks;
        if (renum.changes.length > 0) {
          staleReferences = findReferencesToChangedNumbers(blocks, renum.changes).map(
            (h) => ({
              blockId: h.blockId,
              referenceText: h.referenceText,
              message: h.message,
            })
          );
        }
      }
      const summary = String(args.summary ?? "AI 重构生成完整文档");
      const title = args.title ? String(args.title) : undefined;
      store.applyAgentProposal(summary, blocks, title);
      return JSON.stringify({
        ok: true,
        blockCount: blocks.length,
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        note: "已提交至画布 Diff 预览区等待用户审核（若原文档为空已自动生效）",
      });
    }

    case "upsert_blocks": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return JSON.stringify({ error: ownershipErr });
      }
      const mode = String(args.mode ?? "append");
      const targetId = args.targetBlockId ? String(args.targetBlockId) : undefined;
      const targetIds = Array.isArray(args.targetBlockIds)
        ? args.targetBlockIds.map(String)
        : [];
      const startBlockId = args.startBlockId ? String(args.startBlockId) : undefined;
      const endBlockId = args.endBlockId ? String(args.endBlockId) : undefined;
      const rawBlocks = Array.isArray(args.blocks) ? args.blocks : [];
      const incoming = rawBlocks.map((b, i) =>
        normalizeBlock((b ?? {}) as Record<string, unknown>, i)
      );
      const curBlocks = [...getWorkingDocumentBlocks()];

      let proposed: DocBlock[];
      if (mode === "replace" && targetId) {
        const idx = curBlocks.findIndex((b) => b.id === targetId);
        if (idx === -1) {
          return JSON.stringify({ error: `未找到区块 ID: ${targetId}` });
        }
        if (incoming.length > 0) {
          incoming[0] = { ...incoming[0], id: targetId };
        }
        proposed = [
          ...curBlocks.slice(0, idx),
          ...incoming,
          ...curBlocks.slice(idx + 1),
        ];
      } else if (mode === "insert_after" && targetId) {
        const idx = curBlocks.findIndex((b) => b.id === targetId);
        if (idx === -1) {
          return JSON.stringify({ error: `未找到区块 ID: ${targetId}` });
        }
        proposed = [
          ...curBlocks.slice(0, idx + 1),
          ...incoming,
          ...curBlocks.slice(idx + 1),
        ];
      } else if (mode === "delete") {
        const delSet = new Set<string>(targetIds);
        if (targetId) delSet.add(targetId);
        if (delSet.size === 0) {
          return JSON.stringify({
            error: "delete 模式需要提供 targetBlockId 或 targetBlockIds",
          });
        }
        proposed = curBlocks.filter((b) => !delSet.has(b.id));
        if (proposed.length === curBlocks.length) {
          return JSON.stringify({ error: "未在当前文档中找到指定的待删除区块 ID" });
        }
      } else if (mode === "replace_range") {
        if (!startBlockId || !endBlockId) {
          return JSON.stringify({
            error: "replace_range 模式需要提供 startBlockId 和 endBlockId",
          });
        }
        const sIdx = curBlocks.findIndex((b) => b.id === startBlockId);
        const eIdx = curBlocks.findIndex((b) => b.id === endBlockId);
        if (sIdx === -1 || eIdx === -1 || sIdx > eIdx) {
          return JSON.stringify({
            error: `无效的区块区间: ${startBlockId} .. ${endBlockId}`,
          });
        }
        if (incoming.length > 0) {
          incoming[0] = { ...incoming[0], id: startBlockId };
        }
        proposed = [
          ...curBlocks.slice(0, sIdx),
          ...incoming,
          ...curBlocks.slice(eIdx + 1),
        ];
      } else {
        proposed = [...curBlocks, ...incoming];
      }

      const activeStyle = store.getActiveStyle();
      const norm = odXmlToBlocks(blocksToOdXml(proposed), {
        numbering: activeStyle.numbering,
        existingIds: collectBaselineBlockIds(),
      });
      if (!norm.error) proposed = norm.blocks;
      let staleReferences: { blockId: string; referenceText: string; message: string }[] = [];
      if (activeStyle.numbering.enabled) {
        const renum = renumberDocumentHeadings(proposed, activeStyle.numbering);
        proposed = renum.blocks;
        if (renum.changes.length > 0) {
          staleReferences = findReferencesToChangedNumbers(proposed, renum.changes).map(
            (h) => ({
              blockId: h.blockId,
              referenceText: h.referenceText,
              message: h.message,
            })
          );
        }
      }

      store.applyAgentProposal(String(args.summary ?? "局部更新文档区块"), proposed);
      return JSON.stringify({
        ok: true,
        totalBlocks: proposed.length,
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
      });
    }

    case "update_style_profile": {
      if (args.styleId) {
        const target = store
          .getAllStyles()
          .find((s) => s.id === String(args.styleId));
        if (!target) {
          return JSON.stringify({ error: `未找到样式 ID: ${String(args.styleId)}` });
        }
        store.switchDocumentTemplate(target.id);
      }

      const hasTweaks =
        args.bodyFontZh !== undefined ||
        args.bodySizePt !== undefined ||
        args.bodyLineSpacingValue !== undefined ||
        args.bodyFirstLineIndentChars !== undefined ||
        args.tableStyle !== undefined ||
        args.numberingEnabled !== undefined;

      if (hasTweaks) {
        const next = cloneStyleProfile(useAppStore.getState().getActiveStyle());
        if (args.bodyFontZh) next.typography.body.fontZh = String(args.bodyFontZh);
        if (args.bodySizePt) next.typography.body.sizePt = Number(args.bodySizePt);
        if (args.bodyLineSpacingValue) {
          next.typography.body.lineSpacingValue = Number(args.bodyLineSpacingValue);
        }
        if (args.bodyFirstLineIndentChars !== undefined) {
          next.typography.body.firstLineIndentChars = Number(
            args.bodyFirstLineIndentChars
          );
        }
        if (args.tableStyle) next.table.style = String(args.tableStyle);
        if (args.numberingEnabled !== undefined) {
          next.numbering.enabled = Boolean(args.numberingEnabled);
        }
        const ok = useAppStore.getState().applyStyleToCurrentDoc(next);
        if (!ok) {
          return JSON.stringify({
            error: "文档级样式覆写校验未通过（请检查字号/行距/缩进等参数合法性）",
          });
        }
      }

      const latest = useAppStore.getState();
      return JSON.stringify({
        ok: true,
        activeStyleId: latest.activeStyleId,
        overrideCount: Object.keys(latest.docOverrides).length,
      });
    }

    case "lint_document": {
      const checkFonts = Boolean(args.checkFonts);
      const autoFix = Boolean(args.autoFix);
      let fontChecks: FontCheckResult[] | undefined;
      if (checkFonts && isTauriRuntime()) {
        try {
          fontChecks = await checkInstalledFonts(collectStyleFontList());
        } catch {
          fontChecks = undefined;
        }
      }

      const curDoc = useAppStore.getState().document;
      const curStyle = useAppStore.getState().getActiveStyle();
      let fixedCount = 0;
      let targetDoc = curDoc;
      let staleReferences: { blockId: string; referenceText: string; message: string }[] = [];

      if (autoFix) {
        const ownershipErr = checkEditableDocumentOwnership();
        if (ownershipErr) {
          return JSON.stringify({ error: ownershipErr });
        }
        const fixed = autoFixLintIssues(curDoc, curStyle);
        fixedCount = fixed.fixedCount;
        if (fixedCount > 0) {
          targetDoc = fixed.doc;
          const prevHeadings = new Map<string, Extract<DocBlock, { type: "heading" }>>();
          for (const b of curDoc.blocks) {
            if (b.type === "heading") prevHeadings.set(b.id, b);
          }
          const changes = targetDoc.blocks
            .filter((b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading")
            .flatMap((b) => {
              const prev = prevHeadings.get(b.id);
              if (!prev || (prev.numPrefix ?? "") === (b.numPrefix ?? "")) return [];
              return [
                {
                  blockId: b.id,
                  level: b.level,
                  oldPrefix: prev.numPrefix ?? "",
                  newPrefix: b.numPrefix ?? "",
                  text: b.text,
                },
              ];
            });
          if (changes.length > 0) {
            staleReferences = findReferencesToChangedNumbers(targetDoc.blocks, changes).map(
              (h) => ({
                blockId: h.blockId,
                referenceText: h.referenceText,
                message: h.message,
              })
            );
          }
          store.updateDocument(targetDoc, true);
        }
      }

      const report = lintDocument(targetDoc, curStyle, { fontChecks });
      useAppStore.setState({ lintReport: report });
      return JSON.stringify({
        ok: true,
        autoFixed: autoFix,
        fixedCount,
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        report,
      });
    }

    case "inspect_docx_structure": {
      if (!isTauriRuntime()) {
        return JSON.stringify({
          error: "当前处于纯浏览器预览模式，无法解析本地 .docx 文件",
        });
      }
      const inputPath = String(args.path ?? "");
      if (!inputPath.trim()) {
        return JSON.stringify({ error: "缺少 .docx 文件路径 path" });
      }
      const resolved = resolveWorkspacePath(inputPath);
      try {
        const all = await inspectDocxParagraphs(resolved);
        const startIndex = Math.max(
          0,
          Math.floor(Number(args.startIndex ?? 0) || 0)
        );
        const limit = Math.min(
          200,
          Math.max(1, Math.floor(Number(args.limit ?? 80) || 80))
        );
        const paragraphs = all.slice(startIndex, startIndex + limit);
        return JSON.stringify({
          path: resolved,
          totalParagraphs: all.length,
          startIndex,
          paragraphs,
          hasMore: startIndex + paragraphs.length < all.length,
        });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    }

    case "patch_existing_docx": {
      if (!isTauriRuntime()) {
        return JSON.stringify({
          error: "当前处于纯浏览器预览模式，无法修补本地 .docx 文件",
        });
      }
      const sourceRaw = String(args.sourcePath ?? "");
      if (!sourceRaw.trim()) {
        return JSON.stringify({ error: "缺少源 .docx 文件路径 sourcePath" });
      }
      const resolvedSource = resolveWorkspacePath(sourceRaw);
      const outputRaw = args.outputPath ? String(args.outputPath).trim() : "";
      const resolvedOutput = outputRaw
        ? resolveWorkspacePath(outputRaw)
        : resolvedSource.toLowerCase().endsWith(".docx")
        ? resolvedSource.replace(/\.docx$/i, "_patched.docx")
        : `${resolvedSource}_patched.docx`;
      const rawOps = Array.isArray(args.operations) ? args.operations : [];
      const ops = normalizePatchOperations(rawOps);
      if (ops.length === 0) {
        return JSON.stringify({ error: "缺少有效的修补操作 operations" });
      }
      const author = args.author ? String(args.author) : "OneDoc AI";
      try {
        const result = await patchDocx(resolvedSource, resolvedOutput, ops, author);
        await store.refreshFileTree();
        return JSON.stringify({ ok: true, ...result });
      } catch (e) {
        return JSON.stringify({ error: String(e) });
      }
    }

    case "export_docx": {
      const filename = args.filename ? String(args.filename) : undefined;
      const out = await store.exportActiveDocx(filename);
      return JSON.stringify({ ok: Boolean(out), outputPath: out });
    }

    case "export_pdf": {
      const filename = args.filename ? String(args.filename) : undefined;
      const res = await store.exportActivePdf(filename);
      return JSON.stringify(
        res ?? { ok: false, message: "用户取消导出或未生成输出路径" }
      );
    }

    default:
      return JSON.stringify({ error: `未知工具: ${name}` });
  }
}

function buildSystemPrompt(): string {
  const state = useAppStore.getState();
  const style = state.getActiveStyle();
  const doc = state.document;
  const selected = state.selectedBlockIds;
  const attached = state.attachedFiles;
  const isReadOnlyExternal =
    state.activeFileKind === "docx" || state.activeFileKind === "pdf";

  const numberingRuleDesc = style.numbering.enabled
    ? `已启用（H1="${style.numbering.h1Pattern || "不受管"}", H2="${style.numbering.h2Pattern || "不受管"}", H3="${style.numbering.h3Pattern || "不受管"}", H4="${style.numbering.h4Pattern || "不受管"}"）`
    : "未启用（自由标题文本，不强制多级编号）";

  return `你是 OneDoc 桌面端专业文档写作与排版 Agent（文档领域的 Cursor）。
核心原则：**内容与样式彻底分离**。你只负责撰写和修改高纯度的受限 XHTML 语义源码（\`doc.xml\`），绝不输出任何细节排版样式（字体、字号、边距、行距、颜色、宽度等均由绑定模板与确定性编译器统一控制）。

## 当前工作区上下文
- 当前打开文件: ${state.activeFileName} (${state.activeFileKind})${isReadOnlyExternal ? " 【只读外部文件：严禁直接修改】" : ""}
- 当前文档标题: ${doc.title}（共 ${doc.blocks.length} 个区块）
- 绑定模板: ${style.name} (id: ${style.id}, 类别: ${style.category})
- 多级标题编号规范: ${numberingRuleDesc}
  * 编译器永不在编译期自动注入编号。启用编号规范时，请显式把编号写进标题（如 \`<h1><num>一、</num>总体目标</h1>\` 或 \`<h1>1. 建设背景</h1>\`），\`od_edit\` / \`od_write\` 也会在提交前按规范自动重排并检查正文过期交叉引用。
  * 《摘要》《目录》《参考文献》《致谢》《附录》等非编号章节**不要编号**，请写为 \`<h1 numbered="false">摘要</h1>\`（不带 \`<num>\`）。
${selected.length > 0 ? `- 用户在画布上选中的区块 ID: ${selected.join(", ")}（如用户要求“改写/优化选中内容”，请优先调用 \`od_read(sectionId="...")\` 读取对应区块，再用 \`od_edit\` 精确替换）` : ""}
${attached.length > 0 ? `- 用户附加了参考资料文件:\n${attached.map((f) => `  * ${f.name} (path: ${f.path})`).join("\n")}\n请先调用 \`read_workspace_file\` 读取参考内容后再撰稿！` : ""}

## 首选工作流（虚拟章节 XML 编辑）
1. **先看大纲**：调用 \`od_tree\` 获取虚拟章节列表（\`sectionId\`、起止行号、字数）、\`docRevision\`、资产文件名与编号规范。
2. **按节读取**：调用 \`od_read(sectionId=...)\` 或 \`od_read(startLine, endLine)\` 获取带行号的 XML 切片和节级 \`revision\`。
3. **精准编辑 / 起草**：
   - 局部增删改优先用 \`od_edit\`（传入不含行号前缀的 \`oldText\`、\`newText\`，建议带 \`sectionId\` 与 \`expectedRevision\`）；
   - 整篇起草或整章重写用 \`od_write\`（整篇省略 \`sectionId\`；整章重写传入 \`sectionId\`，须包含该节标题行含原 \`id\`，否则自动保留原标题行）。
   - 所有修改均自动经 XML normalizer 校验后提交至画布可视 Diff 审阅区。

## 受限 XHTML 语义标签白名单（仅允许以下标签与语义属性）
- 根节点: \`<od-doc version="1">...</od-doc>\`
- 文档标题: \`<od-title id="...">标题</od-title>\`、\`<od-subtitle id="...">副标题</od-subtitle>\`
- 多级标题: \`<h1 id="..."><num>一、</num>标题</h1>\`（支持 \`h1\`~\`h4\`，非编号标题加 \`numbered="false"\`）
- 正文段落: \`<p id="..." align="left|center|right|justify" indent="true|false">正文含 <b>粗体</b> <i>斜体</i> <u>下划线</u> <code>行内代码</code> <br/></p>\`
- 列表: \`<ul id="..."><li>...</li></ul>\`、\`<ol id="..."><li>...</li></ol>\`
- 引用提示框: \`<blockquote id="..." data-variant="note|warning|tip" data-title="标题">...</blockquote>\`
- 表格: \`<table id="..." data-col-widths="1,2" data-col-aligns="left,center"><caption>表1 ...</caption><thead><tr><th>...</th></tr></thead><tbody><tr><td>...</td></tr></tbody></table>\`
- 代码块: \`<pre id="..." data-lang="ts"><code><![CDATA[...]]></code></pre>\`
- 图片: \`<figure id="..." data-align="center" data-width-mm="120"><img src="assets/..." alt="说明" /><figcaption>图1 ...</figcaption></figure>\`（仅引用文档已有 \`assets/...\` 或安全 URL，严禁伪造本地磁盘路径）
- 目录 / 分割线 / 分页 / 分节: \`<od-toc title="目 录" max-level="3" />\`、\`<hr data-style="solid|double_red" />\`、\`<od-page-break />\`、\`<od-section-break break-type="nextPage" orientation="portrait|landscape" ... />\`
- **严禁**：绝不可在任何标签上写 \`style\`、\`font\`、\`face\`、\`size\`、\`class\`、\`bgcolor\`、\`width\`、\`height\` 等细节样式属性，也不要手写空格缩进！

## 文件所有权边界与进阶工具
- **只读外部文件保护**：外部 \`.docx\` 与 \`.pdf\` 为只读原料，严禁对其调用 \`od_edit\` / \`od_write\` / \`replace_document\` / \`upsert_blocks\`。
  * 若需无损修订外部 \`.docx\`：调用 \`inspect_docx_structure\` + \`patch_existing_docx\` 生成独立修订副本（支持 Track Changes 与批注）。
  * 若需用 OneDoc 模板深度重编外部 \`.docx\`：提示用户在界面中先将其转换为 \`.od\` 文档。
- 检索工作区资料（支持 \`.od / .docx / .pdf / .md / .txt / .onedoc.json\`）：使用 \`list_workspace_files\`、\`search_workspace\`、\`read_workspace_file\`。
- 合规质检与导出：写作完成后可调用 \`lint_document\` 检查编号与交叉引用；按需使用 \`update_style_profile\`（仅调整当前文档不污染全局模板库）、\`export_docx\`、\`export_pdf\`。

请用简洁清晰的中文回复，并积极使用工具直接完成文档撰写、局部改写、规范检查或导出操作。`;
}

interface StreamTurnResult {
  content: string;
  toolCalls: {
    id: string;
    name: string;
    arguments: string;
  }[];
  aborted: boolean;
}

async function runSingleLlmTurn(
  apiMessages: ChatApiMessage[],
  onDeltaContent: (text: string) => void,
  onToolDelta: (tools: { id: string; name: string; arguments: string }[]) => void
): Promise<StreamTurnResult> {
  const store = useAppStore.getState();
  const cfg = store.providerConfig;
  const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  store.setAgentRunning(true, requestId);

  const payload = {
    model: cfg.model,
    temperature: cfg.temperature,
    stream: true,
    messages: apiMessages,
    tools: AGENT_TOOLS,
    tool_choice: "auto",
  };

  let accContent = "";
  const toolAcc: Record<number, { id: string; name: string; arguments: string }> = {};

  const parseSseData = (dataStr: string) => {
    try {
      const parsed = JSON.parse(dataStr);
      const delta = parsed?.choices?.[0]?.delta;
      if (!delta) return;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        accContent += delta.content;
        onDeltaContent(accContent);
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0);
          if (!toolAcc[idx]) {
            toolAcc[idx] = {
              id: tc.id || `call-${idx}-${Date.now()}`,
              name: tc.function?.name || "",
              arguments: "",
            };
          } else if (tc.id) {
            toolAcc[idx].id = tc.id;
          }
          if (tc.function?.name) {
            toolAcc[idx].name += tc.function.name;
          }
          if (tc.function?.arguments) {
            toolAcc[idx].arguments += tc.function.arguments;
          }
        }
        onToolDelta(Object.values(toolAcc));
      }
    } catch {
      // ignore partial SSE JSON
    }
  };

  if (isTauriRuntime()) {
    return new Promise<StreamTurnResult>((resolve, reject) => {
      let settled = false;
      let unlisten: (() => void) | null = null;

      const finish = (err?: string) => {
        if (settled) return;
        settled = true;
        if (unlisten) unlisten();
        if (err) {
          reject(new Error(err));
        } else {
          resolve({
            content: accContent,
            toolCalls: Object.values(toolAcc),
            aborted: !useAppStore.getState().isAgentRunning,
          });
        }
      };

      subscribeLlmStream(requestId, {
        onChunk: parseSseData,
        onDone: () => finish(),
        onError: (err) => finish(err),
      })
        .then((u) => {
          unlisten = u;
          return llmChatStream({
            requestId,
            baseUrl: cfg.baseUrl,
            apiKey: cfg.apiKey,
            payloadJson: JSON.stringify(payload),
          });
        })
        .catch((e) => finish(String(e)));
    });
  }

  // Fallback for browser dev mode (non-Tauri)
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cfg.apiKey.trim() ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    if (!useAppStore.getState().isAgentRunning) break;
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) {
        const d = line.slice(5).trim();
        if (d === "[DONE]") {
          return {
            content: accContent,
            toolCalls: Object.values(toolAcc),
            aborted: false,
          };
        }
        if (d) parseSseData(d);
      }
      nl = buf.indexOf("\n");
    }
  }

  return {
    content: accContent,
    toolCalls: Object.values(toolAcc),
    aborted: !useAppStore.getState().isAgentRunning,
  };
}

// =========================================================================
// Pi Agent Sidecar RPC Client (Tauri desktop mode)
// =========================================================================

let wiringPromise: Promise<void> | null = null;
let activeAssistantMsgId: string | null = null;
let needTurnParagraphBreak = false;
let pendingNewAssistantBubble = false;
let lastTrackedDocKey: string | null = null;
let lastSessionDocOnly = false;

const pendingConnTests = new Map<
  string,
  { resolve: (res: { ok: boolean; message: string }) => void; timer: number }
>();

function getCurrentDocKey(): string {
  const st = useAppStore.getState();
  return st.activeFilePath ?? st.document.id;
}

function buildConfigureCommand(cfg: ProviderConfig) {
  const st = useAppStore.getState();
  return {
    type: "configure",
    mode: cfg.mode || "builtin",
    provider: cfg.id || "anthropic",
    api: cfg.api || "openai-completions",
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    model: cfg.model,
    temperature: cfg.temperature,
    thinkingLevel: cfg.thinkingLevel || "off",
    workspacePath: st.workspacePath,
    docKey: st.activeFilePath ?? st.document.id,
    ...(st.activeSessionId ? { sessionId: st.activeSessionId } : {}),
  };
}

function handlePiRpcEvent(ev: Record<string, unknown>): void {
  const store = useAppStore.getState();
  const evType = String(ev.type ?? "");

  if (evType === "ready" || evType === "state") {
    store.setPiSidecarStatus({
      ...store.piSidecarStatus,
      running: true,
      lastError: null,
    });
    if (evType === "state" && typeof ev.sessionId === "string" && ev.sessionId) {
      store.setActiveSessionId(ev.sessionId);
    }
    return;
  }

  if (evType === "sessions_list") {
    const sessions = Array.isArray(ev.sessions)
      ? (ev.sessions as SessionSummary[])
      : [];
    const curKey = getCurrentDocKey();
    const filtered = lastSessionDocOnly
      ? sessions.filter((s) => s.docKey === curKey)
      : sessions;
    store.setSessions(filtered);
    return;
  }

  if (evType === "session_loaded") {
    const sessionId = typeof ev.sessionId === "string" ? ev.sessionId : null;
    const restored = Array.isArray(ev.messages)
      ? (ev.messages as RestoredUiMessage[])
      : [];
    const uiMessages: AgentMessage[] = restored.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      ...(m.thinking ? { thinking: m.thinking } : {}),
      timestamp: m.timestamp,
      isStreaming: false,
    }));
    activeAssistantMsgId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setAgentRunning(false, null);
    store.setQueuedSteerCount(0);
    store.setActiveSessionId(sessionId);
    store.setMessages(uiMessages);
    return;
  }

  if (evType === "providers_catalog") {
    const providers = (ev.providers as ProviderCatalogItem[]) ?? [];
    const authFilePath = String(ev.authFilePath ?? "");
    store.setProviderCatalog(providers, authFilePath);

    // If user is on default unauthenticated builtin provider and already has an active Pi CLI subscription/key, auto-adopt it
    const hasSavedExplicit = (() => {
      try {
        return Boolean(localStorage.getItem("onedoc.providerConfig.v1"));
      } catch {
        return false;
      }
    })();
    if (!hasSavedExplicit && store.providerConfig.mode === "builtin") {
      const cur = providers.find((p) => p.id === store.providerConfig.id);
      if (!cur?.authenticated) {
        const firstAuthed = providers.find(
          (p) => p.authenticated && p.models.length > 0
        );
        if (firstAuthed) {
          const m = firstAuthed.models[0];
          const nextCfg: ProviderConfig = {
            ...store.providerConfig,
            mode: "builtin",
            id: firstAuthed.id,
            name: firstAuthed.name,
            api: (m.api as LlmApiProtocol) || store.providerConfig.api,
            model: m.id,
          };
          store.setProviderConfig(nextCfg);
          void piSendCommand(buildConfigureCommand(nextCfg));
        }
      }
    }
    return;
  }

  if (evType === "auth_event") {
    const loginId = String(ev.loginId ?? "");
    const inner = (ev.event ?? {}) as Record<string, unknown>;
    const kind = String(inner.type ?? "");
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      if (kind === "auth_url") {
        const url = String(inner.url ?? "");
        if (url && prev.authUrl !== url && isTauriRuntime()) {
          void openExternalUrl(url).catch(() => {});
        }
        return {
          ...prev,
          authUrl: url,
          instructions: inner.instructions ? String(inner.instructions) : prev.instructions,
        };
      }
      if (kind === "device_code") {
        const userCode = String(inner.userCode ?? "");
        const verificationUri = String(inner.verificationUri ?? "");
        if (verificationUri && isTauriRuntime()) {
          void openExternalUrl(verificationUri).catch(() => {});
        }
        return {
          ...prev,
          deviceCode: { userCode, verificationUri },
        };
      }
      if (kind === "info" || kind === "progress") {
        const msg = String(inner.message ?? "");
        return {
          ...prev,
          progressMessages: msg
            ? [...prev.progressMessages.slice(-4), msg]
            : prev.progressMessages,
        };
      }
      return prev;
    });
    return;
  }

  if (evType === "auth_prompt") {
    const loginId = String(ev.loginId ?? "");
    const promptId = String(ev.promptId ?? "");
    const p = (ev.prompt ?? {}) as Omit<AuthPromptUi, "promptId">;
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: {
          promptId,
          type: p.type,
          message: p.message,
          placeholder: p.placeholder,
          options: p.options,
        },
      };
    });
    return;
  }

  if (evType === "auth_prompt_cancelled") {
    const loginId = String(ev.loginId ?? "");
    const promptId = String(ev.promptId ?? "");
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      if (prev.prompt?.promptId !== promptId) return prev;
      return { ...prev, prompt: undefined };
    });
    return;
  }

  if (evType === "auth_complete") {
    const loginId = String(ev.loginId ?? "");
    const providerId = String(ev.providerId ?? "");
    const credType = String(ev.credentialType ?? "oauth");
    const flow = store.authFlow;
    const providerLabel =
      flow?.providerName ||
      store.providerCatalog.find((p) => p.id === providerId)?.name ||
      providerId;

    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: undefined,
        status: "success",
      };
    });

    const catItem = store.providerCatalog.find((p) => p.id === providerId);
    if (catItem && catItem.models.length > 0) {
      const m = catItem.models[0];
      const nextCfg: ProviderConfig = {
        ...store.providerConfig,
        mode: "builtin",
        id: catItem.id,
        name: catItem.name,
        api: (m.api as LlmApiProtocol) || store.providerConfig.api,
        model: m.id,
      };
      store.setProviderConfig(nextCfg);
      void piSendCommand(buildConfigureCommand(nextCfg));
    }

    store.showToast(
      "success",
      `已登录 ${providerLabel} (${credType === "oauth" ? "订阅 OAuth" : "API Key"})，凭证已写入 ~/.pi/agent/auth.json`
    );
    return;
  }

  if (evType === "auth_error") {
    const loginId = String(ev.loginId ?? "");
    const errMsg = String(ev.error ?? "登录失败");
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: undefined,
        status: "error",
        error: errMsg,
      };
    });
    return;
  }

  if (evType === "test_connection_result") {
    const reqId = String(ev.requestId ?? "");
    const waiter = pendingConnTests.get(reqId);
    if (waiter) {
      window.clearTimeout(waiter.timer);
      pendingConnTests.delete(reqId);
      waiter.resolve({
        ok: Boolean(ev.ok),
        message: String(ev.message ?? ""),
      });
    }
    return;
  }

  if (evType === "compacted") {
    const removed = Number(ev.removedCount ?? 0);
    if (removed > 0) {
      store.showToast("success", `Pi Agent 已压缩 ${removed} 条早期会话上下文`);
    } else {
      store.showToast("info", String(ev.summary ?? "当前会话较短，暂无需压缩"));
    }
    return;
  }

  if (evType === "error") {
    const errText = String(ev.error ?? "Pi Sidecar 未知错误");
    if (activeAssistantMsgId) {
      store.updateMessage(activeAssistantMsgId, {
        error: errText,
        isStreaming: false,
      });
      activeAssistantMsgId = null;
      store.setAgentRunning(false, null);
    } else {
      store.showToast("error", errText);
    }
    return;
  }

  if (evType !== "agent_event") return;
  const inner = (ev.event ?? {}) as Record<string, unknown>;
  const innerType = String(inner.type ?? "");
  const msgId = activeAssistantMsgId;
  if (!msgId) return;

  const currentMsg = store.messages.find((m) => m.id === msgId);
  if (!currentMsg) return;

  switch (innerType) {
    case "turn_start": {
      if (pendingNewAssistantBubble && activeAssistantMsgId) {
        store.updateMessage(activeAssistantMsgId, { isStreaming: false });
        const nextId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        store.addMessage({
          id: nextId,
          role: "assistant",
          content: "",
          tools: [],
          timestamp: new Date().toISOString(),
          isStreaming: true,
        });
        activeAssistantMsgId = nextId;
        pendingNewAssistantBubble = false;
        needTurnParagraphBreak = false;
      }
      break;
    }

    case "text_delta": {
      const delta = String(inner.delta ?? "");
      const sep = needTurnParagraphBreak && currentMsg.content ? "\n\n" : "";
      needTurnParagraphBreak = false;
      store.updateMessage(msgId, {
        content: `${currentMsg.content}${sep}${delta}`,
      });
      break;
    }

    case "thinking_delta": {
      const delta = String(inner.delta ?? "");
      store.updateMessage(msgId, {
        thinking: `${currentMsg.thinking ?? ""}${delta}`,
      });
      break;
    }

    case "tool_execution_start": {
      const callId = String(inner.toolCallId ?? "");
      const toolName = String(inner.toolName ?? "");
      const argsPreview = JSON.stringify(inner.args ?? {}).slice(0, 160);
      const prevTools = currentMsg.tools ?? [];
      const nextTools: ToolExecutionLog[] = prevTools.some((t) => t.id === callId)
        ? prevTools.map((t) =>
            t.id === callId ? { ...t, name: toolName, argsPreview, status: "running" } : t
          )
        : [
            ...prevTools,
            { id: callId, name: toolName, argsPreview, status: "running" },
          ];
      needTurnParagraphBreak = true;
      store.updateMessage(msgId, { tools: nextTools });
      break;
    }

    case "tool_execution_end": {
      const callId = String(inner.toolCallId ?? "");
      const isError = Boolean(inner.isError);
      const preview = String(inner.resultPreview ?? "");
      const prevTools = currentMsg.tools ?? [];
      const nextTools: ToolExecutionLog[] = prevTools.map((t) =>
        t.id === callId
          ? { ...t, status: isError ? "error" : "done", resultPreview: preview }
          : t
      );
      store.updateMessage(msgId, { tools: nextTools });
      break;
    }

    case "error": {
      store.updateMessage(msgId, {
        error: String(inner.error ?? "模型调用出错"),
        isStreaming: false,
      });
      break;
    }

    case "agent_end": {
      const latest = useAppStore.getState().messages.find((m) => m.id === msgId);
      const errMsg = inner.errorMessage ? String(inner.errorMessage) : undefined;
      store.updateMessage(msgId, {
        content:
          latest?.content ||
          (errMsg || latest?.error ? "" : "已完成处理。"),
        error: latest?.error || errMsg,
        isStreaming: false,
      });
      activeAssistantMsgId = null;
      needTurnParagraphBreak = false;
      pendingNewAssistantBubble = false;
      store.setQueuedSteerCount(0);
      store.setAgentRunning(false, null);
      void refreshAgentSessions().catch(() => {});
      break;
    }
  }
}

export async function ensurePiSidecarWired(): Promise<void> {
  if (!isTauriRuntime()) return;
  if (wiringPromise) return wiringPromise;

  wiringPromise = (async () => {
    await subscribePiToolRequest(async (req) => {
      try {
        const result = await executeTool(
          req.name,
          JSON.stringify(req.args ?? {})
        );
        await piSendCommand({
          type: "tool_call_result",
          callId: req.callId,
          result,
          isError: false,
        });
      } catch (err) {
        await piSendCommand({
          type: "tool_call_result",
          callId: req.callId,
          result: JSON.stringify({ error: String(err) }),
          isError: true,
        });
      }
    });

    await subscribePiAgentEvent((ev) => {
      handlePiRpcEvent(ev);
    });

    const status = await piStartSidecar();
    useAppStore.getState().setPiSidecarStatus(status);
    await piSendCommand(buildConfigureCommand(useAppStore.getState().providerConfig));
    const ws = useAppStore.getState().workspacePath;
    if (ws) {
      await piSendCommand({
        type: "list_sessions",
        workspacePath: ws,
        docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
      });
    }
  })().catch((err) => {
    wiringPromise = null;
    useAppStore.getState().setPiSidecarStatus({
      running: false,
      lastError: String(err),
    });
    throw err;
  });

  return wiringPromise;
}

export async function initPiSidecar(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await ensurePiSidecarWired();
  } catch (err) {
    useAppStore
      .getState()
      .showToast("error", `Pi Agent 后端启动失败: ${String(err)}`);
  }
}

export async function syncPiProviderConfig(cfg: ProviderConfig): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await ensurePiSidecarWired();
    await piSendCommand(buildConfigureCommand(cfg));
  } catch (err) {
    useAppStore
      .getState()
      .showToast("error", `同步 Pi 模型配置失败: ${String(err)}`);
  }
}

export async function refreshAgentSessions(docOnly?: boolean): Promise<void> {
  if (docOnly !== undefined) {
    lastSessionDocOnly = docOnly;
  }
  if (!isTauriRuntime()) return;
  const st = useAppStore.getState();
  if (!st.workspacePath) {
    st.setSessions([]);
    return;
  }
  await ensurePiSidecarWired();
  await piSendCommand({
    type: "list_sessions",
    workspacePath: st.workspacePath,
    docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
  });
}

export async function loadAgentSession(sessionId: string): Promise<void> {
  if (!isTauriRuntime() || !sessionId) return;
  const st = useAppStore.getState();
  await ensurePiSidecarWired();
  await piSendCommand({
    type: "load_session",
    workspacePath: st.workspacePath,
    sessionId,
  });
}

export async function deleteAgentSession(
  sessionId: string,
  docOnly?: boolean
): Promise<void> {
  if (docOnly !== undefined) {
    lastSessionDocOnly = docOnly;
  }
  if (!isTauriRuntime() || !sessionId) return;
  const st = useAppStore.getState();
  await ensurePiSidecarWired();
  if (st.activeSessionId === sessionId) {
    st.setActiveSessionId(null);
    st.setMessages([]);
  }
  await piSendCommand({
    type: "delete_session",
    workspacePath: st.workspacePath,
    sessionId,
    docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
  });
}

export async function switchDocumentSession(docKey: string | null): Promise<void> {
  if (docKey === lastTrackedDocKey) return;
  lastTrackedDocKey = docKey;

  const store = useAppStore.getState();
  activeAssistantMsgId = null;
  needTurnParagraphBreak = false;
  pendingNewAssistantBubble = false;
  store.setQueuedSteerCount(0);
  store.setAgentRunning(false, null);
  store.setActiveSessionId(null);
  store.setMessages([]);

  if (!isTauriRuntime()) return;
  try {
    await ensurePiSidecarWired();
    await piSendCommand({ type: "reset", docKey });
    if (store.workspacePath) {
      await refreshAgentSessions();
    }
  } catch {
    // Do not block document switching if sidecar is not ready
  }
}

export async function testPiProviderConnection(
  cfg: ProviderConfig
): Promise<{ ok: boolean; message: string }> {
  if (!isTauriRuntime()) {
    const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "user", content: "OK" }],
        max_tokens: 5,
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return { ok: true, message: "浏览器直连测试成功" };
  }

  await ensurePiSidecarWired();
  const requestId = `conn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingConnTests.delete(requestId);
      resolve({ ok: false, message: "连接测试超时 (25s)" });
    }, 25000);

    pendingConnTests.set(requestId, { resolve, timer });
    void piSendCommand({
      type: "test_connection",
      requestId,
      mode: cfg.mode || "builtin",
      provider: cfg.id || "anthropic",
      api: cfg.api || "openai-completions",
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
    }).catch((err) => {
      window.clearTimeout(timer);
      pendingConnTests.delete(requestId);
      resolve({ ok: false, message: String(err) });
    });
  });
}

export async function refreshPiProviders(): Promise<void> {
  if (!isTauriRuntime()) return;
  await ensurePiSidecarWired();
  await piSendCommand({ type: "list_providers" });
}

export async function startPiLogin(
  providerId: string,
  providerName: string,
  authType: "oauth" | "api_key" = "oauth"
): Promise<void> {
  if (!isTauriRuntime()) {
    useAppStore
      .getState()
      .showToast("info", "订阅账号 OAuth 登录仅在 Tauri 桌面端可用");
    return;
  }
  await ensurePiSidecarWired();
  const loginId = `login-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  useAppStore.getState().setAuthFlow({
    loginId,
    providerId,
    providerName,
    progressMessages: ["正在初始化认证流程..."],
    status: "running",
  });
  await piSendCommand({
    type: "login_start",
    loginId,
    providerId,
    authType,
  });
}

export async function respondPiLoginPrompt(
  promptId: string,
  value?: string,
  cancelled?: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  useAppStore.getState().setAuthFlow((prev) =>
    prev ? { ...prev, prompt: undefined } : prev
  );
  await piSendCommand({
    type: "login_prompt_response",
    promptId,
    value,
    cancelled,
  });
}

export async function cancelPiLogin(): Promise<void> {
  const flow = useAppStore.getState().authFlow;
  useAppStore.getState().setAuthFlow(null);
  if (flow && isTauriRuntime()) {
    await piSendCommand({ type: "login_cancel", loginId: flow.loginId });
  }
}

export async function logoutPiProvider(providerId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await ensurePiSidecarWired();
  await piSendCommand({ type: "logout", providerId });
  useAppStore.getState().showToast("info", `已注销 ${providerId} 本地凭证`);
}

export async function savePiProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  await ensurePiSidecarWired();
  await piSendCommand({ type: "set_api_key", providerId, apiKey });
  useAppStore.getState().showToast("success", `已保存 ${providerId} API Key 至 auth.json`);
}

export async function stopAgentExecution(): Promise<void> {
  const { activeRequestId, setAgentRunning } = useAppStore.getState();
  if (isTauriRuntime()) {
    await piSendCommand({ type: "abort" });
    setAgentRunning(false, null);
    return;
  }
  setAgentRunning(false, null);
  if (activeRequestId) {
    await llmCancelStream(activeRequestId);
  }
}

export async function steerAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const store = useAppStore.getState();
  store.addMessage({
    id: `msg-steer-${Date.now()}`,
    role: "user",
    content: trimmed,
    isSteering: true,
    timestamp: new Date().toISOString(),
  });
  store.setQueuedSteerCount(store.queuedSteerCount + 1);
  needTurnParagraphBreak = true;
  pendingNewAssistantBubble = true;
  await ensurePiSidecarWired();
  await piSendCommand({ type: "steer", message: trimmed });
}

export async function followUpAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const store = useAppStore.getState();
  store.addMessage({
    id: `msg-fu-${Date.now()}`,
    role: "user",
    content: trimmed,
    timestamp: new Date().toISOString(),
  });
  store.setQueuedSteerCount(store.queuedSteerCount + 1);
  needTurnParagraphBreak = true;
  pendingNewAssistantBubble = true;
  await ensurePiSidecarWired();
  await piSendCommand({ type: "follow_up", message: trimmed });
}

export async function compactAgentSession(): Promise<void> {
  const store = useAppStore.getState();
  if (store.isAgentRunning) {
    store.showToast("info", "请等待当前轮次完成后再压缩上下文");
    return;
  }
  if (!isTauriRuntime()) {
    store.showToast("info", "上下文压缩由 Pi Agent Sidecar 桌面后端提供");
    return;
  }
  await ensurePiSidecarWired();
  await piSendCommand({ type: "compact" });
}

export async function resetAgentSession(): Promise<void> {
  const store = useAppStore.getState();
  store.clearMessages();
  store.setActiveSessionId(null);
  store.setQueuedSteerCount(0);
  store.setAgentRunning(false, null);
  activeAssistantMsgId = null;
  pendingNewAssistantBubble = false;
  if (isTauriRuntime()) {
    await ensurePiSidecarWired();
    await piSendCommand({ type: "reset", docKey: getCurrentDocKey() });
  }
}

export async function sendAgentPrompt(userPrompt: string): Promise<void> {
  const store = useAppStore.getState();
  if (store.isAgentRunning) {
    if (isTauriRuntime()) {
      await steerAgentPrompt(userPrompt);
    }
    return;
  }
  if (!store.providerConfig.model) {
    store.showToast("error", "请先在【模型与账号设置】中选择或填写 Model 名称");
    store.setSettingsOpen(true);
    return;
  }
  if (store.providerConfig.mode === "builtin") {
    const catItem = store.providerCatalog.find(
      (p) => p.id === store.providerConfig.id
    );
    if (catItem && !catItem.authenticated) {
      store.showToast(
        "info",
        `请先登录「${catItem.name}」订阅账号或配置其 API Key`
      );
      store.setSettingsOpen(true);
      return;
    }
  } else {
    if (!store.providerConfig.baseUrl) {
      store.showToast("error", "请先配置自定义 API Base URL");
      store.setSettingsOpen(true);
      return;
    }
    if (
      !store.providerConfig.apiKey &&
      !store.providerConfig.baseUrl.includes("localhost") &&
      !store.providerConfig.baseUrl.includes("127.0.0.1")
    ) {
      store.showToast("info", "请先配置有效的 API Key（本地 Ollama 除外）");
      store.setSettingsOpen(true);
      return;
    }
  }

  const userMsgId = `msg-u-${Date.now()}`;
  store.addMessage({
    id: userMsgId,
    role: "user",
    content: userPrompt,
    timestamp: new Date().toISOString(),
  });

  const assistantMsgId = `msg-a-${Date.now()}`;
  store.addMessage({
    id: assistantMsgId,
    role: "assistant",
    content: "",
    tools: [],
    timestamp: new Date().toISOString(),
    isStreaming: true,
  });

  // Primary path: Pi Agent Sidecar via Tauri JSONL RPC
  if (isTauriRuntime()) {
    activeAssistantMsgId = assistantMsgId;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setAgentRunning(true, `pi-${Date.now()}`);
    try {
      await ensurePiSidecarWired();
      await piSendCommand(buildConfigureCommand(useAppStore.getState().providerConfig));
      await piSendCommand({
        type: "prompt",
        message: userPrompt,
        systemPrompt: buildSystemPrompt(),
      });
    } catch (e) {
      store.updateMessage(assistantMsgId, {
        error: String(e),
        isStreaming: false,
      });
      activeAssistantMsgId = null;
      store.setAgentRunning(false, null);
    }
    return;
  }

  // Fallback path: browser preview mode (non-Tauri)
  const historyMsgs: ChatApiMessage[] = [
    { role: "system", content: buildSystemPrompt() },
    ...useAppStore
      .getState()
      .messages.filter((m) => m.id !== assistantMsgId && !m.error)
      .slice(-10)
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
  ];

  const allToolLogs: ToolExecutionLog[] = [];
  let combinedText = "";

  try {
    for (let step = 0; step < 8; step++) {
      if (!useAppStore.getState().isAgentRunning && step > 0) break;

      const prefixText = combinedText ? `${combinedText}\n\n` : "";
      const turn = await runSingleLlmTurn(
        historyMsgs,
        (chunkText) => {
          useAppStore.getState().updateMessage(assistantMsgId, {
            content: `${prefixText}${chunkText}`,
          });
        },
        (partialTools) => {
          const liveLogs: ToolExecutionLog[] = partialTools.map((t) => ({
            id: t.id,
            name: t.name || "calling...",
            argsPreview: t.arguments.slice(0, 140),
            status: "running",
          }));
          useAppStore.getState().updateMessage(assistantMsgId, {
            tools: [...allToolLogs, ...liveLogs],
          });
        }
      );

      if (turn.content) {
        combinedText = `${prefixText}${turn.content}`;
      }

      if (turn.aborted) {
        useAppStore.getState().updateMessage(assistantMsgId, {
          content: combinedText || "（已停止生成）",
          isStreaming: false,
        });
        break;
      }

      if (turn.toolCalls.length === 0) {
        useAppStore.getState().updateMessage(assistantMsgId, {
          content: combinedText || "已完成处理。",
          tools: allToolLogs,
          isStreaming: false,
        });
        break;
      }

      historyMsgs.push({
        role: "assistant",
        content: turn.content || null,
        tool_calls: turn.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });

      for (const tc of turn.toolCalls) {
        const logIdx = allToolLogs.length;
        allToolLogs.push({
          id: tc.id,
          name: tc.name,
          argsPreview: tc.arguments.slice(0, 160),
          status: "running",
        });
        useAppStore.getState().updateMessage(assistantMsgId, {
          tools: [...allToolLogs],
        });

        const resultStr = await executeTool(tc.name, tc.arguments);
        const hasErr = resultStr.includes('"error"');
        allToolLogs[logIdx] = {
          ...allToolLogs[logIdx],
          resultPreview: resultStr.slice(0, 180),
          status: hasErr ? "error" : "done",
        };
        useAppStore.getState().updateMessage(assistantMsgId, {
          tools: [...allToolLogs],
        });

        historyMsgs.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: resultStr,
        });
      }

      historyMsgs[0] = { role: "system", content: buildSystemPrompt() };
    }
  } catch (e) {
    useAppStore.getState().updateMessage(assistantMsgId, {
      content: combinedText,
      tools: allToolLogs,
      isStreaming: false,
      error: String(e),
    });
  } finally {
    useAppStore.getState().setAgentRunning(false, null);
    useAppStore.getState().updateMessage(assistantMsgId, { isStreaming: false });
  }
}

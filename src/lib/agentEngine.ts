import { useAppStore } from "../store/useAppStore";
import { cloneStyleProfile } from "../presets/stylePresets";
import { autoFixLintIssues, lintDocument } from "./docLinter";
import {
  computeHeadingDisplay,
  computeHeadingNumbers,
  diffHeadingNumbers,
  findReferencesToChangedNumbers,
} from "./headingNumbering";
import {
  buildVirtualOutlineFromAst,
  computeOdXmlRevision,
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  readOdXmlSlice,
  readOdXmlSliceFromAst,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "./odXmlCodec";
import {
  checkInstalledFonts,
  extractDocxText,
  extractOdText,
  extractPdfText,
  inspectDocxParagraphs,
  isTauriRuntime,
  openExternalUrl,
  patchDocx,
  piSendCommand,
  piStartSidecar,
  readTextFile,
  searchWorkspace,
  subscribePiAgentEvent,
  subscribePiSidecarExit,
  subscribePiToolRequest,
} from "./tauriBridge";
import {
  completeLegacyBuiltinMigration,
  DEFAULT_PROVIDER_CONFIG,
  getCatalogModelsForMode,
  isLegacyProviderMigrationPending,
  isModelApiProtocol,
  isProviderConfigReady,
  STORAGE_PROVIDER_KEY,
  validateProviderExecution,
} from "./providerUtils";
import type {
  AgentMessage,
  AuthPromptUi,
  ModelApiProtocol,
  PiSidecarExitEvent,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  RestoredUiMessage,
  SessionSummary,
  ThinkingLevel,
  ToolExecutionLog,
} from "../types/agent";
import type {
  DocBlock,
  DocxPatchOperation,
  FontCheckResult,
} from "../types/document";
import type { HeadingNumbering, StyleProfile } from "../types/style";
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
        "【首选】获取当前 .od/语义文档的虚拟章节大纲（含每节 sectionId、计算后的 displayNumber、标题、起止行号、块数、字数）、总行数、文档版本号 docRevision、内嵌图片资产文件名清单，以及绑定模板名称、类别与多级标题自动编号状态（numberingEnabled 等）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "od_read",
      description:
        "【首选】按虚拟章节 ID（sectionId）或 1-based 行号区间（startLine/endLine）读取当前文档的干净受限 XHTML 语义源码切片（无 id、自动编号开启时无 <num>），返回带标准纯行号栏的内容、节级 revision 与整篇 docRevision。",
      parameters: {
        type: "object",
        properties: {
          sectionId: {
            type: "string",
            description:
              "章节或区块 ID（来自 od_tree，如 s1 / __preamble__；省略则按行号或全文读取）",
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
      name: "od_search",
      description:
        "【首选】在当前打开文档的内存 AST（含未保存修改与待审阅 Diff）中按关键字或正则检索（同时检索计算后的标题 displayNumber + text 与正文/列表/表格/引用/代码块/图注纯文本），返回命中的行号 line、所属 sectionId、sectionTitle 与上下文 snippet，可直接衔接 od_read / od_edit。",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "搜索关键词或正则表达式",
          },
          regex: {
            type: "boolean",
            description: "是否将 query 视为正则表达式（可选，默认 false）",
          },
          caseSensitive: {
            type: "boolean",
            description: "是否区分大小写（可选，默认 false）",
          },
          maxResults: {
            type: "number",
            description: "最大返回命中条数（可选，默认 30，上限 100）",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "od_edit",
      description:
        "【首选】基于同一份当前文档快照执行单处或批量原子编辑（MultiEdit）。每项 edit 可用唯一匹配的 oldText 定位，或用 startLine/endLine 行号定位（使用行号时必须在顶层提供 expectedRevision）。所有 edit 基于同一原始快照匹配且区间互不重叠，任一项失败整批拒绝。newText 严禁写 id 与 style/font/size/class 等细节样式属性；自动编号开启时标题无需手写编号。提交至画布可视 Diff 审阅。禁止用于外部只读 .docx/.pdf 及纯文本 .json。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次修改的简短中文摘要" },
          edits: {
            type: "array",
            description:
              "基于同一份原始快照的原子编辑列表（支持 1 至多项互不重叠替换）",
            items: {
              type: "object",
              properties: {
                oldText: {
                  type: "string",
                  description:
                    "待替换的原始 XML 片段（不含行号前缀，必须在目标节或全文中唯一匹配；可与 startLine/endLine 配合校验）",
                },
                startLine: {
                  type: "number",
                  description:
                    "1-based 起始行号（含；使用行号定位时必须同时在顶层传入 expectedRevision）",
                },
                endLine: {
                  type: "number",
                  description: "1-based 结束行号（含，可选，省略时默认等于 startLine）",
                },
                newText: {
                  type: "string",
                  description:
                    "替换后的新受限 XHTML 语义片段（严禁写 id 与 style/font/size/class 等细节样式属性；删除内容可传空字符串）",
                },
              },
              required: ["newText"],
            },
          },
          sectionId: {
            type: "string",
            description:
              "可选，限定在指定章节 ID 内定位与替换（配合节级 expectedRevision 避免跨节冲突）",
          },
          expectedRevision: {
            type: "string",
            description:
              "od_read 返回的乐观锁 revision（传 sectionId 时传节级 revision，否则传 docRevision；任一 edit 使用 startLine/endLine 时必填）",
          },
        },
        required: ["summary", "edits"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "od_write",
      description:
        "【首选】用于整篇起草文档（省略 sectionId，写入完整 <od-doc version=\"1\">...</od-doc>）或整章重写指定章节（传入 sectionId；若原节首块为标题，请以同级标题开头，否则自动保留原标题行）。严禁编写 id 与 style/font/size 等细节样式属性，启用自动编号时标题无需手写编号。提交至画布可视 Diff 审阅。禁止用于外部只读 .docx/.pdf 及纯文本 .json。",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "本次起草或整章重写的简短中文摘要" },
          xml: {
            type: "string",
            description:
              "受限 XHTML 语义源码（整篇起草传完整 <od-doc version=\"1\">...</od-doc>；指定 sectionId 时若原节以标题开头请以同级标题开头，否则自动保留原标题行；严禁写 id 与 style/font/size 等细节样式属性）",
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
      name: "list_workspace_files",
      description:
        "列出当前本地工作区中的全部支持文件（.od / .docx / .md / .txt / .json / .pdf）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "read_workspace_file",
      description:
        "读取工作区中指定文件的内容（自动解析 .od / .docx / .md / .txt / .json / .pdf 可读文本），支持 offset/limit 分段读取大文件。",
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
        "在本地工作区的全部文档文件（.od / .docx / .md / .txt / .json / .pdf）中全文检索关键词，返回命中行号与上下文片段。",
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

function isPlainJsonActive(): boolean {
  const { activeFileKind, activeFileName } = useAppStore.getState();
  return (
    activeFileKind === "txt" &&
    Boolean(activeFileName?.toLowerCase().endsWith(".json"))
  );
}

function checkEditableDocumentOwnership(): string | null {
  const { activeFileKind, activeFileName, activeFilePath } = useAppStore.getState();
  const pathHint = activeFilePath ? `（路径: ${activeFilePath}）` : "";
  if (activeFileKind === "docx") {
    return `当前打开的「${activeFileName}」${pathHint}是外部只读 .docx 文件，严禁通过 od_tree / od_read / od_search / od_edit / od_write 读取或改写其内容。如需查看或无损修订原 .docx，请调用 inspect_docx_structure + patch_existing_docx（或 read_workspace_file）；如需使用 OneDoc 模板深度重编，请提示用户先在界面中将其转换为 .od 文档。`;
  }
  if (activeFileKind === "pdf") {
    return `当前打开的「${activeFileName}」${pathHint}是只读 .pdf 文件，不支持通过 od_* 工具读取或编辑改写；请调用 read_workspace_file 读取其提取文本，或提示用户先在界面中将其导入为 .od 文档。`;
  }
  if (isPlainJsonActive()) {
    return `当前打开的「${activeFileName}」${pathHint}是普通 .json 纯文本文件（非 .od 语义文档），应使用 read_workspace_file 直接阅读并向用户说明，不能按 .od XML 读取、检索或改写。`;
  }
  return null;
}

/**
 * Collect the complete set of baseline block IDs (including all blocks in
 * `document.blocks`, any active `pendingDiff.baseBlocks`, and `pendingDiff.proposedBlocks`)
 * so `odXmlToBlocks` never recycles a deleted block's ID and confuses `docDiff`.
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

interface CanonicalOdXmlState {
  xml: string;
  lineMap: Map<string, [number, number]>;
  blocks: DocBlock[];
  corruptError: string | null;
}

function getCanonicalCurrentOdXml(): CanonicalOdXmlState {
  const state = useAppStore.getState();
  const activeStyle = state.getActiveStyle();
  const blocks = getWorkingDocumentBlocks();
  if (state.odCorruptError && !state.pendingDiff) {
    return {
      xml: state.odDocXml,
      lineMap: new Map(),
      blocks,
      corruptError: state.odCorruptError,
    };
  }
  const { xml, lineMap } = serializeBlocksWithLineMap(blocks, {
    profile: activeStyle,
  });
  return { xml, lineMap, blocks, corruptError: null };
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

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

function computeLineOffsets(normXml: string): {
  lines: string[];
  lineStartOffsets: number[];
  lineEndOffsets: number[];
} {
  const lines = normXml.split("\n");
  const lineStartOffsets: number[] = [];
  const lineEndOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStartOffsets.push(offset);
    lineEndOffsets.push(offset + line.length);
    offset += line.length + 1;
  }
  return { lines, lineStartOffsets, lineEndOffsets };
}

function extractSearchSnippet(
  text: string,
  matchStart: number,
  matchLength: number,
  maxLen = 120
): string {
  const clean = text.replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  const approxIdx = Math.max(0, Math.min(clean.length - 1, matchStart));
  const halfBefore = 40;
  const start = Math.max(0, approxIdx - halfBefore);
  const end = Math.min(clean.length, start + Math.max(maxLen, matchLength + 20));
  const prefix = start > 0 ? "..." : "";
  const suffix = end < clean.length ? "..." : "";
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

interface DocumentSearchHit {
  line: number;
  sectionId: string | null;
  sectionTitle: string | null;
  snippet: string;
}

function searchCurrentDocument(params: {
  xml: string;
  blocks: DocBlock[];
  lineMap: Map<string, [number, number]>;
  numbering: HeadingNumbering;
  corruptError: string | null;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  maxResults: number;
}): { hits: DocumentSearchHit[]; truncated: boolean; error?: string } {
  const {
    xml,
    blocks,
    lineMap,
    numbering,
    corruptError,
    query,
    regex,
    caseSensitive,
    maxResults,
  } = params;

  let matcherRe: RegExp | null = null;
  const needle = caseSensitive ? query : query.toLowerCase();
  if (regex) {
    try {
      matcherRe = new RegExp(query, caseSensitive ? "" : "i");
    } catch (e) {
      return {
        hits: [],
        truncated: false,
        error: `正则表达式语法错误: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }

  const findMatch = (
    text: string
  ): { index: number; length: number } | null => {
    if (!text) return null;
    if (matcherRe) {
      const m = text.match(matcherRe);
      if (!m || m.index === undefined) return null;
      return { index: m.index, length: m[0].length };
    }
    const hay = caseSensitive ? text : text.toLowerCase();
    const idx = hay.indexOf(needle);
    return idx === -1 ? null : { index: idx, length: needle.length };
  };

  const hits: DocumentSearchHit[] = [];
  let truncated = false;

  const pushHit = (
    line: number,
    sectionId: string | null,
    sectionTitle: string | null,
    text: string,
    match: { index: number; length: number }
  ): boolean => {
    if (hits.length >= maxResults) {
      truncated = true;
      return false;
    }
    hits.push({
      line,
      sectionId,
      sectionTitle,
      snippet: extractSearchSnippet(text, match.index, match.length),
    });
    return true;
  };

  if (corruptError) {
    const rawLines = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    for (let i = 0; i < rawLines.length; i++) {
      const m = findMatch(rawLines[i]);
      if (m && !pushHit(i + 1, null, null, rawLines[i], m)) break;
    }
    return { hits, truncated };
  }

  const outline = buildVirtualOutlineFromAst(blocks, lineMap, numbering);
  const sectionById = new Map(outline.map((s) => [s.sectionId, s]));
  const headingDisplay = numbering.enabled
    ? computeHeadingDisplay(blocks, numbering)
    : null;

  const preambleSection = sectionById.get("__preamble__");
  let currentSectionId: string | null = preambleSection ? "__preamble__" : null;
  let currentSectionTitle: string | null = preambleSection?.displayTitle ?? null;

  for (const block of blocks) {
    if (block.type === "heading") {
      const sec = sectionById.get(block.id);
      if (sec) {
        currentSectionId = sec.sectionId;
        currentSectionTitle = sec.displayTitle;
      } else {
        const disp = headingDisplay?.get(block.id);
        const prefix = numbering.enabled ? disp?.prefix ?? "" : block.numPrefix ?? "";
        const cleanText = numbering.enabled ? disp?.text ?? block.text : block.text;
        currentSectionId = block.id;
        currentSectionTitle = `${prefix}${cleanText}`;
      }
    }

    const startLine = lineMap.get(block.id)?.[0] ?? 1;

    switch (block.type) {
      case "title":
      case "subtitle": {
        const m = findMatch(block.text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, block.text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "heading": {
        const disp = headingDisplay?.get(block.id);
        const displayNumber = numbering.enabled
          ? disp?.prefix ?? ""
          : block.numPrefix ?? "";
        const cleanText = numbering.enabled
          ? disp?.text ?? block.text
          : block.text;
        const searchable = `${displayNumber}${cleanText}`;
        const m = findMatch(searchable);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, searchable, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "paragraph": {
        const text = block.runs.map((r) => r.text).join("");
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "list": {
        for (let idx = 0; idx < block.items.length; idx++) {
          const itemText = block.items[idx].map((r) => r.text).join("");
          const m = findMatch(itemText);
          if (
            m &&
            !pushHit(
              startLine + 1 + idx,
              currentSectionId,
              currentSectionTitle,
              itemText,
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "quote": {
        const text = block.title ? `${block.title}: ${block.text}` : block.text;
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "code_block": {
        const codeLines = block.code.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        for (let k = 0; k < codeLines.length; k++) {
          const m = findMatch(codeLines[k]);
          if (
            m &&
            !pushHit(
              startLine + k,
              currentSectionId,
              currentSectionTitle,
              codeLines[k],
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "table": {
        let rowOffset = 1;
        if (block.caption !== undefined && block.caption !== "") {
          const m = findMatch(block.caption);
          if (
            m &&
            !pushHit(
              startLine + rowOffset,
              currentSectionId,
              currentSectionTitle,
              block.caption,
              m
            )
          ) {
            return { hits, truncated };
          }
          rowOffset += 1;
        }
        if (block.headers.length > 0) {
          const headerLineText = block.headers.join(" | ");
          const m = findMatch(headerLineText);
          if (
            m &&
            !pushHit(
              startLine + rowOffset + 1,
              currentSectionId,
              currentSectionTitle,
              headerLineText,
              m
            )
          ) {
            return { hits, truncated };
          }
          rowOffset += 3;
        }
        rowOffset += 1; // <tbody>
        for (let r = 0; r < block.rows.length; r++) {
          const rowText = block.rows[r].join(" | ");
          const m = findMatch(rowText);
          if (
            m &&
            !pushHit(
              startLine + rowOffset + r,
              currentSectionId,
              currentSectionTitle,
              rowText,
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "image": {
        const text = [block.caption, block.alt, block.src]
          .filter(Boolean)
          .join(" | ");
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "toc": {
        const text = block.title ?? "目 录";
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "section_break": {
        const text = block.label ?? "";
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "divider":
      case "page_break":
        break;
    }
  }

  return { hits, truncated };
}

interface RawBatchEditInput {
  oldText?: unknown;
  startLine?: unknown;
  endLine?: unknown;
  newText?: unknown;
}

interface ResolvedBatchEdit {
  index: number;
  start: number;
  end: number;
  newText: string;
  lineSpan?: [number, number];
}

interface BatchEditValidationError {
  index: number;
  itemNumber: number;
  reason: string;
}

function buildChangedReferenceSummary(
  prevBlocks: DocBlock[],
  nextBlocks: DocBlock[],
  numbering: HeadingNumbering
): {
  headingNumberChanges: number;
  staleReferences: {
    blockId: string;
    referenceText: string;
    headingText: string;
    oldPrefix: string;
    newPrefix: string;
    message: string;
    suggestion: string;
  }[];
} {
  if (!numbering.enabled) {
    return { headingNumberChanges: 0, staleReferences: [] };
  }
  const prevNumbers = computeHeadingNumbers(prevBlocks, numbering);
  const nextNumbers = computeHeadingNumbers(nextBlocks, numbering);
  const changes = diffHeadingNumbers(prevNumbers, nextNumbers, nextBlocks);
  const staleReferences =
    changes.length > 0
      ? findReferencesToChangedNumbers(nextBlocks, prevNumbers, nextNumbers).map(
          (h) => ({
            blockId: h.blockId,
            referenceText: h.referenceText,
            headingText: h.headingText,
            oldPrefix: h.oldPrefix,
            newPrefix: h.newPrefix,
            message: h.message,
            suggestion: h.suggestion,
          })
        )
      : [];
  return { headingNumberChanges: changes.length, staleReferences };
}

function applyAtomicBatchXmlEdits(params: {
  snapshot: CanonicalOdXmlState;
  rawEdits: RawBatchEditInput[];
  sectionId?: string;
  expectedRevision?: string;
  activeStyle: StyleProfile;
  existingIds: Set<string>;
}):
  | {
      ok: true;
      appliedEdits: number;
      proposedBlocks: DocBlock[];
      warnings: unknown[];
      docRevision: string;
      sectionRevision?: string;
      headingNumberChanges: number;
      staleReferences: ReturnType<typeof buildChangedReferenceSummary>["staleReferences"];
    }
  | {
      ok: false;
      error: string;
      failedIndex?: number;
      failedItemNumber?: number;
      errors?: BatchEditValidationError[];
      errorLine?: number;
      conflict?: boolean;
      docRevision: string;
      sectionRevision?: string;
      warnings: unknown[];
    } {
  const { snapshot, rawEdits, sectionId, expectedRevision, activeStyle, existingIds } =
    params;
  const normXml = snapshot.xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const currentDocRevision = computeOdXmlRevision(normXml);
  const { lines, lineStartOffsets, lineEndOffsets } = computeLineOffsets(normXml);
  const totalLines = lines.length;

  let scopeStartLine = 1;
  let scopeEndLine = totalLines;
  let scopeStartChar = 0;
  let scopeEndChar = normXml.length;
  let scopeText = normXml;
  let currentScopeRevision = currentDocRevision;

  if (sectionId) {
    const scopeSlice = snapshot.corruptError
      ? readOdXmlSlice(normXml, { sectionId })
      : readOdXmlSliceFromAst(
          normXml,
          snapshot.blocks,
          snapshot.lineMap,
          { sectionId },
          activeStyle.numbering
        );
    if (scopeSlice.error) {
      return {
        ok: false,
        error: scopeSlice.error,
        docRevision: currentDocRevision,
        warnings: [],
      };
    }
    scopeStartLine = scopeSlice.startLine;
    scopeEndLine = scopeSlice.endLine;
    scopeStartChar = lineStartOffsets[scopeStartLine - 1];
    scopeEndChar = lineEndOffsets[scopeEndLine - 1];
    scopeText = normXml.slice(scopeStartChar, scopeEndChar);
    currentScopeRevision = scopeSlice.revision;
  }

  const hasLineBasedEdit = rawEdits.some(
    (item) =>
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      (item.startLine !== undefined || item.endLine !== undefined)
  );
  if (hasLineBasedEdit && !expectedRevision) {
    return {
      ok: false,
      error:
        "edits 中包含按行号定位（startLine/endLine）的编辑项，必须在顶层传入 expectedRevision（来自 od_read 的节级 revision 或整篇 docRevision）以防行号漂移误改",
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
    };
  }

  if (expectedRevision && expectedRevision !== currentScopeRevision) {
    return {
      ok: false,
      conflict: true,
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
      error: sectionId
        ? `章节 "${sectionId}" 内容已变更（节级乐观锁拒绝）：期望版本 ${expectedRevision}，当前节版本 ${currentScopeRevision}，请重新读取该节后再编辑`
        : `文档版本已变更（乐观锁拒绝）：期望版本 ${expectedRevision}，当前版本 ${currentDocRevision}，请重新读取后再编辑`,
    };
  }

  const resolved: ResolvedBatchEdit[] = [];
  const itemErrors: BatchEditValidationError[] = [];

  for (let i = 0; i < rawEdits.length; i++) {
    const item = rawEdits[i];
    const itemNumber = i + 1;
    const fail = (reason: string) => {
      itemErrors.push({ index: i, itemNumber, reason });
    };

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail("必须为包含 newText 与定位条件的编辑对象");
      continue;
    }
    if (typeof item.newText !== "string") {
      fail("缺少合法的字符串字段 newText（删除内容请传空字符串 \"\"）");
      continue;
    }
    if (item.oldText !== undefined && typeof item.oldText !== "string") {
      fail("oldText 必须为字符串");
      continue;
    }

    const normNewText = item.newText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const hasStartLine = item.startLine !== undefined;
    const hasEndLine = item.endLine !== undefined;
    const hasOldText = typeof item.oldText === "string" && item.oldText.length > 0;

    if (!hasStartLine && hasEndLine) {
      fail("提供了 endLine 但缺少 startLine");
      continue;
    }
    if (!hasStartLine && !hasOldText) {
      fail(
        item.oldText === ""
          ? "oldText 不能为空（若需按行替换请提供 startLine/endLine）"
          : "缺少定位条件，必须提供 oldText 或 startLine/endLine"
      );
      continue;
    }

    if (hasStartLine) {
      const sLine = Number(item.startLine);
      const eLine = hasEndLine ? Number(item.endLine) : sLine;
      if (!Number.isInteger(sLine) || !Number.isInteger(eLine)) {
        fail("startLine 与 endLine 必须为正整数行号");
        continue;
      }
      if (sLine < 1 || sLine > eLine) {
        fail(`无效行号区间 ${sLine}..${eLine}（要求 1 <= startLine <= endLine）`);
        continue;
      }
      if (sLine < scopeStartLine || eLine > scopeEndLine) {
        fail(
          sectionId
            ? `行号区间 ${sLine}-${eLine} 超出章节 "${sectionId}" 范围（第 ${scopeStartLine}-${scopeEndLine} 行）`
            : `行号区间 ${sLine}-${eLine} 超出文档有效范围（第 1-${totalLines} 行）`
        );
        continue;
      }

      let spanStart = lineStartOffsets[sLine - 1];
      let spanEnd = lineEndOffsets[eLine - 1];
      let lineSpan: [number, number] | undefined = [sLine, eLine];

      if (hasOldText) {
        const normOld = (item.oldText as string)
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
        const lineSlice = normXml.slice(spanStart, spanEnd);
        const hits = countOccurrences(lineSlice, normOld);
        if (hits === 0) {
          fail(`在第 ${sLine}-${eLine} 行切片中未找到匹配的 oldText`);
          continue;
        }
        if (hits > 1) {
          fail(
            `oldText 在第 ${sLine}-${eLine} 行切片中命中了 ${hits} 处（不唯一），请扩大上下文`
          );
          continue;
        }
        const localIdx = lineSlice.indexOf(normOld);
        spanStart += localIdx;
        spanEnd = spanStart + normOld.length;
        lineSpan = undefined;
      }

      resolved.push({
        index: i,
        start: spanStart,
        end: spanEnd,
        newText: normNewText,
        ...(lineSpan ? { lineSpan } : {}),
      });
    } else {
      const normOld = (item.oldText as string)
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      const hits = countOccurrences(scopeText, normOld);
      if (hits === 0) {
        fail(
          sectionId
            ? `在章节 "${sectionId}"（第 ${scopeStartLine}-${scopeEndLine} 行）中未找到匹配的 oldText`
            : "未在当前文档 XML 中找到匹配的 oldText"
        );
        continue;
      }
      if (hits > 1) {
        fail(
          `oldText 在${
            sectionId ? `章节 "${sectionId}"` : "当前文档"
          }中命中了 ${hits} 处（不唯一），请扩大上下文或改用行号/sectionId`
        );
        continue;
      }
      const localIdx = scopeText.indexOf(normOld);
      const spanStart = scopeStartChar + localIdx;
      resolved.push({
        index: i,
        start: spanStart,
        end: spanStart + normOld.length,
        newText: normNewText,
      });
    }
  }

  if (itemErrors.length > 0) {
    const first = itemErrors[0];
    const summaryLines = itemErrors
      .map((e) => `第 ${e.itemNumber} 条（index=${e.index}）：${e.reason}`)
      .join("；");
    return {
      ok: false,
      error: `批量编辑校验失败，整批已拒绝：${summaryLines}`,
      failedIndex: first.index,
      failedItemNumber: first.itemNumber,
      errors: itemErrors,
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
    };
  }

  // Verify all matched spans are pairwise non-overlapping
  const asc = [...resolved].sort(
    (a, b) => a.start - b.start || a.end - b.end || a.index - b.index
  );
  for (let k = 0; k < asc.length - 1; k++) {
    const a = asc[k];
    const b = asc[k + 1];
    const charOverlap =
      b.start < a.end ||
      (a.start === b.start && (a.start === a.end || b.start === b.end));
    const lineOverlap =
      Boolean(a.lineSpan && b.lineSpan) && b.lineSpan![0] <= a.lineSpan![1];
    if (charOverlap || lineOverlap) {
      return {
        ok: false,
        error: `批量编辑区间重叠，整批已拒绝：第 ${b.index + 1} 条（index=${
          b.index
        }）与第 ${a.index + 1} 条（index=${a.index}）命中了重叠区域`,
        failedIndex: b.index,
        failedItemNumber: b.index + 1,
        docRevision: currentDocRevision,
        ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
        warnings: [],
      };
    }
  }

  // Apply replacements from back to front on the single snapshot
  let candidateXml = normXml;
  for (const op of [...resolved].sort((a, b) => b.start - a.start)) {
    candidateXml =
      candidateXml.slice(0, op.start) +
      op.newText +
      candidateXml.slice(op.end);
  }

  const parsed = odXmlToBlocks(candidateXml, {
    numbering: activeStyle.numbering,
    profile: activeStyle,
    allowGenericSafe: true,
    existingIds,
  });
  if (parsed.error) {
    return {
      ok: false,
      error: parsed.error,
      ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: parsed.warnings,
    };
  }

  const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
    migrateLegacyNum: true,
  });
  const proposedBlocks = reconcileBlockIds(snapshot.blocks, normalized.blocks);
  const { headingNumberChanges, staleReferences } = buildChangedReferenceSummary(
    snapshot.blocks,
    proposedBlocks,
    activeStyle.numbering
  );

  const finalSerialized = serializeBlocksWithLineMap(proposedBlocks, {
    profile: activeStyle,
  });
  const finalDocRevision = computeOdXmlRevision(finalSerialized.xml);
  let finalSectionRevision: string | undefined;
  if (sectionId) {
    const updatedSlice = readOdXmlSliceFromAst(
      finalSerialized.xml,
      proposedBlocks,
      finalSerialized.lineMap,
      { sectionId },
      activeStyle.numbering
    );
    if (!updatedSlice.error) {
      finalSectionRevision = updatedSlice.revision;
    }
  }

  return {
    ok: true,
    appliedEdits: resolved.length,
    proposedBlocks,
    warnings: parsed.warnings,
    docRevision: finalDocRevision,
    ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
    headingNumberChanges,
    staleReferences,
  };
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

interface ToolExecutionOutcome {
  result: string;
  isError: boolean;
}

function toolOk(payload: unknown): ToolExecutionOutcome {
  return { result: JSON.stringify(payload), isError: false };
}

function toolErr(payload: unknown): ToolExecutionOutcome {
  return { result: JSON.stringify(payload), isError: true };
}

async function executeTool(
  name: string,
  argsRaw: string
): Promise<ToolExecutionOutcome> {
  const store = useAppStore.getState();
  let args: Record<string, unknown> = {};
  try {
    args = argsRaw.trim() ? JSON.parse(argsRaw) : {};
  } catch {
    return toolErr({ error: "工具参数 JSON 解析失败" });
  }

  switch (name) {
    case "od_tree": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
      const snapshot = getCanonicalCurrentOdXml();
      const activeStyle = store.getActiveStyle();
      const docRevision = computeOdXmlRevision(snapshot.xml);
      const totalLines = snapshot.xml ? snapshot.xml.split("\n").length : 0;
      const sections = snapshot.corruptError
        ? []
        : buildVirtualOutlineFromAst(
            snapshot.blocks,
            snapshot.lineMap,
            activeStyle.numbering
          ).map((s) => ({
            sectionId: s.sectionId,
            level: s.level,
            displayNumber: s.displayNumber,
            title: s.title,
            displayTitle: s.displayTitle,
            startLine: s.startLine,
            endLine: s.endLine,
            blockCount: s.blockCount,
            charCount: s.charCount,
          }));
      // Asset filenames ONLY — NEVER expose base64 data URIs!
      const assets = Object.keys(store.odAssets).sort();
      // Slim template metadata ONLY — NEVER dump font/size/margin/color noise!
      const template = {
        id: activeStyle.id,
        name: activeStyle.name,
        category: activeStyle.category,
        numberingEnabled: activeStyle.numbering.enabled,
        numbering: {
          enabled: activeStyle.numbering.enabled,
          ...(activeStyle.numbering.schemeId
            ? { schemeId: activeStyle.numbering.schemeId }
            : {}),
          ...(activeStyle.numbering.suffix
            ? { suffix: activeStyle.numbering.suffix }
            : {}),
          h1Pattern: activeStyle.numbering.h1Pattern,
          h2Pattern: activeStyle.numbering.h2Pattern,
          h3Pattern: activeStyle.numbering.h3Pattern,
          h4Pattern: activeStyle.numbering.h4Pattern,
        },
      };
      return toolOk({
        title: store.document.title,
        fileName: store.activeFileName,
        fileKind: store.activeFileKind,
        docRevision,
        totalLines,
        blockCount: snapshot.blocks.length,
        hasPendingDiff: Boolean(store.pendingDiff),
        numberingEnabled: activeStyle.numbering.enabled,
        sections,
        assets,
        template,
        ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
      });
    }

    case "od_read": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
      const snapshot = getCanonicalCurrentOdXml();
      const activeStyle = store.getActiveStyle();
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

      const slice = readOdXmlSliceFromAst(
        snapshot.xml,
        snapshot.blocks,
        snapshot.lineMap,
        { sectionId, startLine, endLine },
        activeStyle.numbering
      );
      if (slice.error) {
        return toolErr({
          error: slice.error,
          totalLines: slice.totalLines,
          docRevision: slice.docRevision,
        });
      }

      return toolOk({
        sectionId: sectionId ?? null,
        startLine: slice.startLine,
        endLine: slice.endLine,
        totalLines: slice.totalLines,
        revision: slice.revision,
        docRevision: slice.docRevision,
        content: formatNumberedXml(slice.content, slice.startLine),
        ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
      });
    }

    case "od_search": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
      const query =
        typeof args.query === "string" ? args.query : String(args.query ?? "");
      if (!query.trim()) {
        return toolErr({ error: "搜索关键词 query 不能为空" });
      }
      const snapshot = getCanonicalCurrentOdXml();
      const activeStyle = store.getActiveStyle();
      const useRegex = Boolean(args.regex);
      const caseSensitive = Boolean(args.caseSensitive);
      const maxRaw =
        args.maxResults !== undefined && Number.isFinite(Number(args.maxResults))
          ? Math.floor(Number(args.maxResults))
          : 30;
      const maxResults = Math.min(100, Math.max(1, maxRaw));

      const searchRes = searchCurrentDocument({
        xml: snapshot.xml,
        blocks: snapshot.blocks,
        lineMap: snapshot.lineMap,
        numbering: activeStyle.numbering,
        corruptError: snapshot.corruptError,
        query,
        regex: useRegex,
        caseSensitive,
        maxResults,
      });
      if (searchRes.error) {
        return toolErr({ error: searchRes.error });
      }

      const normXml = snapshot.xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      return toolOk({
        query,
        regex: useRegex,
        caseSensitive,
        totalHits: searchRes.hits.length,
        truncated: searchRes.truncated,
        totalLines: normXml ? normXml.split("\n").length : 0,
        docRevision: computeOdXmlRevision(normXml),
        hits: searchRes.hits,
        ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
      });
    }

    case "od_edit": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
      let rawEdits: RawBatchEditInput[];
      if (Array.isArray(args.edits)) {
        if (args.edits.length === 0) {
          return toolErr({
            ok: false,
            error: "edits 数组不能为空，请至少提供 1 条编辑操作",
          });
        }
        rawEdits = args.edits as RawBatchEditInput[];
      } else if (
        args.edits === undefined &&
        (args.oldText !== undefined || args.newText !== undefined)
      ) {
        // Silent fallback compatibility for legacy top-level oldText/newText calls
        rawEdits = [{ oldText: args.oldText, newText: args.newText ?? "" }];
      } else {
        return toolErr({
          ok: false,
          error:
            "缺少 edits 参数，请提供 edits: [{ oldText?, startLine?, endLine?, newText }] 数组",
        });
      }

      const snapshot = getCanonicalCurrentOdXml();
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

      const batchRes = applyAtomicBatchXmlEdits({
        snapshot,
        rawEdits,
        sectionId,
        expectedRevision,
        activeStyle,
        existingIds,
      });

      if (!batchRes.ok) {
        return toolErr(batchRes);
      }

      const titleBlock = batchRes.proposedBlocks.find((b) => b.type === "title");
      const newTitle =
        titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
          ? titleBlock.text
          : undefined;
      const summary = String(args.summary ?? "局部编辑文档 XML");
      store.applyAgentProposal(summary, batchRes.proposedBlocks, newTitle);

      return toolOk({
        ok: true,
        appliedEdits: batchRes.appliedEdits,
        blockCount: batchRes.proposedBlocks.length,
        docRevision: batchRes.docRevision,
        ...(batchRes.sectionRevision
          ? { sectionRevision: batchRes.sectionRevision }
          : {}),
        warnings: batchRes.warnings,
        ...(batchRes.headingNumberChanges > 0
          ? { headingNumberChanges: batchRes.headingNumberChanges }
          : {}),
        ...(batchRes.staleReferences.length > 0
          ? { staleReferences: batchRes.staleReferences }
          : {}),
        note: "已提交至画布可视化 Diff 审阅区（若原文档为空已自动生效）",
      });
    }

    case "od_write": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
      const rawXml = String(args.xml ?? "").trim();
      if (!rawXml) {
        return toolErr({ error: "xml 内容不能为空" });
      }
      const snapshot = getCanonicalCurrentOdXml();
      const normCurrentXml = snapshot.xml
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      const currentDocRevision = computeOdXmlRevision(normCurrentXml);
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
        const slice = snapshot.corruptError
          ? readOdXmlSlice(normCurrentXml, { sectionId })
          : readOdXmlSliceFromAst(
              normCurrentXml,
              snapshot.blocks,
              snapshot.lineMap,
              { sectionId },
              activeStyle.numbering
            );
        if (slice.error) {
          return toolErr({
            ok: false,
            error: slice.error,
            docRevision: slice.docRevision,
          });
        }
        if (expectedRevision && expectedRevision !== slice.revision) {
          return toolErr({
            ok: false,
            conflict: true,
            docRevision: currentDocRevision,
            sectionRevision: slice.revision,
            error: `章节 "${sectionId}" 内容已变更（节级乐观锁拒绝）：期望版本 ${expectedRevision}，当前节版本 ${slice.revision}，请重新读取该节后再编辑`,
          });
        }

        let replacementBody = unwrapOdDocBodyIfPresent(rawXml);
        const extraWarnings: { kind: string; blockId?: string; message: string }[] = [];

        // Preserve section heading if target section begins with a heading block
        // and the incoming replacement does not begin with a same-level heading.
        const targetHeadingBlock =
          sectionId !== "__preamble__"
            ? snapshot.blocks.find((b) => b.id === sectionId && b.type === "heading")
            : undefined;
        if (targetHeadingBlock && targetHeadingBlock.type === "heading") {
          const origHeadingMatch = slice.content.match(
            /^[ \t]*<h([1-4])\b[^>]*>[\s\S]*?<\/h\1>/i
          );
          if (origHeadingMatch) {
            const probeXml = `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${replacementBody}\n</od-doc>\n`;
            const probeParsed = odXmlToBlocks(probeXml, {
              numbering: activeStyle.numbering,
              profile: activeStyle,
              allowGenericSafe: true,
              existingIds,
            });
            if (!probeParsed.error) {
              const firstBlock = probeParsed.blocks[0];
              const keepsSameLevelHeading =
                firstBlock?.type === "heading" &&
                firstBlock.level === targetHeadingBlock.level;
              if (!keepsSameLevelHeading) {
                replacementBody = `${origHeadingMatch[0]}\n${replacementBody}`;
                extraWarnings.push({
                  kind: "preserved-section-heading",
                  blockId: sectionId,
                  message: `od_write 重写章节 "${sectionId}" 时首块未包含同级标题（<h${targetHeadingBlock.level}>），已自动保留原标题行以防误删`,
                });
              }
            }
          }
        }

        const lines = normCurrentXml.split("\n");
        const beforeLines = lines.slice(0, slice.startLine - 1);
        const afterLines = lines.slice(slice.endLine);
        const candidateXml = [...beforeLines, replacementBody, ...afterLines].join("\n");

        const parsed = odXmlToBlocks(candidateXml, {
          numbering: activeStyle.numbering,
          profile: activeStyle,
          allowGenericSafe: true,
          existingIds,
        });
        if (parsed.error) {
          return toolErr({
            ok: false,
            error: parsed.error,
            ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
            docRevision: currentDocRevision,
            sectionRevision: slice.revision,
            warnings: [...extraWarnings, ...parsed.warnings],
          });
        }

        const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
          migrateLegacyNum: true,
        });
        const nextBlocks = [...normalized.blocks];
        if (targetHeadingBlock && targetHeadingBlock.type === "heading") {
          const targetIdx = snapshot.blocks.findIndex((b) => b.id === sectionId);
          const canInheritSectionId =
            targetIdx >= 0 &&
            targetIdx < nextBlocks.length &&
            nextBlocks[targetIdx]?.type === "heading" &&
            nextBlocks[targetIdx].level === targetHeadingBlock.level &&
            nextBlocks
              .slice(0, targetIdx)
              .every((b, idx) => b.type === snapshot.blocks[idx]?.type) &&
            !nextBlocks.some((b, idx) => idx !== targetIdx && b.id === sectionId);
          if (canInheritSectionId) {
            nextBlocks[targetIdx] = { ...nextBlocks[targetIdx], id: sectionId };
          }
        }
        proposedBlocks = reconcileBlockIds(snapshot.blocks, nextBlocks);
        warnings = [...extraWarnings, ...parsed.warnings];
      } else {
        if (expectedRevision && expectedRevision !== currentDocRevision) {
          return toolErr({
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
          profile: activeStyle,
          allowGenericSafe: true,
          existingIds,
        });
        if (parsed.error) {
          return toolErr({
            ok: false,
            error: parsed.error,
            ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
            docRevision: currentDocRevision,
            warnings: parsed.warnings,
          });
        }
        const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
          migrateLegacyNum: true,
        });
        proposedBlocks = reconcileBlockIds(snapshot.blocks, normalized.blocks);
        warnings = parsed.warnings;
      }

      const { headingNumberChanges, staleReferences } = buildChangedReferenceSummary(
        snapshot.blocks,
        proposedBlocks,
        activeStyle.numbering
      );

      const finalSerialized = serializeBlocksWithLineMap(proposedBlocks, {
        profile: activeStyle,
      });
      const finalDocRevision = computeOdXmlRevision(finalSerialized.xml);
      let finalSectionRevision: string | undefined;
      if (sectionId) {
        const updatedSlice = readOdXmlSliceFromAst(
          finalSerialized.xml,
          proposedBlocks,
          finalSerialized.lineMap,
          { sectionId },
          activeStyle.numbering
        );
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

      return toolOk({
        ok: true,
        blockCount: proposedBlocks.length,
        docRevision: finalDocRevision,
        ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
        warnings,
        ...(headingNumberChanges > 0 ? { headingNumberChanges } : {}),
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        note: "已提交至画布可视化 Diff 审阅区（若原文档为空已自动生效）",
      });
    }

    case "inspect_style_profile": {
      const active = store.getActiveStyle();
      const all = store.getAllStyles().map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
      }));
      return toolOk({ activeStyle: active, availableStyles: all });
    }

    case "list_workspace_files": {
      return toolOk({
        workspacePath: store.workspacePath,
        files: flattenTree(store.fileTree),
      });
    }

    case "read_workspace_file": {
      const inputPath = String(args.path ?? "");
      const resolved = resolveWorkspacePath(inputPath);
      if (!isTauriRuntime()) {
        return toolErr({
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
        return toolOk({
          path: resolved,
          totalLength: text.length,
          offset,
          limit,
          content,
          hasMore,
          truncated: hasMore,
        });
      } catch (e) {
        return toolErr({ error: String(e) });
      }
    }

    case "search_workspace": {
      const query = String(args.query ?? "").trim();
      if (!query) {
        return toolErr({ error: "搜索关键词 query 不能为空" });
      }
      if (!isTauriRuntime()) {
        return toolErr({
          error: "当前处于纯浏览器预览模式，无法搜索本地工作区",
        });
      }
      if (!store.workspacePath) {
        return toolErr({ error: "尚未打开本地工作区目录" });
      }
      try {
        const maxResults =
          args.maxResults !== undefined ? Number(args.maxResults) : 30;
        const hits = await searchWorkspace(store.workspacePath, query, maxResults);
        return toolOk({ query, totalHits: hits.length, hits });
      } catch (e) {
        return toolErr({ error: String(e) });
      }
    }

    case "update_style_profile": {
      if (args.styleId) {
        const target = store
          .getAllStyles()
          .find((s) => s.id === String(args.styleId));
        if (!target) {
          return toolErr({ error: `未找到样式 ID: ${String(args.styleId)}` });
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
          return toolErr({
            error: "文档级样式覆写校验未通过（请检查字号/行距/缩进等参数合法性）",
          });
        }
      }

      const latest = useAppStore.getState();
      return toolOk({
        ok: true,
        activeStyleId: latest.activeStyleId,
        overrideCount: Object.keys(latest.docOverrides).length,
      });
    }

    case "lint_document": {
      const ownershipErr = checkEditableDocumentOwnership();
      if (ownershipErr) {
        return toolErr({ error: ownershipErr });
      }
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
        const fixed = autoFixLintIssues(curDoc, curStyle);
        fixedCount = fixed.fixedCount;
        if (fixedCount > 0) {
          targetDoc = fixed.doc;
          if (curStyle.numbering.enabled) {
            const refSummary = buildChangedReferenceSummary(
              curDoc.blocks,
              targetDoc.blocks,
              curStyle.numbering
            );
            staleReferences = refSummary.staleReferences.map((h) => ({
              blockId: h.blockId,
              referenceText: h.referenceText,
              message: h.message,
            }));
          } else {
            const prevHeadings = new Map<string, Extract<DocBlock, { type: "heading" }>>();
            for (const b of curDoc.blocks) {
              if (b.type === "heading") prevHeadings.set(b.id, b);
            }
            const changes = targetDoc.blocks
              .filter(
                (b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading"
              )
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
              staleReferences = findReferencesToChangedNumbers(
                targetDoc.blocks,
                changes
              ).map((h) => ({
                blockId: h.blockId,
                referenceText: h.referenceText,
                message: h.message,
              }));
            }
          }
          store.updateDocument(targetDoc, true);
        }
      }

      const report = lintDocument(targetDoc, curStyle, { fontChecks });
      useAppStore.setState({ lintReport: report });
      return toolOk({
        ok: true,
        autoFixed: autoFix,
        fixedCount,
        ...(staleReferences.length > 0 ? { staleReferences } : {}),
        report,
      });
    }

    case "inspect_docx_structure": {
      if (!isTauriRuntime()) {
        return toolErr({
          error: "当前处于纯浏览器预览模式，无法解析本地 .docx 文件",
        });
      }
      const inputPath = String(args.path ?? "");
      if (!inputPath.trim()) {
        return toolErr({ error: "缺少 .docx 文件路径 path" });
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
        return toolOk({
          path: resolved,
          totalParagraphs: all.length,
          startIndex,
          paragraphs,
          hasMore: startIndex + paragraphs.length < all.length,
        });
      } catch (e) {
        return toolErr({ error: String(e) });
      }
    }

    case "patch_existing_docx": {
      if (!isTauriRuntime()) {
        return toolErr({
          error: "当前处于纯浏览器预览模式，无法修补本地 .docx 文件",
        });
      }
      const sourceRaw = String(args.sourcePath ?? "");
      if (!sourceRaw.trim()) {
        return toolErr({ error: "缺少源 .docx 文件路径 sourcePath" });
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
        return toolErr({ error: "缺少有效的修补操作 operations" });
      }
      const author = args.author ? String(args.author) : "OneDoc AI";
      try {
        const result = await patchDocx(resolvedSource, resolvedOutput, ops, author);
        await store.refreshFileTree();
        return toolOk({ ok: true, ...result });
      } catch (e) {
        return toolErr({ error: String(e) });
      }
    }

    case "export_docx": {
      const filename = args.filename ? String(args.filename) : undefined;
      const out = await store.exportActiveDocx(filename);
      return out
        ? toolOk({ ok: true, outputPath: out })
        : toolErr({ ok: false, outputPath: null });
    }

    case "export_pdf": {
      const filename = args.filename ? String(args.filename) : undefined;
      const res = await store.exportActivePdf(filename);
      if (!res) {
        return toolErr({ ok: false, message: "用户取消导出或未生成输出路径" });
      }
      return res.ok || res.fallbackPrint ? toolOk(res) : toolErr(res);
    }

    default:
      return toolErr({ error: `未知工具: ${name}` });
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
  const isPlainJson = isPlainJsonActive();

  const numberingRuleDesc = style.numbering.enabled
    ? `已启用自动编号（H1="${style.numbering.h1Pattern || "不参与编号"}", H2="${style.numbering.h2Pattern || "不参与编号"}", H3="${style.numbering.h3Pattern || "不参与编号"}", H4="${style.numbering.h4Pattern || "不参与编号"}"）`
    : "未启用自动编号（自由标题文本，标题按字面原样渲染）";

  const fileNote = isReadOnlyExternal
    ? " 【只读外部文件：严禁使用 od_* 读取或改写】"
    : isPlainJson
    ? " 【纯文本 JSON 文件：请使用 read_workspace_file 直接阅读，禁止按 .od XML 改写】"
    : "";

  return `你是 OneDoc 桌面端专业文档写作与排版 Agent（文档领域的 Cursor）。
核心原则：**内容与样式彻底分离**。你只负责撰写和修改高纯度的受限 XHTML 语义源码（\`doc.xml\`），不要关注排版对齐、字体、字号或颜色等视觉细节（均由绑定模板与确定性编译器统一控制）。

## 当前工作区上下文
- 当前打开文件: ${state.activeFileName} (${state.activeFileKind})${fileNote}
- 当前文档标题: ${doc.title}（共 ${doc.blocks.length} 个区块）
- 绑定模板: ${style.name} (id: ${style.id}, 类别: ${style.category})
- 多级标题编号规范: ${numberingRuleDesc}
  * **自动编号规范**：启用自动编号时，预览、大纲与导出均由样式规则实时自动计算并渲染编号，**不要在标题中手写“一、/（一）/1.1”等编号前缀，也不要写 \`<num>\` 标签**（如直接写 \`<h1>总体目标</h1>\`）。系统会在 \`od_edit\` / \`od_write\` 时自动剥离误写的手写前缀并提示正文过期交叉引用。
  * 《摘要》《目录》《参考文献》《致谢》《附录》等特殊免编号章节请写为 \`<h1 numbered="false">摘要</h1>\`；**若免编号章节（如附录）下的子标题需要保留字面编号文本**（如 \`（一）附表说明\`），请显式加 \`numbered="false"\`（如 \`<h3 numbered="false">（一）附表说明</h3>\`），否则自动编号解析可能按层级模式剥离该前缀。
  * 未启用自动编号时，标题按字面原样展示，可按需自行书写序号。
${selected.length > 0 ? `- 用户在画布上选中的区块 ID: ${selected.join(", ")}（如用户要求“改写/优化选中内容”，请优先调用 \`od_read(sectionId="...")\` 读取对应区块，再用 \`od_edit\` 精确替换）` : ""}
${attached.length > 0 ? `- 用户附加了参考资料文件:\n${attached.map((f) => `  * ${f.name} (path: ${f.path})`).join("\n")}\n请先调用 \`read_workspace_file\` 读取参考内容后再撰稿！` : ""}

## 首选工作流（5 件套：\`od_tree\` / \`od_read\` / \`od_search\` / \`od_edit\` / \`od_write\`）
1. **先看大纲**：调用 \`od_tree\` 获取虚拟章节列表（\`sectionId\`、计算后的 \`displayNumber\`、起止行号、字数）、\`docRevision\`、资产文件名与 \`numberingEnabled\` 状态。
2. **检索与读取**：
   - 大文档检索关键字、计算后章节编号或交叉引用时，调用 \`od_search(query, regex?, caseSensitive?, maxResults?)\`（检索当前内存 AST 含未保存修改与待审阅 Diff，直接返回 \`line\`、\`sectionId\`、\`sectionTitle\` 与 \`snippet\`）；
   - 调用 \`od_read(sectionId=...)\` 或 \`od_read(startLine, endLine)\` 获取带标准纯行号栏的干净 XML 切片与节级 \`revision\`。
3. **精准批量编辑 / 起草**：
   - 局部单处或多处替换用 \`od_edit\`，统一传入 \`edits: [{ oldText?, startLine?, endLine?, newText }]\`（所有编辑项均基于**同一份原始快照**匹配且区间互不重叠，任一项失败整批拒绝；凡使用 \`startLine\`/\`endLine\` 定位必须传 \`expectedRevision\`；建议传 \`sectionId\` 与 \`expectedRevision\`）；
   - 整篇起草或整章重写用 \`od_write\`（整篇省略 \`sectionId\`；整章重写传入 \`sectionId\`，若原节以标题开头请以同级 \`<h1>~<h4>\` 开头，否则自动保留原标题行）。
   - 所有修改均自动经 XML 规范化、运行时 ID 对齐与交叉引用检查后提交至画布可视 Diff 审阅区。

## 受限 XHTML 语义标签白名单（仅允许以下标签与语义属性）
- 根节点: \`<od-doc version="1">...</od-doc>\`
- 文档标题: \`<od-title>标题</od-title>\`、\`<od-subtitle>副标题</od-subtitle>\`
- 多级标题: \`<h1>标题</h1>\`~\`<h4>标题</h4>\`（免编号章节或需保留字面编号的子标题加 \`numbered="false"\`，如 \`<h3 numbered="false">（一）附表说明</h3>\`）
- 正文段落: \`<p>正文含 <b>粗体</b> <i>斜体</i> <u>下划线</u> <code>行内代码</code> <br/></p>\`（仅在极少数需偏离模板如右对齐落款时才写 \`align="right|center|left"\`，默认对齐与缩进由模板统一控制，无需写 \`align\`）
- 列表: \`<ul><li>...</li></ul>\`、\`<ol><li>...</li></ol>\`
- 引用提示框: \`<blockquote data-variant="note|warning|tip" data-title="标题">...</blockquote>\`
- 表格: \`<table data-col-widths="1,2" data-col-aligns="left,center"><caption>表1 ...</caption><thead><tr><th>...</th></tr></thead><tbody><tr><td>...</td></tr></tbody></table>\`
- 代码块: \`<pre data-lang="ts"><code><![CDATA[...]]></code></pre>\`
- 图片: \`<figure data-width-mm="120"><img src="assets/..." alt="说明" /><figcaption>图1 ...</figcaption></figure>\`（默认居中无需写 \`data-align\`，仅偏离时写 \`data-align="left|right"\`；仅引用文档已有 \`assets/...\` 或安全 URL，严禁伪造本地磁盘路径）
- 目录 / 分割线 / 分页 / 分节: \`<od-toc title="目 录" max-level="3" />\`、\`<hr data-style="solid|double_red" />\`、\`<od-page-break />\`、\`<od-section-break break-type="nextPage" orientation="portrait|landscape" ... />\`
- **严格禁令**：
  1. **禁止编写 \`id\` 属性**（区块运行时 ID 由系统自动管理，不得输出 \`id="..."\`）。
  2. **不要关注排版对齐/字体/颜色细节**：严禁在任何标签上写 \`style\`、\`font\`、\`face\`、\`size\`、\`class\`、\`bgcolor\`、\`width\`、\`height\` 等样式属性，不要手写空格缩进，也不要写冗余默认 \`align\` 或黑色颜色标签。

## 文件所有权边界与进阶工具
- **只读与纯文本保护**：外部 \`.docx\`、\`.pdf\` 及纯文本 \`.json\` 文件，严禁使用 \`od_edit\` / \`od_write\` / \`od_tree\` / \`od_read\` / \`od_search\` 按 \`.od\` XML 读取或改写。
  * 当前打开的 \`.json\` 纯文本文件、以及工作区中**未打开**的 \`.txt\`/\`.json\` 参考文件，请使用 \`read_workspace_file\` 阅读（普通 \`.txt\` 文档处于当前打开状态时仍支持 \`od_*\` 读写）。
  * 若需无损修订外部 \`.docx\`：调用 \`inspect_docx_structure\` + \`patch_existing_docx\` 生成独立修订副本（支持 Track Changes 与批注）。
  * 若需用 OneDoc 模板深度重编外部 \`.docx\` / \`.pdf\`：提示用户在界面中先将其转换为 \`.od\` 文档。
- 检索工作区资料（支持 \`.od / .docx / .pdf / .md / .txt / .json\`）：使用 \`list_workspace_files\`、\`search_workspace\`、\`read_workspace_file\`。
- 合规质检与导出：写作完成后可调用 \`lint_document\` 检查标题、残留手写编号与交叉引用；按需使用 \`update_style_profile\`（仅调整当前文档不污染全局模板库）、\`export_docx\`、\`export_pdf\`。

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

let activeBrowserAbortController: AbortController | null = null;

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
              name: "",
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

  // Fallback for browser dev mode (non-Tauri)
  const browserCheck = validateProviderExecution(cfg, {
    isDesktop: false,
    catalog: [],
    migrationPending: isStoredLegacyMigrationPending(),
  });
  if (!browserCheck.ok || !browserCheck.chatCompletionsUrl) {
    throw new Error(
      browserCheck.reason || "浏览器预览模式不支持当前模型配置"
    );
  }
  const endpoint = assertSameOriginRequestUrl(
    browserCheck.chatCompletionsUrl,
    browserCheck.origin
  );

  const abortController = new AbortController();
  activeBrowserAbortController = abortController;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: abortController.signal,
      headers: {
        "Content-Type": "application/json",
        ...(cfg.apiKey.trim() ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (resp.redirected || (resp.status >= 300 && resp.status < 400)) {
      throw new Error("私有端点请求返回重定向，已拒绝跟随以防正文跨源泄漏");
    }

    if (!resp.ok || !resp.body) {
      throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    while (true) {
      if (abortController.signal.aborted || !useAppStore.getState().isAgentRunning) {
        await reader.cancel().catch(() => {});
        return {
          content: accContent,
          toolCalls: Object.values(toolAcc),
          aborted: true,
        };
      }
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
      aborted: abortController.signal.aborted || !useAppStore.getState().isAgentRunning,
    };
  } catch (err) {
    if (
      abortController.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      return {
        content: accContent,
        toolCalls: Object.values(toolAcc),
        aborted: true,
      };
    }
    throw err;
  } finally {
    if (activeBrowserAbortController === abortController) {
      activeBrowserAbortController = null;
    }
  }
}

// =========================================================================
// Pi Agent Sidecar RPC Client (Tauri desktop mode)
// =========================================================================

function assertSameOriginRequestUrl(
  endpoint: string,
  expectedOrigin: string | undefined
): string {
  if (!expectedOrigin || expectedOrigin === "null") {
    throw new Error("私有端点请求缺少已验证的 origin，已中止发送");
  }
  const finalUrl = new URL(endpoint);
  if (finalUrl.origin !== expectedOrigin) {
    throw new Error(
      `私有端点最终请求 origin (${finalUrl.origin}) 偏离已验证 origin (${expectedOrigin})，已中止发送`
    );
  }
  return finalUrl.href;
}

export type RpcCommandOutcome =
  | "rejected"
  | "transport_error"
  | "unknown_disconnected"
  | "unknown_timeout"
  | "unknown_invalid_ack";

export class RpcCommandError extends Error {
  readonly outcome: RpcCommandOutcome;
  readonly command: string;
  readonly requestId: string;
  readonly instanceId: number | null;

  constructor(
    outcome: RpcCommandOutcome,
    command: string,
    requestId: string,
    instanceId: number | null,
    message: string
  ) {
    super(message);
    this.name = "RpcCommandError";
    this.outcome = outcome;
    this.command = command;
    this.requestId = requestId;
    this.instanceId = instanceId;
  }
}

interface ActiveLoginIntent {
  loginId: string;
  generation: number;
  activationVersion: number;
  initialConfigSig: string;
  providerId: string;
  authType: "oauth" | "api_key";
  instanceId: number | null;
}

type ReconcileCategory = "providers" | "state" | "sessions";

interface PendingUnknownDeleteRecord {
  deletedSessionId: string;
  previousActiveSessionId: string | null;
  workspacePath: string | null;
  generation: number;
}

interface ReconcileMetadata {
  pendingDelete?: PendingUnknownDeleteRecord;
}

interface InFlightLoadSessionOp {
  requestId: string;
  sessionId: string;
  generation: number;
  instanceId: number | null;
}

interface ConfigureAckExpectation {
  configRevision: number;
  mode: string;
  provider: string;
  model: string;
}

interface ConfigureAckData {
  mode: string;
  provider: string;
  model: string;
  api: string;
  configRevision: number;
}

interface PromptAckExpectation {
  configRevision: number;
  mode: string;
  model: string;
}

interface PromptAckData {
  started: true;
  configRevision: number;
  sessionId?: string;
  model: string;
  mode: string;
}

interface ListProvidersAckData {
  authFilePath: string;
  providerCount: number;
  catalogRefreshed?: boolean;
  authStoreError?: string;
}

interface DeleteSessionAckData {
  sessionId?: string;
  deleted: true;
  deletedSessionId: string;
  nextActiveSessionId: string | null;
  sessions?: SessionSummary[];
  listRefreshError?: string;
}

interface ResetAckData {
  sessionId: string;
  docKey: string | null;
}

interface LoadSessionAckData {
  sessionId: string;
  docKey: string | null;
}

interface CompactAckData {
  removedCount: number;
  messageCount: number;
}

interface StateConfigSnapshot {
  mode: string;
  provider: string;
  api: string;
  baseUrl: string;
  model: string;
  temperature: number;
  thinkingLevel: string;
  workspacePath?: string | null;
  sessionId?: string;
  docKey?: string | null;
  hasApiKey?: boolean;
}

interface GetStateAckData {
  sessionId: string;
  isStreaming: boolean;
  messageCount: number;
  tools: string[];
  config: StateConfigSnapshot;
  configRevision: number;
  maxSeenConfigRevision: number;
}

interface ListSessionsAckData {
  sessions: SessionSummary[];
  unfiltered?: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateSessionSummaryElement(
  item: unknown,
  label: string
): SessionSummary {
  if (
    !isPlainRecord(item) ||
    typeof item.sessionId !== "string" ||
    !item.sessionId.trim() ||
    (item.docKey !== undefined &&
      item.docKey !== null &&
      typeof item.docKey !== "string") ||
    typeof item.title !== "string" ||
    typeof item.updatedAt !== "string" ||
    typeof item.messageCount !== "number" ||
    !Number.isFinite(item.messageCount) ||
    item.messageCount < 0 ||
    typeof item.preview !== "string"
  ) {
    throw new Error(`${label} 包含非法 SessionSummary 元素`);
  }
  return {
    sessionId: item.sessionId,
    docKey: item.docKey ?? null,
    title: item.title,
    updatedAt: item.updatedAt,
    messageCount: item.messageCount,
    preview: item.preview,
  };
}

function validateSessionSummaryList(
  raw: unknown,
  label: string
): SessionSummary[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label} 缺少合法的 sessions 数组`);
  }
  return raw.map((item) => validateSessionSummaryElement(item, label));
}

function validateConfigureAck(
  data: unknown,
  expected: ConfigureAckExpectation
): ConfigureAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.mode !== "string" ||
    !data.mode.trim() ||
    typeof data.provider !== "string" ||
    typeof data.model !== "string" ||
    !data.model.trim() ||
    typeof data.api !== "string" ||
    !data.api.trim() ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0
  ) {
    throw new Error("configure ACK 缺少合法的模型配置或 configRevision 确认数据");
  }
  if (data.configRevision !== expected.configRevision) {
    throw new Error(
      `configure ACK 代次不匹配（期望 rev=${expected.configRevision}，收到 rev=${data.configRevision}）`
    );
  }
  if (data.mode !== expected.mode) {
    throw new Error(
      `configure ACK 通道 mode 不匹配（期望 ${expected.mode}，收到 ${data.mode}）`
    );
  }
  if (data.provider !== expected.provider) {
    throw new Error(
      `configure ACK provider 不匹配（期望 ${expected.provider}，收到 ${data.provider}）`
    );
  }
  if (data.model !== expected.model) {
    throw new Error(
      `configure ACK model 不匹配（期望 ${expected.model}，收到 ${data.model}）`
    );
  }
  return {
    mode: data.mode,
    provider: data.provider,
    model: data.model,
    api: data.api,
    configRevision: data.configRevision,
  };
}

function validatePromptAck(
  data: unknown,
  expected: PromptAckExpectation
): PromptAckData {
  if (
    !isPlainRecord(data) ||
    data.started !== true ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0 ||
    typeof data.model !== "string" ||
    !data.model.trim() ||
    typeof data.mode !== "string" ||
    !data.mode.trim() ||
    (data.sessionId !== undefined && typeof data.sessionId !== "string")
  ) {
    throw new Error(
      "prompt ACK 缺少合法的 started=true / configRevision / model / mode 启动确认字段"
    );
  }
  if (data.configRevision !== expected.configRevision) {
    throw new Error(
      `prompt ACK configRevision 不匹配（期望 rev=${expected.configRevision}，收到 rev=${data.configRevision}）`
    );
  }
  if (data.mode !== expected.mode) {
    throw new Error(
      `prompt ACK mode 不匹配（期望 ${expected.mode}，收到 ${data.mode}）`
    );
  }
  if (data.model !== expected.model) {
    throw new Error(
      `prompt ACK model 不匹配（期望 ${expected.model}，收到 ${data.model}）`
    );
  }
  return {
    started: true,
    configRevision: data.configRevision,
    model: data.model,
    mode: data.mode,
    ...(typeof data.sessionId === "string" ? { sessionId: data.sessionId } : {}),
  };
}

function validateListProvidersAck(data: unknown): ListProvidersAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.authFilePath !== "string" ||
    typeof data.providerCount !== "number" ||
    !Number.isFinite(data.providerCount)
  ) {
    throw new Error("list_providers ACK 缺少合法的服务商目录元数据");
  }
  return {
    authFilePath: data.authFilePath,
    providerCount: data.providerCount,
    ...(typeof data.catalogRefreshed === "boolean"
      ? { catalogRefreshed: data.catalogRefreshed }
      : {}),
    ...(typeof data.authStoreError === "string"
      ? { authStoreError: data.authStoreError }
      : {}),
  };
}

function validateLogoutAck(data: unknown): LogoutResult {
  if (
    !isPlainRecord(data) ||
    typeof data.removed !== "boolean" ||
    (data.reason !== "deleted" &&
      data.reason !== "not_found" &&
      data.reason !== "type_mismatch") ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("logout ACK 缺少合法的提交与目录刷新确认字段");
  }
  return {
    removed: data.removed,
    reason: data.reason,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

function validateSetApiKeyAck(
  data: unknown,
  expectedProviderId: string
): SetApiKeyResult {
  if (
    !isPlainRecord(data) ||
    typeof data.providerId !== "string" ||
    data.providerId !== expectedProviderId ||
    typeof data.cleared !== "boolean" ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("set_api_key ACK 缺少合法的提交与目录刷新确认字段");
  }
  return {
    providerId: data.providerId,
    cleared: data.cleared,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

function validateClearApiKeyAck(
  data: unknown,
  expectedProviderId: string
): ClearApiKeyResult {
  if (
    !isPlainRecord(data) ||
    typeof data.providerId !== "string" ||
    data.providerId !== expectedProviderId ||
    typeof data.removed !== "boolean" ||
    typeof data.preservedEnv !== "boolean" ||
    (data.reason !== "key_cleared_env_preserved" &&
      data.reason !== "deleted" &&
      data.reason !== "not_found" &&
      data.reason !== "type_mismatch") ||
    typeof data.cleared !== "boolean" ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("clear_api_key ACK 缺少合法的原子清除确认字段");
  }
  return {
    providerId: data.providerId,
    removed: data.removed,
    preservedEnv: data.preservedEnv,
    reason: data.reason,
    cleared: data.cleared,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

function validateDeleteSessionAck(
  data: unknown,
  expectedSessionId: string
): DeleteSessionAckData {
  if (
    !isPlainRecord(data) ||
    data.deleted !== true ||
    typeof data.deletedSessionId !== "string" ||
    data.deletedSessionId !== expectedSessionId ||
    (data.nextActiveSessionId !== null &&
      (typeof data.nextActiveSessionId !== "string" ||
        !data.nextActiveSessionId.trim())) ||
    (data.listRefreshError !== undefined &&
      (typeof data.listRefreshError !== "string" ||
        !data.listRefreshError.trim()))
  ) {
    throw new Error(
      "delete_session ACK 缺少合法的 deletedSessionId / nextActiveSessionId 字段"
    );
  }
  const hasListRefreshError = typeof data.listRefreshError === "string";
  let sessions: SessionSummary[] | undefined;
  if (data.sessions !== undefined) {
    sessions = validateSessionSummaryList(data.sessions, "delete_session ACK");
  } else if (!hasListRefreshError) {
    throw new Error("delete_session ACK 缺少合法的 sessions 数组");
  }
  return {
    deleted: true,
    deletedSessionId: data.deletedSessionId,
    nextActiveSessionId: data.nextActiveSessionId,
    ...(sessions !== undefined ? { sessions } : {}),
    ...(hasListRefreshError
      ? { listRefreshError: data.listRefreshError }
      : {}),
  };
}

function validateResetAck(
  data: unknown,
  expectedDocKey?: string | null
): ResetAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    !data.sessionId.trim() ||
    (data.docKey !== null && typeof data.docKey !== "string")
  ) {
    throw new Error("reset ACK 缺少合法的 sessionId / docKey 字段");
  }
  if (expectedDocKey !== undefined) {
    const normalizedExpected = expectedDocKey ?? null;
    if (data.docKey !== normalizedExpected) {
      throw new Error(
        `reset ACK docKey 不匹配（期望 ${String(normalizedExpected)}，收到 ${String(data.docKey)}）`
      );
    }
  }
  return {
    sessionId: data.sessionId,
    docKey: data.docKey,
  };
}

function validateLoadSessionAck(
  data: unknown,
  expectedSessionId: string
): LoadSessionAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    data.sessionId !== expectedSessionId ||
    (data.docKey !== null &&
      data.docKey !== undefined &&
      typeof data.docKey !== "string")
  ) {
    throw new Error("load_session ACK 缺少合法的 sessionId / docKey 字段");
  }
  return {
    sessionId: data.sessionId,
    docKey: data.docKey ?? null,
  };
}

function validateCompactAck(data: unknown): CompactAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.removedCount !== "number" ||
    !Number.isFinite(data.removedCount) ||
    typeof data.messageCount !== "number" ||
    !Number.isFinite(data.messageCount)
  ) {
    throw new Error("compact ACK 缺少合法的压缩结果字段");
  }
  return {
    removedCount: data.removedCount,
    messageCount: data.messageCount,
  };
}

function validateGetStateAck(data: unknown): GetStateAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    typeof data.isStreaming !== "boolean" ||
    typeof data.messageCount !== "number" ||
    !Number.isFinite(data.messageCount) ||
    !Array.isArray(data.tools) ||
    !data.tools.every((t) => typeof t === "string") ||
    !isPlainRecord(data.config) ||
    typeof data.config.mode !== "string" ||
    typeof data.config.provider !== "string" ||
    typeof data.config.api !== "string" ||
    typeof data.config.model !== "string" ||
    typeof data.config.baseUrl !== "string" ||
    typeof data.config.temperature !== "number" ||
    !Number.isFinite(data.config.temperature) ||
    typeof data.config.thinkingLevel !== "string" ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0 ||
    typeof data.maxSeenConfigRevision !== "number" ||
    !Number.isInteger(data.maxSeenConfigRevision) ||
    data.maxSeenConfigRevision < 0 ||
    data.maxSeenConfigRevision < data.configRevision
  ) {
    throw new Error(
      "get_state ACK 缺少合法的状态快照或配置代次字段 (configRevision / maxSeenConfigRevision)"
    );
  }
  return {
    sessionId: data.sessionId,
    isStreaming: data.isStreaming,
    messageCount: data.messageCount,
    tools: data.tools as string[],
    config: data.config as unknown as StateConfigSnapshot,
    configRevision: data.configRevision,
    maxSeenConfigRevision: data.maxSeenConfigRevision,
  };
}

function validateListSessionsAck(
  data: unknown,
  opts?: { requireUnfiltered?: boolean }
): ListSessionsAckData {
  if (!isPlainRecord(data)) {
    throw new Error("list_sessions ACK 缺少合法的对象载荷");
  }
  if (opts?.requireUnfiltered && data.unfiltered !== true) {
    throw new Error("list_sessions 权威核销 ACK 缺少 unfiltered=true 标志");
  }
  const sessions = validateSessionSummaryList(data.sessions, "list_sessions ACK");
  return {
    sessions,
    ...(typeof data.unfiltered === "boolean"
      ? { unfiltered: data.unfiltered }
      : {}),
  };
}

const MAX_TRACKED_EXITED_INSTANCES = 64;
let evictedExitedInstanceWatermark = 0;
const recentExitedSidecarInstances = new Set<number>();

function recordExitedSidecarInstance(instanceId: number): void {
  if (!Number.isInteger(instanceId) || instanceId <= 0) return;
  if (instanceId <= evictedExitedInstanceWatermark) return;
  recentExitedSidecarInstances.add(instanceId);
  if (recentExitedSidecarInstances.size > MAX_TRACKED_EXITED_INSTANCES) {
    let minId = Infinity;
    for (const id of recentExitedSidecarInstances) {
      if (id < minId) minId = id;
    }
    if (Number.isFinite(minId)) {
      recentExitedSidecarInstances.delete(minId);
      evictedExitedInstanceWatermark = Math.max(
        evictedExitedInstanceWatermark,
        minId
      );
    }
  }
}

function isSidecarInstanceExited(instanceId: number): boolean {
  if (!Number.isInteger(instanceId) || instanceId <= 0) return true;
  return (
    instanceId <= evictedExitedInstanceWatermark ||
    recentExitedSidecarInstances.has(instanceId)
  );
}

function extractValidInstanceId(ev: Record<string, unknown>): number | null {
  const raw =
    ev.instanceId !== undefined ? ev.instanceId : ev.sidecarInstanceId;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return null;
  }
  return raw;
}

function acceptInboundSidecarInstance(
  ev: Record<string, unknown>
): number | null {
  const evInstanceId = extractValidInstanceId(ev);
  // Strictly reject missing, non-integer, or non-positive instanceId!
  if (evInstanceId === null) {
    return null;
  }
  // Strictly reject ANY event from an already-exited instance (including same ID)!
  if (isSidecarInstanceExited(evInstanceId)) {
    return null;
  }
  // Strictly drop every event emitted by a superseded/older sidecar instance!
  if (
    currentSidecarInstanceId !== null &&
    evInstanceId < currentSidecarInstanceId
  ) {
    return null;
  }
  if (
    currentSidecarInstanceId === null ||
    evInstanceId > currentSidecarInstanceId
  ) {
    currentSidecarInstanceId = evInstanceId;
  }
  return evInstanceId;
}

let listenersWiredPromise: Promise<void> | null = null;
let startSidecarPromise: Promise<void> | null = null;
let currentSidecarInstanceId: number | null = null;
let wiredRevisionAlignedInstanceId: number | null = null;
let activeAssistantMsgId: string | null = null;
let activeAssistantInstanceId: number | null = null;
let needTurnParagraphBreak = false;
let pendingNewAssistantBubble = false;
let lastTrackedDocKey: string | null = null;
let lastSessionDocOnly = false;
let rpcRequestCounter = 0;
let legacyMigrationInFlight = false;
let lastReportedAuthStoreError: string | null = null;
let activeLoginGeneration = 0;
let configActivationVersion = 0;
let userConfigIntentVersion = 0;
let activeManualConfigureCount = 0;
let configRevisionCounter = 0;
let sessionTransitionGeneration = 0;
let inFlightSessionTransitions = 0;
let promptStartInFlight = false;
let activeLoginIntent: ActiveLoginIntent | null = null;
const inFlightLoadSessionOps = new Map<string, InFlightLoadSessionOp>();

function alignConfigRevisionFromServer(serverRev: unknown): void {
  if (
    typeof serverRev === "number" &&
    Number.isInteger(serverRev) &&
    serverRev >= 0 &&
    serverRev > configRevisionCounter
  ) {
    configRevisionCounter = serverRev;
  }
}

function allocateNextConfigRevision(): number {
  configRevisionCounter += 1;
  return configRevisionCounter;
}

// Accumulating reconciliation queue (never drops later categories while in-flight)
const pendingReconcileCategories = new Set<ReconcileCategory>();
const pendingUnknownDeleteSessions = new Map<
  string,
  PendingUnknownDeleteRecord
>();
let pendingUnknownConfigReconcile = false;
let reconcileDrainRunning = false;

const pendingConnTests = new Map<
  string,
  {
    instanceId: number | null;
    deliveryState: "pending" | "delivered";
    resolve: (res: { ok: boolean; message: string }) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

const pendingRpcCommands = new Map<
  string,
  {
    command: string;
    instanceId: number | null;
    deliveryState: "pending" | "delivered";
    isReconcile: boolean;
    meta?: ReconcileMetadata;
    validateData?: (data: unknown) => unknown;
    onAckValidated?: (data: unknown, instanceId: number) => void;
    resolve: (result: { data: unknown; instanceId: number | null }) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

const timedOutRpcCommands = new Map<
  string,
  {
    command: string;
    instanceId: number | null;
    isReconcile: boolean;
    meta?: ReconcileMetadata;
    recordedAt: number;
  }
>();

function getProviderConfigSignature(cfg: ProviderConfig): string {
  return JSON.stringify([
    cfg.mode,
    cfg.id,
    cfg.api,
    cfg.baseUrl.trim(),
    cfg.apiKey,
    cfg.model.trim(),
    cfg.temperature,
    cfg.thinkingLevel,
  ]);
}

function readRawSavedProviderConfig(): string | null {
  try {
    return localStorage.getItem(STORAGE_PROVIDER_KEY);
  } catch {
    return null;
  }
}

function isStoredLegacyMigrationPending(): boolean {
  return isLegacyProviderMigrationPending(
    readRawSavedProviderConfig(),
    DEFAULT_PROVIDER_CONFIG
  );
}

function applySessionsListToStore(sessions: SessionSummary[]): void {
  const store = useAppStore.getState();
  const curKey = getCurrentDocKey();
  const filtered = lastSessionDocOnly
    ? sessions.filter((s) => s.docKey === curKey)
    : sessions;
  store.setSessions(filtered);
}

function applyReconciledStateSnapshot(snap: GetStateAckData): void {
  alignConfigRevisionFromServer(
    Math.max(snap.configRevision, snap.maxSeenConfigRevision)
  );
  const store = useAppStore.getState();
  if (
    inFlightSessionTransitions === 0 &&
    snap.sessionId &&
    snap.sessionId.trim()
  ) {
    store.setActiveSessionId(snap.sessionId);
  }
  if (
    !snap.isStreaming &&
    activeAssistantMsgId !== null &&
    (activeAssistantInstanceId === null ||
      currentSidecarInstanceId === null ||
      activeAssistantInstanceId === currentSidecarInstanceId)
  ) {
    store.updateMessage(activeAssistantMsgId, { isStreaming: false });
    activeAssistantMsgId = null;
    activeAssistantInstanceId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
  }

  if (pendingUnknownConfigReconcile && snap.config) {
    const rawCfg = snap.config;
    const mode: ProviderMode | null =
      rawCfg.mode === "oauth" ||
      rawCfg.mode === "apikey" ||
      rawCfg.mode === "custom"
        ? rawCfg.mode
        : null;
    if (mode) {
      const prev = store.providerConfig;
      const cat = store.providerCatalog.find((p) => p.id === rawCfg.provider);
      const nextApi: ModelApiProtocol = isModelApiProtocol(rawCfg.api)
        ? rawCfg.api
        : prev.api;
      const nextThinking: ThinkingLevel =
        rawCfg.thinkingLevel === "off" ||
        rawCfg.thinkingLevel === "low" ||
        rawCfg.thinkingLevel === "medium" ||
        rawCfg.thinkingLevel === "high"
          ? rawCfg.thinkingLevel
          : prev.thinkingLevel;
      const preserveCustomKey =
        mode === "custom" &&
        prev.mode === "custom" &&
        prev.baseUrl.trim() === rawCfg.baseUrl.trim()
          ? prev.apiKey
          : "";
      const nextName =
        mode === "oauth"
          ? cat?.oauthName || cat?.name || prev.name
          : mode === "apikey"
          ? cat?.name || prev.name
          : prev.mode === "custom"
          ? prev.name
          : rawCfg.provider || "私有端点";

      store.setProviderConfig({
        ...prev,
        mode,
        id: rawCfg.provider || prev.id,
        name: nextName,
        api: nextApi,
        baseUrl: mode === "custom" ? rawCfg.baseUrl : "",
        apiKey: preserveCustomKey,
        model: rawCfg.model || prev.model,
        temperature: Number.isFinite(rawCfg.temperature)
          ? rawCfg.temperature
          : prev.temperature,
        thinkingLevel: nextThinking,
      });
    }
    pendingUnknownConfigReconcile = false;
  }
}

function scheduleStateReconcileAfterUnknownOutcome(
  affectedCommands: Iterable<string>,
  meta?: ReconcileMetadata
): void {
  if (!isTauriRuntime()) return;
  const cmds = new Set(affectedCommands);
  if (
    cmds.has("set_api_key") ||
    cmds.has("clear_api_key") ||
    cmds.has("logout") ||
    cmds.has("list_providers")
  ) {
    pendingReconcileCategories.add("providers");
  }
  if (
    cmds.has("configure") ||
    cmds.has("prompt") ||
    cmds.has("reset") ||
    cmds.has("load_session") ||
    cmds.has("delete_session")
  ) {
    pendingReconcileCategories.add("state");
    if (cmds.has("configure")) {
      pendingUnknownConfigReconcile = true;
    }
  }
  if (
    cmds.has("delete_session") ||
    cmds.has("load_session") ||
    cmds.has("reset") ||
    cmds.has("list_sessions")
  ) {
    pendingReconcileCategories.add("sessions");
    if (meta?.pendingDelete) {
      pendingUnknownDeleteSessions.set(
        meta.pendingDelete.deletedSessionId,
        meta.pendingDelete
      );
    }
  }

  if (pendingReconcileCategories.size === 0 || reconcileDrainRunning) {
    return;
  }

  reconcileDrainRunning = true;
  let hadFatalError = false;
  void (async () => {
    try {
      while (pendingReconcileCategories.size > 0) {
        const batch = new Set(pendingReconcileCategories);
        pendingReconcileCategories.clear();

        await ensurePiListenersWired();
        let reconcileInstanceId = currentSidecarInstanceId;
        if (
          reconcileInstanceId === null ||
          isSidecarInstanceExited(reconcileInstanceId) ||
          !useAppStore.getState().piSidecarStatus.running
        ) {
          const status = await piStartSidecar();
          if (
            typeof status.instanceId === "number" &&
            Number.isInteger(status.instanceId) &&
            status.instanceId > 0 &&
            (currentSidecarInstanceId === null ||
              status.instanceId > currentSidecarInstanceId)
          ) {
            currentSidecarInstanceId = status.instanceId;
          }
          reconcileInstanceId = currentSidecarInstanceId;
          useAppStore.getState().setPiSidecarStatus(status);
        }

        if (batch.has("providers")) {
          try {
            await sendPiCommandWithAck(
              { type: "list_providers" },
              15000,
              validateListProvidersAck,
              undefined,
              {
                isReconcile: true,
                expectedInstanceId: reconcileInstanceId,
              }
            );
          } catch (err) {
            console.warn(
              "[agentEngine] Reconcile list_providers failed (bounded, no self-loop):",
              err
            );
          }
        }

        let reconciledStateSnap: GetStateAckData | null = null;
        if (batch.has("state") || pendingUnknownDeleteSessions.size > 0) {
          try {
            reconciledStateSnap = await sendPiCommandWithAck(
              { type: "get_state" },
              15000,
              validateGetStateAck,
              undefined,
              {
                isReconcile: true,
                expectedInstanceId: reconcileInstanceId,
              }
            );
            applyReconciledStateSnapshot(reconciledStateSnap);
            if (reconcileInstanceId !== null) {
              wiredRevisionAlignedInstanceId = reconcileInstanceId;
            }
          } catch (err) {
            console.warn(
              "[agentEngine] Reconcile get_state failed (bounded, no self-loop):",
              err
            );
          }
        }

        if (batch.has("sessions") || pendingUnknownDeleteSessions.size > 0) {
          const st = useAppStore.getState();
          const workspacesToQuery = new Set<string>();
          if (st.workspacePath) {
            workspacesToQuery.add(st.workspacePath);
          }
          for (const rec of pendingUnknownDeleteSessions.values()) {
            if (rec.workspacePath) {
              workspacesToQuery.add(rec.workspacePath);
            }
          }

          if (workspacesToQuery.size === 0 && reconciledStateSnap !== null) {
            pendingUnknownDeleteSessions.clear();
          }

          for (const wsPath of workspacesToQuery) {
            const pendingForWs = Array.from(
              pendingUnknownDeleteSessions.values()
            ).filter((r) => r.workspacePath === wsPath);
            const requireUnfiltered = pendingForWs.length > 0;
            try {
              const listSnap = await sendPiCommandWithAck(
                {
                  type: "list_sessions",
                  workspacePath: wsPath,
                  docKey: requireUnfiltered
                    ? null
                    : lastSessionDocOnly
                    ? getCurrentDocKey()
                    : null,
                  ...(requireUnfiltered ? { unfiltered: true } : {}),
                },
                15000,
                (data) => validateListSessionsAck(data, { requireUnfiltered }),
                undefined,
                {
                  isReconcile: true,
                  expectedInstanceId: reconcileInstanceId,
                }
              );

              if (wsPath === useAppStore.getState().workspacePath) {
                applySessionsListToStore(listSnap.sessions);
              }

              // Authoritatively reconcile pending deletes ONLY when BOTH
              // get_state succeeded (`reconciledStateSnap !== null`) AND
              // authoritative unfiltered list_sessions succeeded!
              if (pendingForWs.length > 0 && reconciledStateSnap !== null) {
                for (const record of pendingForWs) {
                  pendingUnknownDeleteSessions.delete(record.deletedSessionId);
                  const stillExists = listSnap.sessions.some(
                    (s) => s.sessionId === record.deletedSessionId
                  );
                  if (!stillExists) {
                    const latest = useAppStore.getState();
                    const wasActiveDeleted =
                      record.previousActiveSessionId ===
                        record.deletedSessionId ||
                      latest.activeSessionId === record.deletedSessionId;
                    if (
                      wasActiveDeleted &&
                      sessionTransitionGeneration === record.generation
                    ) {
                      activeAssistantMsgId = null;
                      activeAssistantInstanceId = null;
                      needTurnParagraphBreak = false;
                      pendingNewAssistantBubble = false;
                      latest.setQueuedSteerCount(0);
                      latest.setAgentRunning(false, null);
                      const nextActiveId =
                        reconciledStateSnap.sessionId &&
                        reconciledStateSnap.sessionId !==
                          record.deletedSessionId
                          ? reconciledStateSnap.sessionId
                          : latest.activeSessionId === record.deletedSessionId
                          ? null
                          : latest.activeSessionId;
                      latest.setActiveSessionId(nextActiveId);
                      latest.setMessages([]);
                    }
                  }
                }
              } else if (
                pendingForWs.length > 0 &&
                reconciledStateSnap === null
              ) {
                console.warn(
                  "[agentEngine] Reconcile get_state unavailable; preserving pendingUnknownDeleteSessions until both get_state and unfiltered list_sessions succeed"
                );
              }
            } catch (err) {
              // Preserve pendingUnknownDeleteSessions when list_sessions fails!
              console.warn(
                "[agentEngine] Reconcile list_sessions failed (preserving pending deletes):",
                err
              );
            }
          }
        }
      }
    } catch (err) {
      hadFatalError = true;
      console.warn(
        "[agentEngine] Failed to reconcile real state after sidecar disconnect/timeout:",
        err
      );
    } finally {
      reconcileDrainRunning = false;
      // If another category arrived right before exit, re-enter drain immediately
      if (!hadFatalError && pendingReconcileCategories.size > 0) {
        scheduleStateReconcileAfterUnknownOutcome([]);
      }
    }
  })();
}

function handlePiSidecarExit(ev: PiSidecarExitEvent): void {
  const exitedInstanceId = extractValidInstanceId(
    ev as unknown as Record<string, unknown>
  );
  if (exitedInstanceId !== null) {
    recordExitedSidecarInstance(exitedInstanceId);
    if (
      wiredRevisionAlignedInstanceId !== null &&
      wiredRevisionAlignedInstanceId <= exitedInstanceId
    ) {
      wiredRevisionAlignedInstanceId = null;
    }
  }
  const reason = ev.reason || "Sidecar 连接已断开";
  const store = useAppStore.getState();

  const isCurrentOrNewer =
    exitedInstanceId === null ||
    currentSidecarInstanceId === null ||
    exitedInstanceId >= currentSidecarInstanceId;

  if (isCurrentOrNewer) {
    store.setPiSidecarStatus({
      ...store.piSidecarStatus,
      running: false,
      instanceId: exitedInstanceId ?? store.piSidecarStatus.instanceId,
      lastError: ev.lastError || reason,
    });
  }

  // Only abort the active assistant stream if it belonged to the exited (or
  // older) instance; a late exit from instance #1 MUST NEVER abort instance #2!
  const activeStreamBelongsToExitedInstance =
    activeAssistantMsgId !== null &&
    (exitedInstanceId === null ||
      activeAssistantInstanceId === null ||
      activeAssistantInstanceId <= exitedInstanceId);

  if (activeStreamBelongsToExitedInstance && activeAssistantMsgId) {
    store.updateMessage(activeAssistantMsgId, {
      error: `Pi Sidecar 连接已断开 (${reason})`,
      isStreaming: false,
    });
    activeAssistantMsgId = null;
    activeAssistantInstanceId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
  }

  // Prune stale timed-out trackers belonging to the exited instance
  for (const [reqId, entry] of Array.from(timedOutRpcCommands.entries())) {
    if (
      exitedInstanceId === null ||
      entry.instanceId === null ||
      entry.instanceId <= exitedInstanceId
    ) {
      timedOutRpcCommands.delete(reqId);
    }
  }

  const affectedCommands = new Set<string>();
  const affectedDeletes: PendingUnknownDeleteRecord[] = [];
  for (const [reqId, waiter] of Array.from(pendingRpcCommands.entries())) {
    if (waiter.deliveryState !== "delivered") {
      // Command hasn't resolved its delivered instanceId from Rust yet;
      // its post-delivery check against `isSidecarInstanceExited` will handle it.
      continue;
    }
    if (
      exitedInstanceId === null ||
      waiter.instanceId === null ||
      waiter.instanceId <= exitedInstanceId
    ) {
      globalThis.clearTimeout(waiter.timer);
      pendingRpcCommands.delete(reqId);
      if (!waiter.isReconcile) {
        affectedCommands.add(waiter.command);
        if (waiter.meta?.pendingDelete) {
          affectedDeletes.push(waiter.meta.pendingDelete);
        }
      }
      waiter.reject(
        new RpcCommandError(
          "unknown_disconnected",
          waiter.command,
          reqId,
          exitedInstanceId ?? waiter.instanceId,
          `Pi Sidecar 实例 #${exitedInstanceId ?? waiter.instanceId ?? 0} 已断开 (${reason})，指令 ${waiter.command} 的真实提交状态未知，已触发状态核对`
        )
      );
    }
  }

  for (const [reqId, waiter] of Array.from(pendingConnTests.entries())) {
    if (waiter.deliveryState !== "delivered") {
      continue;
    }
    if (
      exitedInstanceId === null ||
      waiter.instanceId === null ||
      waiter.instanceId <= exitedInstanceId
    ) {
      globalThis.clearTimeout(waiter.timer);
      pendingConnTests.delete(reqId);
      waiter.resolve({
        ok: false,
        message: `Pi Sidecar 连接已断开 (${reason})`,
      });
    }
  }

  for (const pendingDel of affectedDeletes) {
    pendingUnknownDeleteSessions.set(pendingDel.deletedSessionId, pendingDel);
  }
  if (affectedCommands.size > 0) {
    scheduleStateReconcileAfterUnknownOutcome(affectedCommands);
  }
}

interface SendPiCommandAckOptions<T = unknown> {
  isReconcile?: boolean;
  expectedInstanceId?: number | null;
  onRequestCreated?: (requestId: string) => void;
  onAckValidated?: (data: T, instanceId: number) => void;
}

function sendPiCommandWithAckMeta<T = unknown>(
  cmd: Record<string, unknown> & { type: string },
  timeoutMs = 15000,
  validateData?: (data: unknown) => T,
  meta?: ReconcileMetadata,
  opts?: SendPiCommandAckOptions<T>
): Promise<{ data: T; instanceId: number | null }> {
  const requestId = `rpc-${cmd.type}-${Date.now()}-${++rpcRequestCounter}`;
  const isReconcile = Boolean(opts?.isReconcile);
  const targetExpectedInstanceId =
    opts && "expectedInstanceId" in opts
      ? opts.expectedInstanceId ?? null
      : currentSidecarInstanceId;
  opts?.onRequestCreated?.(requestId);

  return new Promise<{ data: T; instanceId: number | null }>((resolve, reject) => {
    const waiter = {
      command: cmd.type,
      instanceId: targetExpectedInstanceId as number | null,
      deliveryState: "pending" as "pending" | "delivered",
      isReconcile,
      meta,
      validateData: validateData as ((data: unknown) => unknown) | undefined,
      onAckValidated: opts?.onAckValidated as
        | ((data: unknown, instanceId: number) => void)
        | undefined,
      resolve: (res: { data: unknown; instanceId: number | null }) =>
        resolve({ data: res.data as T, instanceId: res.instanceId }),
      reject,
      timer: globalThis.setTimeout(() => {
        pendingRpcCommands.delete(requestId);
        // Track timed-out command so a late ACK on the same instance can
        // trigger post-commit reconciliation instead of being silently dropped.
        const now = Date.now();
        for (const [k, v] of Array.from(timedOutRpcCommands.entries())) {
          if (now - v.recordedAt > 60_000) timedOutRpcCommands.delete(k);
        }
        timedOutRpcCommands.set(requestId, {
          command: cmd.type,
          instanceId: waiter.instanceId,
          isReconcile,
          meta,
          recordedAt: now,
        });
        if (!isReconcile) {
          scheduleStateReconcileAfterUnknownOutcome([cmd.type], meta);
        }
        reject(
          new RpcCommandError(
            "unknown_timeout",
            cmd.type,
            requestId,
            waiter.instanceId,
            `Pi Sidecar 指令 ${cmd.type} 等待确认超时 (${timeoutMs}ms)，操作可能已在后台提交，正在重新核对真实状态`
          )
        );
      }, timeoutMs),
    };

    pendingRpcCommands.set(requestId, waiter);

    void piSendCommand({ ...cmd, requestId }, targetExpectedInstanceId).then(
      (deliveredId) => {
        const resolvedId =
          typeof deliveredId === "number" &&
          Number.isInteger(deliveredId) &&
          deliveredId > 0
            ? deliveredId
            : targetExpectedInstanceId ?? currentSidecarInstanceId;
        if (
          resolvedId !== null &&
          !isSidecarInstanceExited(resolvedId) &&
          (currentSidecarInstanceId === null ||
            resolvedId > currentSidecarInstanceId)
        ) {
          currentSidecarInstanceId = resolvedId;
        }
        // Waiter may already have been settled by a fast command_result ACK!
        if (!pendingRpcCommands.has(requestId)) {
          return;
        }
        waiter.instanceId = resolvedId;
        waiter.deliveryState = "delivered";

        // If the exact instance this command was written to ALREADY exited
        // before invoke resolved, reject immediately with unknown_disconnected!
        if (resolvedId !== null && isSidecarInstanceExited(resolvedId)) {
          globalThis.clearTimeout(waiter.timer);
          pendingRpcCommands.delete(requestId);
          if (!isReconcile) {
            scheduleStateReconcileAfterUnknownOutcome([cmd.type], meta);
          }
          reject(
            new RpcCommandError(
              "unknown_disconnected",
              cmd.type,
              requestId,
              resolvedId,
              `Pi Sidecar 实例 #${resolvedId} 已断开，指令 ${cmd.type} 的真实提交状态未知，已触发状态核对`
            )
          );
        }
      },
      (err) => {
        if (!pendingRpcCommands.has(requestId)) {
          return;
        }
        globalThis.clearTimeout(waiter.timer);
        pendingRpcCommands.delete(requestId);
        reject(
          new RpcCommandError(
            "transport_error",
            cmd.type,
            requestId,
            waiter.instanceId,
            err instanceof Error ? err.message : String(err)
          )
        );
      }
    );
  });
}

function sendPiCommandWithAck<T = unknown>(
  cmd: Record<string, unknown> & { type: string },
  timeoutMs = 15000,
  validateData?: (data: unknown) => T,
  meta?: ReconcileMetadata,
  opts?: SendPiCommandAckOptions<T>
): Promise<T> {
  return sendPiCommandWithAckMeta(cmd, timeoutMs, validateData, meta, opts).then(
    (res) => res.data
  );
}

function getCurrentDocKey(): string {
  const st = useAppStore.getState();
  return st.activeFilePath ?? st.document.id;
}

function buildConfigureCommand(
  cfg: ProviderConfig,
  configRevision = allocateNextConfigRevision()
) {
  const st = useAppStore.getState();
  return {
    type: "configure",
    configRevision,
    mode: cfg.mode,
    provider: cfg.id || "anthropic",
    api: cfg.api || "openai-completions",
    baseUrl: cfg.mode === "custom" ? cfg.baseUrl : "",
    apiKey: cfg.mode === "custom" ? cfg.apiKey : "",
    model: cfg.model.trim(),
    temperature: cfg.temperature,
    thinkingLevel: cfg.thinkingLevel || "off",
    workspacePath: st.workspacePath,
  };
}

function buildConfigureExpectation(
  cfg: ProviderConfig,
  configRevision: number
): ConfigureAckExpectation {
  return {
    configRevision,
    mode: cfg.mode,
    provider: cfg.id || "anthropic",
    model: cfg.model.trim(),
  };
}

function handlePiRpcEvent(ev: Record<string, unknown>): void {
  const evInstanceId = acceptInboundSidecarInstance(ev);
  if (evInstanceId === null) {
    return;
  }

  const store = useAppStore.getState();
  const evType = String(ev.type ?? "");

  if (evType === "ready" || evType === "state") {
    store.setPiSidecarStatus({
      ...store.piSidecarStatus,
      running: true,
      instanceId: evInstanceId,
      lastError: undefined,
    });
    if (evType === "state") {
      alignConfigRevisionFromServer(ev.configRevision);
      alignConfigRevisionFromServer(ev.maxSeenConfigRevision);
      if (
        inFlightSessionTransitions === 0 &&
        typeof ev.sessionId === "string" &&
        ev.sessionId
      ) {
        store.setActiveSessionId(ev.sessionId);
      }
      if (pendingUnknownConfigReconcile && isPlainRecord(ev.config)) {
        try {
          applyReconciledStateSnapshot(validateGetStateAck(ev));
        } catch {
          // Wait for explicit get_state ACK if partial state event lacked fields
        }
      }
    }
    return;
  }

  if (evType === "sessions_list") {
    try {
      const sessions = validateSessionSummaryList(ev.sessions, "sessions_list");
      applySessionsListToStore(sessions);
    } catch (err) {
      console.warn("[agentEngine] Ignored malformed sessions_list event:", err);
    }
    return;
  }

  if (evType === "session_loaded") {
    const sessionId =
      typeof ev.sessionId === "string" && ev.sessionId.trim()
        ? ev.sessionId
        : null;
    const evReqId =
      typeof ev.requestId === "string" && ev.requestId.trim()
        ? ev.requestId
        : null;
    let matchedOp: InFlightLoadSessionOp | undefined = evReqId
      ? inFlightLoadSessionOps.get(evReqId)
      : undefined;
    if (!matchedOp && sessionId) {
      for (const op of inFlightLoadSessionOps.values()) {
        if (
          op.sessionId === sessionId &&
          (op.instanceId === null || op.instanceId === evInstanceId)
        ) {
          if (!matchedOp || op.generation > matchedOp.generation) {
            matchedOp = op;
          }
        }
      }
    }
    // User-intent generation is ONLY incremented when a user initiates a session
    // transition — NEVER by a `session_loaded` notification. Drop stale loads!
    if (
      !sessionId ||
      !matchedOp ||
      matchedOp.generation !== sessionTransitionGeneration
    ) {
      return;
    }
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
    activeAssistantInstanceId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setAgentRunning(false, null);
    store.setQueuedSteerCount(0);
    store.setActiveSessionId(sessionId);
    store.setMessages(uiMessages);
    return;
  }

  if (evType === "command_result") {
    const reqId = typeof ev.requestId === "string" ? ev.requestId : "";
    const waiter = reqId ? pendingRpcCommands.get(reqId) : undefined;
    if (waiter) {
      // Strictly reject/ignore ACKs coming from a different sidecar instance!
      if (waiter.instanceId !== null && evInstanceId !== waiter.instanceId) {
        return;
      }
      globalThis.clearTimeout(waiter.timer);
      pendingRpcCommands.delete(reqId);
      if (typeof ev.ok !== "boolean") {
        if (!waiter.isReconcile) {
          scheduleStateReconcileAfterUnknownOutcome(
            [waiter.command],
            waiter.meta
          );
        }
        waiter.reject(
          new RpcCommandError(
            "unknown_invalid_ack",
            waiter.command,
            reqId,
            evInstanceId,
            `Pi Sidecar 返回了无效的 command_result ACK（缺少布尔 ok 字段）`
          )
        );
        return;
      }
      // Require `ev.command` to be present and EXACTLY match the expected command!
      if (typeof ev.command !== "string" || ev.command !== waiter.command) {
        if (!waiter.isReconcile) {
          scheduleStateReconcileAfterUnknownOutcome(
            [waiter.command],
            waiter.meta
          );
        }
        waiter.reject(
          new RpcCommandError(
            "unknown_invalid_ack",
            waiter.command,
            reqId,
            evInstanceId,
            `Pi Sidecar 返回的 command_result 指令名缺失或不匹配（期望 ${waiter.command}，收到 ${String(
              ev.command
            )}）`
          )
        );
        return;
      }
      if (ev.ok) {
        if (waiter.validateData) {
          try {
            const validated = waiter.validateData(ev.data);
            if (
              waiter.command === "configure" &&
              isPlainRecord(validated) &&
              typeof validated.configRevision === "number"
            ) {
              alignConfigRevisionFromServer(validated.configRevision);
            }
            waiter.onAckValidated?.(validated, evInstanceId);
            waiter.resolve({ data: validated, instanceId: evInstanceId });
          } catch (validationErr) {
            if (!waiter.isReconcile) {
              scheduleStateReconcileAfterUnknownOutcome(
                [waiter.command],
                waiter.meta
              );
            }
            waiter.reject(
              new RpcCommandError(
                "unknown_invalid_ack",
                waiter.command,
                reqId,
                evInstanceId,
                `Pi Sidecar 返回了不符合契约的 ${waiter.command} ACK 数据${
                  waiter.isReconcile ? "（重查中止）" : "（已触发状态重查）"
                }：${
                  validationErr instanceof Error
                    ? validationErr.message
                    : String(validationErr)
                }`
              )
            );
          }
        } else {
          waiter.resolve({ data: ev.data, instanceId: evInstanceId });
        }
      } else {
        waiter.reject(
          new RpcCommandError(
            "rejected",
            waiter.command,
            reqId,
            evInstanceId,
            String(ev.error || `Pi Sidecar 指令 ${waiter.command} 执行失败`)
          )
        );
      }
      return;
    }

    // Late ACK arriving after a timeout on the same instance -> re-reconcile
    // post-commit state so UI converges even if the first reconcile ran early!
    const lateEntry = reqId ? timedOutRpcCommands.get(reqId) : undefined;
    if (
      lateEntry &&
      (lateEntry.instanceId === null || lateEntry.instanceId === evInstanceId)
    ) {
      timedOutRpcCommands.delete(reqId);
      if (!lateEntry.isReconcile) {
        scheduleStateReconcileAfterUnknownOutcome(
          [lateEntry.command],
          lateEntry.meta
        );
      }
    }
    return;
  }

  if (evType === "providers_catalog") {
    const providers = (ev.providers as ProviderCatalogItem[]) ?? [];
    const authFilePath = String(ev.authFilePath ?? "");
    const authStoreError =
      typeof ev.authStoreError === "string" && ev.authStoreError.trim()
        ? ev.authStoreError.trim()
        : null;
    store.setProviderCatalog(providers, authFilePath);

    if (authStoreError && authStoreError !== lastReportedAuthStoreError) {
      lastReportedAuthStoreError = authStoreError;
      store.showToast(
        "error",
        `本地凭证文件 auth.json 读取失败（已禁止覆盖原文件）：${authStoreError}`
      );
    } else if (!authStoreError) {
      lastReportedAuthStoreError = null;
    }

    const rawSaved = readRawSavedProviderConfig();

    // Complete deferred legacy "builtin" migration once provider catalog arrives
    if (rawSaved) {
      if (
        !legacyMigrationInFlight &&
        activeManualConfigureCount === 0 &&
        isLegacyProviderMigrationPending(rawSaved, DEFAULT_PROVIDER_CONFIG)
      ) {
        legacyMigrationInFlight = true;
        const expectedActVer = configActivationVersion;
        const expectedUserIntentVer = userConfigIntentVersion;
        const expectedSig = getProviderConfigSignature(store.providerConfig);
        const migratedCfg = completeLegacyBuiltinMigration(
          store.providerConfig,
          providers
        );
        const migratedRev = allocateNextConfigRevision();
        void sendPiCommandWithAck(
          buildConfigureCommand(migratedCfg, migratedRev),
          15000,
          (data) =>
            validateConfigureAck(
              data,
              buildConfigureExpectation(migratedCfg, migratedRev)
            ),
          undefined,
          { expectedInstanceId: evInstanceId }
        )
          .then(() => {
            const latest = useAppStore.getState();
            if (
              configActivationVersion !== expectedActVer ||
              userConfigIntentVersion !== expectedUserIntentVer ||
              getProviderConfigSignature(latest.providerConfig) !== expectedSig
            ) {
              return;
            }
            latest.setProviderConfig(migratedCfg);
          })
          .catch((err) => {
            useAppStore
              .getState()
              .showToast(
                "error",
                `旧版模型配置迁移同步失败: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
          })
          .finally(() => {
            legacyMigrationInFlight = false;
          });
      }
      return;
    }

    // First launch (no explicit config saved): auto-adopt ONLY already-logged-in
    // OAuth subscription, stored real API key, or genuine env API key (never ambient ADC/role or env-only stored config)
    if (
      activeManualConfigureCount === 0 &&
      userConfigIntentVersion === 0 &&
      !isProviderConfigReady(store.providerConfig, providers, true)
    ) {
      const firstOAuth = providers.find(
        (p) => p.oauthAuthenticated && p.oauthModels.length > 0
      );
      const firstApiKey = providers.find(
        (p) =>
          (p.hasStoredApiKey || Boolean(p.envApiKeySource)) &&
          p.apiKeyAuthenticated &&
          p.apiKeyModels.length > 0
      );
      const chosen = firstOAuth ?? firstApiKey;
      if (chosen) {
        const nextMode: ProviderMode = firstOAuth ? "oauth" : "apikey";
        const channelModels = getCatalogModelsForMode(chosen, nextMode);
        const m = channelModels[0];
        if (m) {
          const expectedActVer = configActivationVersion;
          const expectedUserIntentVer = userConfigIntentVersion;
          const expectedSig = getProviderConfigSignature(store.providerConfig);
          const nextCfg: ProviderConfig = {
            ...store.providerConfig,
            mode: nextMode,
            id: chosen.id,
            name:
              nextMode === "oauth"
                ? chosen.oauthName || chosen.name
                : chosen.name,
            api: m.api,
            baseUrl: "",
            apiKey: "",
            model: m.id,
          };
          const autoAdoptRev = allocateNextConfigRevision();
          void sendPiCommandWithAck(
            buildConfigureCommand(nextCfg, autoAdoptRev),
            15000,
            (data) =>
              validateConfigureAck(
                data,
                buildConfigureExpectation(nextCfg, autoAdoptRev)
              ),
            undefined,
            { expectedInstanceId: evInstanceId }
          )
            .then(() => {
              const latest = useAppStore.getState();
              if (
                configActivationVersion !== expectedActVer ||
                userConfigIntentVersion !== expectedUserIntentVer ||
                getProviderConfigSignature(latest.providerConfig) !== expectedSig
              ) {
                return;
              }
              latest.setProviderConfig(nextCfg);
            })
            .catch((err) => {
              console.warn(
                "[agentEngine] Auto-adopt provider configure rejected:",
                err
              );
            });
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
          void openExternalUrl(url).catch((err) => {
            console.warn("[agentEngine] openExternalUrl failed:", err);
          });
        }
        return {
          ...prev,
          authUrl: url,
          instructions: inner.instructions
            ? String(inner.instructions)
            : prev.instructions,
        };
      }
      if (kind === "device_code") {
        const userCode = String(inner.userCode ?? "");
        const verificationUri = String(inner.verificationUri ?? "");
        if (verificationUri && isTauriRuntime()) {
          void openExternalUrl(verificationUri).catch((err) => {
            console.warn("[agentEngine] openExternalUrl failed:", err);
          });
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
    const intent = activeLoginIntent;

    // Checkpoint 1 (M07): stale, cancelled, or superseded login completion MUST NOT
    // mutate active authFlow, send configure, or overwrite providerConfig.
    if (
      !loginId ||
      !intent ||
      intent.loginId !== loginId ||
      !flow ||
      flow.loginId !== loginId
    ) {
      return;
    }

    const providerLabel =
      flow.providerName ||
      store.providerCatalog.find((p) => p.id === providerId)?.name ||
      providerId;

    const currentConfigSig = getProviderConfigSignature(store.providerConfig);
    const manualActivationOccurred =
      configActivationVersion !== intent.activationVersion ||
      currentConfigSig !== intent.initialConfigSig;

    if (manualActivationOccurred) {
      store.setAuthFlow((prev) => {
        if (!prev || prev.loginId !== loginId) return prev;
        return {
          ...prev,
          prompt: undefined,
          status: "success",
          autoActivated: false,
        };
      });
      if (
        activeLoginIntent?.loginId === loginId &&
        activeLoginIntent?.generation === intent.generation
      ) {
        activeLoginIntent = null;
      }
      store.showToast(
        "info",
        credType === "oauth"
          ? `已登录 ${providerLabel}（订阅账号 OAuth），保留您期间手动启用的模型配置`
          : `已配置 ${providerLabel}（API Key），保留您期间手动启用的模型配置`
      );
      return;
    }

    const expectedGeneration = intent.generation;
    const expectedActivationVersion = intent.activationVersion;
    const expectedConfigSig = intent.initialConfigSig;

    // Never report autoActivated: true BEFORE configure ACK succeeds!
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: undefined,
        status: "success",
        autoActivated: false,
      };
    });

    const catItem = store.providerCatalog.find((p) => p.id === providerId);
    const nextMode: ProviderMode = credType === "oauth" ? "oauth" : "apikey";
    const channelModels = getCatalogModelsForMode(catItem, nextMode);
    if (catItem && channelModels.length > 0) {
      const keepCurrentModel =
        store.providerConfig.id === catItem.id
          ? channelModels.find((m) => m.id === store.providerConfig.model)
          : undefined;
      const m = keepCurrentModel ?? channelModels[0];
      const nextCfg: ProviderConfig = {
        ...store.providerConfig,
        mode: nextMode,
        id: catItem.id,
        name:
          nextMode === "oauth"
            ? catItem.oauthName || catItem.name
            : catItem.name,
        api: m.api,
        baseUrl: "",
        apiKey: "",
        model: m.id,
      };
      const autoConfigureRevision = allocateNextConfigRevision();
      void sendPiCommandWithAck(
        buildConfigureCommand(nextCfg, autoConfigureRevision),
        15000,
        (data) =>
          validateConfigureAck(
            data,
            buildConfigureExpectation(nextCfg, autoConfigureRevision)
          ),
        undefined,
        { expectedInstanceId: evInstanceId }
      )
        .then(() => {
          // Checkpoint 2 (M07 / P1-10): re-verify login generation and manual activation
          // intent AFTER configure ACK arrives and BEFORE committing providerConfig!
          const latestStore = useAppStore.getState();
          const stillCurrentIntent =
            activeLoginIntent?.loginId === loginId &&
            activeLoginIntent?.generation === expectedGeneration &&
            configActivationVersion === expectedActivationVersion &&
            latestStore.authFlow?.loginId === loginId &&
            getProviderConfigSignature(latestStore.providerConfig) ===
              expectedConfigSig;
          if (!stillCurrentIntent) {
            // If login was cancelled or superseded without a newer manual configure,
            // restore sidecar to the still-active UI providerConfig and surface any failure.
            if (configActivationVersion === expectedActivationVersion) {
              const compCfg = latestStore.providerConfig;
              const compRevision = allocateNextConfigRevision();
              void sendPiCommandWithAck(
                buildConfigureCommand(compCfg, compRevision),
                15000,
                (data) =>
                  validateConfigureAck(
                    data,
                    buildConfigureExpectation(compCfg, compRevision)
                  ),
                undefined,
                { expectedInstanceId: evInstanceId }
              ).catch((compErr) => {
                console.warn(
                  "[agentEngine] Failed to restore providerConfig after cancelled/superseded login:",
                  compErr
                );
                useAppStore
                  .getState()
                  .showToast(
                    "error",
                    `恢复原模型配置同步失败，正在重新核对后端状态: ${
                      compErr instanceof Error
                        ? compErr.message
                        : String(compErr)
                    }`
                  );
                scheduleStateReconcileAfterUnknownOutcome(["configure"]);
              });
            }
            return;
          }
          activeLoginIntent = null;
          latestStore.setAuthFlow((prev) =>
            prev && prev.loginId === loginId
              ? { ...prev, autoActivated: true }
              : prev
          );
          latestStore.setProviderConfig(nextCfg);
          latestStore.showToast(
            "success",
            credType === "oauth"
              ? `已登录 ${providerLabel}（订阅账号 OAuth），已自动启用该配置`
              : `已配置 ${providerLabel}（API Key），已自动启用该配置`
          );
        })
        .catch((err) => {
          const latestStore = useAppStore.getState();
          if (
            activeLoginIntent?.loginId === loginId &&
            activeLoginIntent?.generation === expectedGeneration
          ) {
            activeLoginIntent = null;
          }
          if (latestStore.authFlow?.loginId === loginId) {
            latestStore.setAuthFlow((prev) =>
              prev && prev.loginId === loginId
                ? { ...prev, autoActivated: false }
                : prev
            );
            if (configActivationVersion !== expectedActivationVersion) {
              latestStore.showToast(
                "info",
                credType === "oauth"
                  ? `已登录 ${providerLabel}（订阅账号 OAuth），保留您期间手动启用的模型配置`
                  : `已配置 ${providerLabel}（API Key），保留您期间手动启用的模型配置`
              );
            } else {
              latestStore.showToast(
                "error",
                `登录成功，但自动激活 ${providerLabel} 失败: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            }
          }
        });
    } else {
      if (
        activeLoginIntent?.loginId === loginId &&
        activeLoginIntent?.generation === expectedGeneration
      ) {
        activeLoginIntent = null;
      }
      store.showToast(
        "success",
        credType === "oauth"
          ? `已登录 ${providerLabel}（订阅账号 OAuth）`
          : `已配置 ${providerLabel}（API Key）`
      );
    }
    return;
  }

  if (evType === "auth_error") {
    const loginId = String(ev.loginId ?? "");
    const errMsg = String(ev.error ?? "登录失败");
    if (activeLoginIntent?.loginId === loginId) {
      activeLoginIntent = null;
    }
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
    if (
      waiter &&
      (waiter.instanceId === null || waiter.instanceId === evInstanceId)
    ) {
      globalThis.clearTimeout(waiter.timer);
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
      activeAssistantInstanceId = null;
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
      const nextTools: ToolExecutionLog[] = prevTools.some(
        (t) => t.id === callId
      )
        ? prevTools.map((t) =>
            t.id === callId
              ? { ...t, name: toolName, argsPreview, status: "running" }
              : t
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
          ? {
              ...t,
              status: isError ? "error" : "done",
              resultPreview: preview,
            }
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
      const latest = useAppStore
        .getState()
        .messages.find((m) => m.id === msgId);
      const errMsg = inner.errorMessage
        ? String(inner.errorMessage)
        : undefined;
      store.updateMessage(msgId, {
        content:
          latest?.content ||
          (errMsg || latest?.error ? "" : "已完成处理。"),
        error: latest?.error || errMsg,
        isStreaming: false,
      });
      activeAssistantMsgId = null;
      activeAssistantInstanceId = null;
      needTurnParagraphBreak = false;
      pendingNewAssistantBubble = false;
      store.setQueuedSteerCount(0);
      store.setAgentRunning(false, null);
      void refreshAgentSessions().catch((err) => {
        console.warn("[agentEngine] refreshAgentSessions after agent_end failed:", err);
      });
      break;
    }
  }
}

async function ensurePiListenersWired(): Promise<void> {
  if (!isTauriRuntime()) return;
  if (listenersWiredPromise) return listenersWiredPromise;

  listenersWiredPromise = (async () => {
    const unlisteners: Array<() => void> = [];
    try {
      unlisteners.push(
        await subscribePiToolRequest(async (req) => {
          const reqInstanceId = acceptInboundSidecarInstance(
            req as unknown as Record<string, unknown>
          );
          if (reqInstanceId === null) {
            return;
          }

          try {
            const outcome = await executeTool(
              req.name,
              JSON.stringify(req.args ?? {})
            );
            // Re-check instance before replying so a slow tool call from an exited
            // or superseded instance NEVER delivers a result to a restarted instance.
            if (
              isSidecarInstanceExited(reqInstanceId) ||
              currentSidecarInstanceId !== reqInstanceId
            ) {
              return;
            }
            await piSendCommand(
              {
                type: "tool_call_result",
                callId: req.callId,
                result: outcome.result,
                isError: outcome.isError,
              },
              reqInstanceId
            );
          } catch (err) {
            if (
              isSidecarInstanceExited(reqInstanceId) ||
              currentSidecarInstanceId !== reqInstanceId
            ) {
              return;
            }
            try {
              await piSendCommand(
                {
                  type: "tool_call_result",
                  callId: req.callId,
                  result: JSON.stringify({ error: String(err) }),
                  isError: true,
                },
                reqInstanceId
              );
            } catch (sendErr) {
              console.warn(
                `[agentEngine] Dropped tool_call_result for instance #${reqInstanceId}:`,
                sendErr
              );
            }
          }
        })
      );

      unlisteners.push(
        await subscribePiAgentEvent((ev) => {
          handlePiRpcEvent(ev);
        })
      );

      unlisteners.push(
        await subscribePiSidecarExit((ev) => {
          handlePiSidecarExit(ev);
        })
      );
    } catch (err) {
      // Roll back every already-registered listener if partial wiring fails
      for (const unlisten of unlisteners) {
        try {
          unlisten();
        } catch (cleanupErr) {
          console.warn(
            "[agentEngine] Failed to rollback Pi sidecar listener:",
            cleanupErr
          );
        }
      }
      throw err;
    }
  })().catch((err) => {
    listenersWiredPromise = null;
    throw err;
  });

  return listenersWiredPromise;
}

export async function ensurePiSidecarWired(opts?: {
  skipInitialConfigure?: boolean;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  if (
    listenersWiredPromise &&
    useAppStore.getState().piSidecarStatus.running &&
    currentSidecarInstanceId !== null &&
    !isSidecarInstanceExited(currentSidecarInstanceId)
  ) {
    await listenersWiredPromise;
    if (wiredRevisionAlignedInstanceId === currentSidecarInstanceId) {
      return;
    }
    if (!startSidecarPromise) {
      const targetId = currentSidecarInstanceId;
      const stateSnap = await sendPiCommandWithAck(
        { type: "get_state" },
        15000,
        validateGetStateAck,
        undefined,
        {
          isReconcile: true,
          expectedInstanceId: targetId,
        }
      );
      alignConfigRevisionFromServer(
        Math.max(stateSnap.configRevision, stateSnap.maxSeenConfigRevision)
      );
      wiredRevisionAlignedInstanceId = targetId;
      return;
    }
  }
  if (startSidecarPromise) return startSidecarPromise;

  const startupUserIntentVersion = userConfigIntentVersion;
  startSidecarPromise = (async () => {
    await ensurePiListenersWired();

    const status = await piStartSidecar();
    const startedInstanceId =
      typeof status.instanceId === "number" &&
      Number.isInteger(status.instanceId) &&
      status.instanceId > 0
        ? status.instanceId
        : null;
    if (
      startedInstanceId !== null &&
      (currentSidecarInstanceId === null ||
        startedInstanceId > currentSidecarInstanceId)
    ) {
      currentSidecarInstanceId = startedInstanceId;
    }
    const targetInstanceId = startedInstanceId ?? currentSidecarInstanceId;
    useAppStore.getState().setPiSidecarStatus(status);

    // Instance-level revision handshake: align local configRevisionCounter with
    // backend's maxSeenConfigRevision BEFORE issuing any configure command
    // (handles frontend reload reconnecting to an already-running Sidecar,
    // including after prior failed configure attempts raised latestRequestedConfigRevision!).
    if (targetInstanceId !== null) {
      const stateSnap = await sendPiCommandWithAck(
        { type: "get_state" },
        15000,
        validateGetStateAck,
        undefined,
        {
          isReconcile: true,
          expectedInstanceId: targetInstanceId,
        }
      );
      alignConfigRevisionFromServer(
        Math.max(stateSnap.configRevision, stateSnap.maxSeenConfigRevision)
      );
      wiredRevisionAlignedInstanceId = targetInstanceId;
      if (
        inFlightSessionTransitions === 0 &&
        !useAppStore.getState().activeSessionId &&
        stateSnap.sessionId &&
        stateSnap.sessionId.trim()
      ) {
        useAppStore.getState().setActiveSessionId(stateSnap.sessionId);
      }
    }

    // Startup recovery MUST NEVER override an explicit manual user config intent
    // or send ambiguous legacy configs before catalog migration finishes.
    const shouldSkipInitialConfigure =
      Boolean(opts?.skipInitialConfigure) ||
      activeManualConfigureCount > 0 ||
      userConfigIntentVersion !== startupUserIntentVersion ||
      isStoredLegacyMigrationPending();

    if (!shouldSkipInitialConfigure) {
      try {
        const initCfg = useAppStore.getState().providerConfig;
        const initRev = allocateNextConfigRevision();
        await sendPiCommandWithAck(
          buildConfigureCommand(initCfg, initRev),
          15000,
          (data) =>
            validateConfigureAck(
              data,
              buildConfigureExpectation(initCfg, initRev)
            ),
          undefined,
          { expectedInstanceId: targetInstanceId }
        );
      } catch (err) {
        useAppStore
          .getState()
          .showToast(
            "error",
            `初始模型配置未能激活，请在设置中确认：${
              err instanceof Error ? err.message : String(err)
            }`
          );
      }
    }
    const ws = useAppStore.getState().workspacePath;
    if (ws) {
      await piSendCommand(
        {
          type: "list_sessions",
          workspacePath: ws,
          docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
        },
        targetInstanceId
      );
    }
  })()
    .catch((err) => {
      useAppStore.getState().setPiSidecarStatus({
        running: false,
        ...(currentSidecarInstanceId !== null
          ? { instanceId: currentSidecarInstanceId }
          : {}),
        lastError: String(err),
      });
      throw err;
    })
    .finally(() => {
      startSidecarPromise = null;
    });

  return startSidecarPromise;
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
  // Record explicit user activation intent IMMEDIATELY before any await so neither
  // cold-start recovery nor in-flight OAuth completion can overtake the user's choice.
  const myUserIntentVersion = ++userConfigIntentVersion;
  configActivationVersion += 1;
  activeManualConfigureCount += 1;
  try {
    if (!isTauriRuntime()) {
      const check = validateProviderExecution(cfg, {
        isDesktop: false,
        catalog: [],
        migrationPending: false,
      });
      if (!check.ok) {
        throw new Error(check.reason || "浏览器预览模式不支持该模型配置");
      }
      return;
    }
    await ensurePiSidecarWired({ skipInitialConfigure: true });
    if (userConfigIntentVersion !== myUserIntentVersion) {
      throw new Error("当前模型配置请求已被更新的手动配置操作取代");
    }
    const rev = allocateNextConfigRevision();
    await sendPiCommandWithAck(
      buildConfigureCommand(cfg, rev),
      15000,
      (data) =>
        validateConfigureAck(data, buildConfigureExpectation(cfg, rev)),
      undefined,
      { expectedInstanceId: currentSidecarInstanceId }
    );
  } finally {
    activeManualConfigureCount = Math.max(0, activeManualConfigureCount - 1);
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
  const ack = await sendPiCommandWithAck(
    {
      type: "list_sessions",
      workspacePath: st.workspacePath,
      docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
    },
    15000,
    validateListSessionsAck,
    undefined,
    { expectedInstanceId: currentSidecarInstanceId }
  );
  applySessionsListToStore(ack.sessions);
}

export async function loadAgentSession(sessionId: string): Promise<void> {
  if (!isTauriRuntime() || !sessionId) return;
  const st = useAppStore.getState();
  const loadGen = ++sessionTransitionGeneration;
  inFlightSessionTransitions += 1;
  let createdReqId: string | null = null;
  try {
    await ensurePiSidecarWired();
    if (sessionTransitionGeneration !== loadGen) {
      return;
    }
    const targetInstanceId = currentSidecarInstanceId;
    const ack = await sendPiCommandWithAck(
      {
        type: "load_session",
        workspacePath: st.workspacePath,
        sessionId,
      },
      15000,
      (data) => validateLoadSessionAck(data, sessionId),
      undefined,
      {
        expectedInstanceId: targetInstanceId,
        onRequestCreated: (reqId) => {
          createdReqId = reqId;
          inFlightLoadSessionOps.set(reqId, {
            requestId: reqId,
            sessionId,
            generation: loadGen,
            instanceId: targetInstanceId,
          });
        },
      }
    );
    if (sessionTransitionGeneration === loadGen) {
      useAppStore.getState().setActiveSessionId(ack.sessionId);
    }
  } finally {
    if (createdReqId) {
      inFlightLoadSessionOps.delete(createdReqId);
    }
    inFlightSessionTransitions = Math.max(0, inFlightSessionTransitions - 1);
  }
}

export async function deleteAgentSession(
  sessionId: string,
  docOnly?: boolean
): Promise<boolean> {
  if (docOnly !== undefined) {
    lastSessionDocOnly = docOnly;
  }
  if (!isTauriRuntime() || !sessionId) return false;
  const st = useAppStore.getState();
  const previousActiveSessionId = st.activeSessionId;
  const workspacePath = st.workspacePath;
  const deleteGen = ++sessionTransitionGeneration;
  const wasActiveAtStart = previousActiveSessionId === sessionId;
  inFlightSessionTransitions += 1;
  let ack: DeleteSessionAckData;
  try {
    await ensurePiSidecarWired();
    ack = await sendPiCommandWithAck(
      {
        type: "delete_session",
        workspacePath,
        sessionId,
        docKey: lastSessionDocOnly ? getCurrentDocKey() : null,
      },
      15000,
      (data) => validateDeleteSessionAck(data, sessionId),
      {
        pendingDelete: {
          deletedSessionId: sessionId,
          previousActiveSessionId,
          workspacePath,
          generation: deleteGen,
        },
      },
      { expectedInstanceId: currentSidecarInstanceId }
    );
  } catch (err) {
    useAppStore
      .getState()
      .showToast(
        "error",
        `删除会话失败（当前对话未清空）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    return false;
  } finally {
    inFlightSessionTransitions = Math.max(0, inFlightSessionTransitions - 1);
  }

  pendingUnknownDeleteSessions.delete(sessionId);
  if (ack.sessions !== undefined) {
    applySessionsListToStore(ack.sessions);
  } else {
    const curSessions = useAppStore.getState().sessions;
    useAppStore
      .getState()
      .setSessions(
        curSessions.filter((s) => s.sessionId !== ack.deletedSessionId)
      );
  }

  // Atomically clear old messages & bind nextActiveSessionId using BOTH
  // operation generation AND ACK's { deletedSessionId, nextActiveSessionId }.
  // This handles the real server event order (state(newId) -> sessions_list ->
  // command_result ACK) while refusing to clear a third session if the user
  // manually switched during the delete!
  const latest = useAppStore.getState();
  const wasDeletedActive =
    ack.nextActiveSessionId !== null ||
    wasActiveAtStart ||
    latest.activeSessionId === ack.deletedSessionId;
  const activeStillMatches =
    latest.activeSessionId === null ||
    latest.activeSessionId === ack.deletedSessionId ||
    (ack.nextActiveSessionId !== null &&
      latest.activeSessionId === ack.nextActiveSessionId);

  if (
    sessionTransitionGeneration === deleteGen &&
    wasDeletedActive &&
    activeStillMatches
  ) {
    activeAssistantMsgId = null;
    activeAssistantInstanceId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    latest.setQueuedSteerCount(0);
    latest.setAgentRunning(false, null);
    latest.setActiveSessionId(ack.nextActiveSessionId);
    latest.setMessages([]);
  }

  if (ack.listRefreshError) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已删除会话，但刷新会话列表失败（${ack.listRefreshError}），正在重新刷新`
      );
    void refreshAgentSessions().catch((refreshErr) => {
      console.warn(
        "[agentEngine] Retry refreshAgentSessions failed after delete_session:",
        refreshErr
      );
    });
  }
  return true;
}

export async function switchDocumentSession(
  docKey: string | null
): Promise<void> {
  if (docKey === lastTrackedDocKey) return;
  const prevDocKey = lastTrackedDocKey;
  lastTrackedDocKey = docKey;
  const switchGen = ++sessionTransitionGeneration;

  if (!isTauriRuntime()) {
    const store = useAppStore.getState();
    activeAssistantMsgId = null;
    activeAssistantInstanceId = null;
    needTurnParagraphBreak = false;
    pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
    store.setActiveSessionId(null);
    store.setMessages([]);
    return;
  }

  inFlightSessionTransitions += 1;
  try {
    await ensurePiSidecarWired();
    const ack = await sendPiCommandWithAck(
      { type: "reset", docKey },
      15000,
      (data) => validateResetAck(data, docKey),
      undefined,
      { expectedInstanceId: currentSidecarInstanceId }
    );
    if (sessionTransitionGeneration === switchGen) {
      const store = useAppStore.getState();
      activeAssistantMsgId = null;
      activeAssistantInstanceId = null;
      needTurnParagraphBreak = false;
      pendingNewAssistantBubble = false;
      store.setQueuedSteerCount(0);
      store.setAgentRunning(false, null);
      store.setActiveSessionId(ack.sessionId);
      store.setMessages([]);
      if (store.workspacePath) {
        try {
          await refreshAgentSessions();
        } catch (refreshErr) {
          console.warn(
            "[agentEngine] Failed to refresh sessions after switching document:",
            refreshErr
          );
          useAppStore
            .getState()
            .showToast(
              "error",
              `切换文档后刷新会话列表失败: ${
                refreshErr instanceof Error
                  ? refreshErr.message
                  : String(refreshErr)
              }`
            );
        }
      }
    }
  } catch (err) {
    if (sessionTransitionGeneration === switchGen) {
      lastTrackedDocKey = prevDocKey;
    }
    useAppStore
      .getState()
      .showToast(
        "error",
        `切换文档时重置 AI 会话失败（会话可能未同步）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    scheduleStateReconcileAfterUnknownOutcome(["reset"]);
  } finally {
    inFlightSessionTransitions = Math.max(0, inFlightSessionTransitions - 1);
  }
}

export async function testPiProviderConnection(
  cfg: ProviderConfig
): Promise<{ ok: boolean; message: string }> {
  const desktop = isTauriRuntime();
  const check = validateProviderExecution(cfg, {
    isDesktop: desktop,
    catalog: useAppStore.getState().providerCatalog,
    migrationPending: isStoredLegacyMigrationPending(),
  });

  if (!desktop) {
    if (!check.ok || !check.chatCompletionsUrl) {
      return {
        ok: false,
        message: check.reason || "浏览器预览模式不支持当前模型配置",
      };
    }
    const endpoint = assertSameOriginRequestUrl(
      check.chatCompletionsUrl,
      check.origin
    );
    const resp = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.apiKey.trim()
          ? { Authorization: `Bearer ${cfg.apiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: [{ role: "user", content: "OK" }],
        max_tokens: 5,
      }),
    });
    if (resp.redirected || (resp.status >= 300 && resp.status < 400)) {
      throw new Error("私有端点连接测试返回重定向，已拒绝跟随");
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return { ok: true, message: "浏览器直连测试成功 (OpenAI Completions)" };
  }

  if (!check.ok) {
    return {
      ok: false,
      message: check.reason || "当前模型配置未就绪",
    };
  }

  await ensurePiSidecarWired();
  const requestId = `conn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const initialInstanceId = currentSidecarInstanceId;
  return new Promise((resolve) => {
    const waiter = {
      instanceId: initialInstanceId as number | null,
      deliveryState: "pending" as "pending" | "delivered",
      resolve,
      timer: globalThis.setTimeout(() => {
        pendingConnTests.delete(requestId);
        resolve({ ok: false, message: "连接测试超时 (25s)" });
      }, 25000),
    };

    pendingConnTests.set(requestId, waiter);
    void piSendCommand(
      {
        type: "test_connection",
        requestId,
        mode: cfg.mode,
        provider: cfg.id || "anthropic",
        api: cfg.api || "openai-completions",
        baseUrl:
          cfg.mode === "custom" ? check.normalizedBaseUrl || cfg.baseUrl : "",
        apiKey: cfg.mode === "custom" ? cfg.apiKey : "",
        model: cfg.model,
      },
      initialInstanceId
    ).then(
      (deliveredId) => {
        const resolvedId =
          typeof deliveredId === "number" &&
          Number.isInteger(deliveredId) &&
          deliveredId > 0
            ? deliveredId
            : initialInstanceId ?? currentSidecarInstanceId;
        if (
          resolvedId !== null &&
          !isSidecarInstanceExited(resolvedId) &&
          (currentSidecarInstanceId === null ||
            resolvedId > currentSidecarInstanceId)
        ) {
          currentSidecarInstanceId = resolvedId;
        }
        if (!pendingConnTests.has(requestId)) {
          return;
        }
        waiter.instanceId = resolvedId;
        waiter.deliveryState = "delivered";
        if (resolvedId !== null && isSidecarInstanceExited(resolvedId)) {
          globalThis.clearTimeout(waiter.timer);
          pendingConnTests.delete(requestId);
          resolve({
            ok: false,
            message: `Pi Sidecar 实例 #${resolvedId} 连接已断开`,
          });
        }
      },
      (err) => {
        if (!pendingConnTests.has(requestId)) {
          return;
        }
        globalThis.clearTimeout(waiter.timer);
        pendingConnTests.delete(requestId);
        resolve({ ok: false, message: String(err) });
      }
    );
  });
}

export async function refreshPiProviders(): Promise<void> {
  if (!isTauriRuntime()) return;
  await ensurePiSidecarWired();
  await sendPiCommandWithAck(
    { type: "list_providers" },
    15000,
    validateListProvidersAck,
    undefined,
    { expectedInstanceId: currentSidecarInstanceId }
  );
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
  const generation = ++activeLoginGeneration;
  const targetInstanceId = currentSidecarInstanceId;
  const initialConfigSig = getProviderConfigSignature(
    useAppStore.getState().providerConfig
  );
  activeLoginIntent = {
    loginId,
    generation,
    activationVersion: configActivationVersion,
    initialConfigSig,
    providerId,
    authType,
    instanceId: targetInstanceId,
  };
  useAppStore.getState().setAuthFlow({
    loginId,
    providerId,
    providerName,
    progressMessages: ["正在初始化认证流程..."],
    status: "running",
  });
  try {
    await piSendCommand(
      {
        type: "login_start",
        loginId,
        providerId,
        authType,
      },
      targetInstanceId
    );
  } catch (err) {
    if (
      activeLoginIntent?.loginId === loginId &&
      activeLoginIntent?.generation === generation
    ) {
      activeLoginIntent = null;
    }
    useAppStore.getState().setAuthFlow((prev) =>
      prev?.loginId === loginId
        ? {
            ...prev,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          }
        : prev
    );
    throw err;
  }
}

export async function respondPiLoginPrompt(
  promptId: string,
  value?: string,
  cancelled?: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  const targetInstanceId =
    activeLoginIntent?.instanceId ?? currentSidecarInstanceId;
  useAppStore.getState().setAuthFlow((prev) =>
    prev ? { ...prev, prompt: undefined } : prev
  );
  await piSendCommand(
    {
      type: "login_prompt_response",
      promptId,
      value,
      cancelled,
    },
    targetInstanceId
  );
}

export async function cancelPiLogin(): Promise<void> {
  const flow = useAppStore.getState().authFlow;
  const targetInstanceId =
    activeLoginIntent?.instanceId ?? currentSidecarInstanceId;
  // Advance login generation immediately so any in-flight completion for the
  // cancelled loginId is ignored even before sidecar processes login_cancel.
  activeLoginGeneration += 1;
  activeLoginIntent = null;
  useAppStore.getState().setAuthFlow(null);
  if (
    flow &&
    isTauriRuntime() &&
    targetInstanceId !== null &&
    !isSidecarInstanceExited(targetInstanceId)
  ) {
    try {
      await piSendCommand(
        { type: "login_cancel", loginId: flow.loginId },
        targetInstanceId
      );
    } catch (err) {
      console.warn("[agentEngine] cancelPiLogin send failed:", err);
    }
  }
}

export interface LogoutResult {
  removed: boolean;
  reason: "deleted" | "not_found" | "type_mismatch";
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export interface SetApiKeyResult {
  providerId: string;
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export interface ClearApiKeyResult {
  providerId: string;
  removed: boolean;
  preservedEnv: boolean;
  reason:
    | "key_cleared_env_preserved"
    | "deleted"
    | "not_found"
    | "type_mismatch";
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export async function logoutPiProvider(
  providerId: string,
  authType?: "oauth" | "api_key"
): Promise<LogoutResult> {
  if (!isTauriRuntime()) {
    throw new Error("本地凭证注销仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "logout",
      providerId,
      ...(authType ? { authType } : {}),
    },
    15000,
    validateLogoutAck
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `凭证变更已落盘，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after logout:",
        err
      );
    });
    return result;
  }
  const msg =
    result.reason === "type_mismatch"
      ? `${providerId} 当前凭证类型已变更，未执行误删`
      : !result.removed
      ? `${providerId} 无可清除的本地凭证`
      : authType === "oauth"
      ? `已退出 ${providerId} 订阅账号登录`
      : authType === "api_key"
      ? `已清除 ${providerId} 本地 API Key`
      : `已注销 ${providerId} 本地凭证`;
  useAppStore.getState().showToast("info", msg);
  return result;
}

export async function setPiProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<SetApiKeyResult> {
  if (!isTauriRuntime()) {
    throw new Error("内置 API 服务商密钥保存仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "set_api_key",
      providerId,
      apiKey,
    },
    15000,
    (data) => validateSetApiKeyAck(data, providerId)
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已提交 ${providerId} 凭证至 auth.json，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after set_api_key:",
        err
      );
    });
    return result;
  }
  useAppStore
    .getState()
    .showToast(
      "success",
      result.cleared
        ? `已清除 ${providerId} 手动 API Key`
        : `已保存 ${providerId} API Key 至 auth.json`
    );
  return result;
}

export async function clearPiProviderApiKey(
  providerId: string
): Promise<ClearApiKeyResult> {
  if (!isTauriRuntime()) {
    throw new Error("内置 API 服务商密钥清除仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "clear_api_key",
      providerId,
    },
    15000,
    (data) => validateClearApiKeyAck(data, providerId)
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已提交清除 ${providerId} API Key，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after clear_api_key:",
        err
      );
    });
    return result;
  }
  const msg =
    result.reason === "type_mismatch"
      ? `${providerId} 当前凭证类型已变更，未执行误删`
      : result.reason === "key_cleared_env_preserved"
      ? result.removed
        ? `已清除 ${providerId} 手动 API Key（已保留本地身份/环境配置）`
        : `${providerId} 无手动 API Key 可清除（已保留本地身份/环境配置）`
      : result.removed
      ? `已清除 ${providerId} 本地 API Key`
      : `${providerId} 无可清除的本地 API Key`;
  useAppStore.getState().showToast("info", msg);
  return result;
}

export async function stopAgentExecution(): Promise<void> {
  const { setAgentRunning } = useAppStore.getState();
  if (isTauriRuntime()) {
    const abortInstanceId = activeAssistantInstanceId ?? currentSidecarInstanceId;
    if (abortInstanceId !== null && !isSidecarInstanceExited(abortInstanceId)) {
      try {
        await piSendCommand({ type: "abort" }, abortInstanceId);
      } catch (err) {
        console.warn("[agentEngine] abort send failed:", err);
      }
    }
    setAgentRunning(false, null);
    return;
  }
  const controller = activeBrowserAbortController;
  activeBrowserAbortController = null;
  setAgentRunning(false, null);
  if (controller) {
    controller.abort();
  }
}

export async function steerAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const targetInstanceId = activeAssistantInstanceId ?? currentSidecarInstanceId;
  if (targetInstanceId === null || isSidecarInstanceExited(targetInstanceId)) {
    throw new Error(
      `[SIDECAR_INSTANCE_MISMATCH] 当前运行实例 #${targetInstanceId ?? 0} 已退出，无法发送 steer 指令`
    );
  }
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
  await piSendCommand({ type: "steer", message: trimmed }, targetInstanceId);
}

export async function followUpAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const targetInstanceId = activeAssistantInstanceId ?? currentSidecarInstanceId;
  if (targetInstanceId === null || isSidecarInstanceExited(targetInstanceId)) {
    throw new Error(
      `[SIDECAR_INSTANCE_MISMATCH] 当前运行实例 #${targetInstanceId ?? 0} 已退出，无法发送 follow_up 指令`
    );
  }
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
  await piSendCommand({ type: "follow_up", message: trimmed }, targetInstanceId);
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
  await sendPiCommandWithAck(
    { type: "compact" },
    30000,
    validateCompactAck,
    undefined,
    { expectedInstanceId: currentSidecarInstanceId }
  );
}

export async function resetAgentSession(): Promise<boolean> {
  const store = useAppStore.getState();
  if (!isTauriRuntime()) {
    sessionTransitionGeneration += 1;
    const controller = activeBrowserAbortController;
    activeBrowserAbortController = null;
    if (controller) {
      controller.abort();
    }
    store.clearMessages();
    store.setActiveSessionId(null);
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
    activeAssistantMsgId = null;
    activeAssistantInstanceId = null;
    pendingNewAssistantBubble = false;
    return true;
  }

  const resetGen = ++sessionTransitionGeneration;
  const expectedDocKey = getCurrentDocKey();
  inFlightSessionTransitions += 1;
  try {
    await ensurePiSidecarWired();
    const ack = await sendPiCommandWithAck(
      { type: "reset", docKey: expectedDocKey },
      15000,
      (data) => validateResetAck(data, expectedDocKey),
      undefined,
      { expectedInstanceId: currentSidecarInstanceId }
    );
    // Clear UI messages ONLY AFTER backend reset ACK confirms completion!
    if (sessionTransitionGeneration === resetGen) {
      const latest = useAppStore.getState();
      activeAssistantMsgId = null;
      activeAssistantInstanceId = null;
      needTurnParagraphBreak = false;
      pendingNewAssistantBubble = false;
      latest.setQueuedSteerCount(0);
      latest.setAgentRunning(false, null);
      latest.clearMessages();
      latest.setActiveSessionId(ack.sessionId);
    }
    return true;
  } catch (err) {
    useAppStore
      .getState()
      .showToast(
        "error",
        `重置会话失败（当前对话未清空，后端可能未同步）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    return false;
  } finally {
    inFlightSessionTransitions = Math.max(0, inFlightSessionTransitions - 1);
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
  if (promptStartInFlight) {
    return;
  }
  const desktop = isTauriRuntime();
  const preflight = validateProviderExecution(store.providerConfig, {
    isDesktop: desktop,
    catalog: store.providerCatalog,
    migrationPending: isStoredLegacyMigrationPending(),
  });
  if (!preflight.ok) {
    store.showToast(
      desktop ? "info" : "error",
      preflight.reason || "请先完成模型与账号配置"
    );
    store.setSettingsOpen(true);
    return;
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
    isStreaming: !desktop,
  });

  // Primary path: Pi Agent Sidecar via Tauri JSONL RPC
  if (desktop) {
    promptStartInFlight = true;
    sessionTransitionGeneration += 1;
    let promptStartedOnServer = false;
    try {
      await ensurePiSidecarWired();
      const targetInstanceId = currentSidecarInstanceId;
      if (
        targetInstanceId === null ||
        isSidecarInstanceExited(targetInstanceId)
      ) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] Pi Sidecar 实例 #${targetInstanceId ?? 0} 不可用，已拒绝发送 prompt`
        );
      }
      const latestCfg = useAppStore.getState().providerConfig;
      const cfgRev = allocateNextConfigRevision();
      const cfgAck = await sendPiCommandWithAckMeta(
        buildConfigureCommand(latestCfg, cfgRev),
        15000,
        (data) =>
          validateConfigureAck(data, buildConfigureExpectation(latestCfg, cfgRev)),
        undefined,
        { expectedInstanceId: targetInstanceId }
      );
      const confirmedInstanceId = cfgAck.instanceId ?? targetInstanceId;
      const confirmedConfigRevision = cfgAck.data.configRevision;
      if (
        confirmedInstanceId === null ||
        isSidecarInstanceExited(confirmedInstanceId) ||
        currentSidecarInstanceId !== confirmedInstanceId
      ) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] 已确认配置的 Sidecar 实例 #${confirmedInstanceId ?? 0} 已退出或变更，已拒绝向未配置的新实例发送 prompt`
        );
      }
      const promptAck = await sendPiCommandWithAckMeta(
        {
          type: "prompt",
          message: userPrompt,
          systemPrompt: buildSystemPrompt(),
          expectedConfigRevision: confirmedConfigRevision,
        },
        15000,
        (data) =>
          validatePromptAck(data, {
            configRevision: confirmedConfigRevision,
            mode: cfgAck.data.mode,
            model: cfgAck.data.model,
          }),
        undefined,
        {
          expectedInstanceId: confirmedInstanceId,
          onAckValidated: (_ackData, ackInstanceId) => {
            if (ackInstanceId !== confirmedInstanceId) {
              return;
            }
            promptStartedOnServer = true;
            activeAssistantMsgId = assistantMsgId;
            activeAssistantInstanceId = ackInstanceId;
            needTurnParagraphBreak = false;
            pendingNewAssistantBubble = false;
            const latestStore = useAppStore.getState();
            latestStore.updateMessage(assistantMsgId, { isStreaming: true });
            latestStore.setAgentRunning(true, `pi-${Date.now()}`);
          },
        }
      );
      const deliveredId = promptAck.instanceId ?? confirmedInstanceId;
      if (deliveredId !== confirmedInstanceId) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] prompt 投递目标实例 #${deliveredId} 与已确认配置的实例 #${confirmedInstanceId} 不一致`
        );
      }
      if (!promptStartedOnServer) {
        promptStartedOnServer = true;
        activeAssistantMsgId = assistantMsgId;
        activeAssistantInstanceId = deliveredId;
        needTurnParagraphBreak = false;
        pendingNewAssistantBubble = false;
        const latestStore = useAppStore.getState();
        latestStore.updateMessage(assistantMsgId, { isStreaming: true });
        latestStore.setAgentRunning(true, `pi-${Date.now()}`);
      }
    } catch (e) {
      const latestStore = useAppStore.getState();
      latestStore.updateMessage(assistantMsgId, {
        error: e instanceof Error ? e.message : String(e),
        isStreaming: false,
      });
      if (activeAssistantMsgId === assistantMsgId) {
        activeAssistantMsgId = null;
        activeAssistantInstanceId = null;
      }
      if (promptStartedOnServer) {
        latestStore.setAgentRunning(false, null);
      }
    } finally {
      promptStartInFlight = false;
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

        const outcome = await executeTool(tc.name, tc.arguments);
        allToolLogs[logIdx] = {
          ...allToolLogs[logIdx],
          resultPreview: outcome.result.slice(0, 180),
          status: outcome.isError ? "error" : "done",
        };
        useAppStore.getState().updateMessage(assistantMsgId, {
          tools: [...allToolLogs],
        });

        historyMsgs.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: outcome.result,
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

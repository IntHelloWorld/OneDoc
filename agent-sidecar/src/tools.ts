import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { emitEvent, type RpcEvent } from "./protocol.js";

export interface HostToolOutcome {
  result: string;
  isError: boolean;
}

interface PendingToolCall {
  resolve: (outcome: HostToolOutcome) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class HostToolBridge {
  private pending = new Map<string, PendingToolCall>();

  constructor(private readonly emit: (ev: RpcEvent) => void = emitEvent) {}

  callHostTool(
    callId: string,
    name: string,
    args: unknown,
    signal?: AbortSignal,
    timeoutMs = 60000
  ): Promise<HostToolOutcome> {
    if (signal?.aborted) {
      return Promise.reject(new Error("工具调用已取消"));
    }

    return new Promise<HostToolOutcome>((resolve, reject) => {
      const cleanup = () => {
        const entry = this.pending.get(callId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(callId);
        }
        signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(new Error("工具执行被用户中断"));
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`宿主工具 ${name} 响应超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(callId, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
        timer,
      });

      signal?.addEventListener("abort", onAbort, { once: true });

      this.emit({
        type: "tool_call_request",
        callId,
        name,
        args: args ?? {},
      });
    });
  }

  resolveHostResult(callId: string, result: string, isError = false): void {
    const entry = this.pending.get(callId);
    if (!entry) return;
    entry.resolve({ result, isError: Boolean(isError) });
  }
}

function makeHostTool(
  bridge: HostToolBridge,
  def: {
    name: string;
    label: string;
    description: string;
    parameters: Record<string, unknown>;
  }
): AgentTool<any> {
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    parameters: def.parameters,
    executionMode: "sequential",
    execute: async (
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal
    ): Promise<AgentToolResult<unknown>> => {
      try {
        const outcome = await bridge.callHostTool(
          toolCallId,
          def.name,
          params,
          signal
        );
        return {
          content: [{ type: "text", text: outcome.result }],
          details: outcome.isError
            ? { toolName: def.name, error: outcome.result }
            : { toolName: def.name },
          isError: outcome.isError,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
          details: { toolName: def.name, error: msg },
          isError: true,
        };
      }
    },
  };
}

export function createOneDocTools(bridge: HostToolBridge): AgentTool<any>[] {
  return [
    makeHostTool(bridge, {
      name: "od_tree",
      label: "读取文档章节大纲",
      description:
        "【首选】获取当前 .od/语义文档的虚拟章节大纲（含每节 sectionId、计算后的 displayNumber、标题、起止行号、块数、字数）、总行数、文档版本号 docRevision、内嵌图片资产文件名清单，以及绑定模板名称、类别与多级标题自动编号状态（numberingEnabled 等）。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "od_read",
      label: "读取文档 XML 切片",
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
    }),
    makeHostTool(bridge, {
      name: "od_search",
      label: "搜索当前文档内容",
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
    }),
    makeHostTool(bridge, {
      name: "od_edit",
      label: "精准批量编辑文档 XML",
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
    }),
    makeHostTool(bridge, {
      name: "od_write",
      label: "起草或整章重写 XML",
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
    }),
    makeHostTool(bridge, {
      name: "inspect_style_profile",
      label: "查看样式规范",
      description:
        "查看当前激活的 StyleProfile 排版规范（页面边距、字体字号、行距、缩进、编号规则、表格风格及可用样式 ID）。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "list_workspace_files",
      label: "列出工作区文件",
      description:
        "列出当前本地工作区中的全部支持文件（.od / .docx / .md / .txt / .json / .pdf）。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "read_workspace_file",
      label: "读取参考文件",
      description:
        "读取工作区中指定文件的内容（自动解析 .od / .docx / .pdf / .md / .txt / .json 可读文本，支持 offset/limit 分段读取）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径或工作区相对路径" },
          offset: { type: "number", description: "起始字符偏移量（可选，默认 0）" },
          limit: { type: "number", description: "最大读取字符数（可选，默认 12000）" },
        },
        required: ["path"],
      },
    }),
    makeHostTool(bridge, {
      name: "search_workspace",
      label: "搜索工作区",
      description:
        "在当前工作区的文档文件（.od / .docx / .md / .txt / .json / .pdf）中全文检索关键词，返回匹配行号与上下文片段。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词或短语" },
          maxResults: {
            type: "number",
            description: "最大返回命中条数（可选，默认 30）",
          },
        },
        required: ["query"],
      },
    }),
    makeHostTool(bridge, {
      name: "update_style_profile",
      label: "调整文档样式",
      description:
        "切换当前文档绑定的样式模板（styleId）或仅对当前文档微调覆写参数（正文字号、中文字体、行距、首行缩进、表格风格、编号管理开关），不会污染本机全局模板库。",
      parameters: {
        type: "object",
        properties: {
          styleId: { type: "string", description: "切换到指定样式模板 ID（可选）" },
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
    }),
    makeHostTool(bridge, {
      name: "lint_document",
      label: "文档排版质检",
      description:
        "检查当前文档的标题层级、编号规范合规性、过期交叉引用、图表序号、表格列数一致性、空块、公文规范及系统字体安装情况；可选自动修复。",
      parameters: {
        type: "object",
        properties: {
          autoFix: {
            type: "boolean",
            description: "是否自动修复可自动处理的格式问题（可选）",
          },
          checkFonts: {
            type: "boolean",
            description: "是否检查当前样式中英文字体在系统中的安装状态（可选）",
          },
        },
      },
    }),
    makeHostTool(bridge, {
      name: "inspect_docx_structure",
      label: "检查 DOCX 段落结构",
      description:
        "读取外部只读 .docx 文件的段落索引、文本内容、样式 ID、是否在表格中及是否包含绘图对象，用于后续无损修订或批注。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: ".docx 文件绝对路径或工作区相对路径" },
          startIndex: { type: "number", description: "起始段落索引（可选，默认 0）" },
          limit: { type: "number", description: "最多返回的段落条数（可选）" },
        },
        required: ["path"],
      },
    }),
    makeHostTool(bridge, {
      name: "patch_existing_docx",
      label: "无损修订已有 DOCX",
      description:
        "在不破坏原 .docx 样式、页眉页脚、主题与嵌入图片的前提下，按段落索引生成独立修订副本（支持 Track Changes 修订痕迹、查找替换、插入、删除段落及添加 Word 批注）。",
      parameters: {
        type: "object",
        properties: {
          sourcePath: {
            type: "string",
            description: "源 .docx 文件绝对路径或工作区相对路径",
          },
          outputPath: {
            type: "string",
            description: "输出 .docx 路径（可选，默认生成 _patched.docx）",
          },
          author: {
            type: "string",
            description: "修订或批注作者名称（可选，默认 OneDoc AI）",
          },
          operations: {
            type: "array",
            description: "修订与批注操作列表",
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
                  description: "修订操作类型",
                },
                paragraphIndex: {
                  type: "number",
                  description:
                    "目标段落索引（replace_paragraph / insert_after / delete_paragraph / add_comment 使用）",
                },
                newText: {
                  type: "string",
                  description: "替换后的新段落文本（replace_paragraph 时使用）",
                },
                find: {
                  type: "string",
                  description: "要查找的文本（find_replace 时使用）",
                },
                replace: {
                  type: "string",
                  description: "替换后的文本（find_replace 时使用）",
                },
                occurrence: {
                  type: "number",
                  description: "仅替换第 N 次匹配（1-based，find_replace 可选）",
                },
                text: {
                  type: "string",
                  description: "要插入的新段落文本（insert_after 时使用）",
                },
                styleId: {
                  type: "string",
                  description: "插入段落沿用的样式 ID（insert_after 可选）",
                },
                targetText: {
                  type: "string",
                  description: "批注锚定片段文本（add_comment 可选）",
                },
                comment: {
                  type: "string",
                  description: "批注正文（add_comment 时使用）",
                },
                author: {
                  type: "string",
                  description: "单条批注作者（add_comment 可选）",
                },
                asTrackChange: {
                  type: "boolean",
                  description: "是否以 Word 修订痕迹写入（默认 true）",
                },
              },
              required: ["op"],
            },
          },
        },
        required: ["sourcePath", "operations"],
      },
    }),
    makeHostTool(bridge, {
      name: "export_docx",
      label: "编译导出 DOCX",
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
    }),
    makeHostTool(bridge, {
      name: "export_pdf",
      label: "导出 PDF",
      description:
        "将当前文档按激活的样式方案导出为 PDF 文件（自动检测 LibreOffice / Word / Edge Headless，不可用时回退系统打印）。",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "可选输出文件名（如 汇报材料.pdf），不填则弹出保存对话框",
          },
        },
      },
    }),
  ];
}

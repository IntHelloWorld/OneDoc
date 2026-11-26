import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { emitEvent } from "./protocol.js";

interface PendingToolCall {
  resolve: (result: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class HostToolBridge {
  private pending = new Map<string, PendingToolCall>();

  callHostTool(
    callId: string,
    name: string,
    args: unknown,
    signal?: AbortSignal,
    timeoutMs = 60000
  ): Promise<string> {
    if (signal?.aborted) {
      return Promise.reject(new Error("工具调用已取消"));
    }

    return new Promise<string>((resolve, reject) => {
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

      emitEvent({
        type: "tool_call_request",
        callId,
        name,
        args: args ?? {},
      });
    });
  }

  resolveHostResult(callId: string, result: string, isError?: boolean): void {
    const entry = this.pending.get(callId);
    if (!entry) return;
    if (isError) {
      entry.reject(new Error(result));
    } else {
      entry.resolve(result);
    }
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
        const resultText = await bridge.callHostTool(
          toolCallId,
          def.name,
          params,
          signal
        );
        return {
          content: [{ type: "text", text: resultText }],
          details: { toolName: def.name },
          isError: resultText.includes('"error"'),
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
      name: "inspect_style_profile",
      label: "查看样式规范",
      description:
        "查看当前激活的 StyleProfile 排版规范（页面边距、字体字号、行距、缩进、编号规则、表格风格及可用样式 ID）。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "get_document_outline",
      label: "读取文档大纲",
      description: "获取当前文档的标题、样式 ID、各区块 ID 与摘要大纲。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "read_document_blocks",
      label: "读取文档区块",
      description: "读取当前文档中指定 blockIds 或指定索引区间的完整结构化块内容。",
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
    }),
    makeHostTool(bridge, {
      name: "list_workspace_files",
      label: "列出工作区文件",
      description:
        "列出当前本地工作区中的全部支持文件（.docx / .md / .txt / .pdf / .onedoc.json）。",
      parameters: { type: "object", properties: {} },
    }),
    makeHostTool(bridge, {
      name: "read_workspace_file",
      label: "读取参考文件",
      description:
        "读取工作区中指定文件的内容（自动解析 .docx / .pdf / .md / .txt / .onedoc.json 文本，支持 offset/limit 分段读取）。",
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
        "在当前工作区的文档文件（.onedoc.json / .docx / .md / .txt / .pdf）中全文检索关键词，返回匹配行号与上下文片段。",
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
      name: "replace_document",
      label: "生成/重构整篇文档",
      description:
        "生成或整体重构当前文档的内容块序列（由预览画布生成可视 Diff 供用户审核）。标题文本请勿手写编号前缀（如“一、”或“1.1”），编译器会根据样式配置自动生成。",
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
    }),
    makeHostTool(bridge, {
      name: "upsert_blocks",
      label: "局部更新区块",
      description:
        "在当前文档中局部替换区块、替换连续区块区间、在指定区块后插入新区块、追加到文末，或删除指定区块。",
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
            description: "目标区块 ID（replace / insert_after / 单块 delete 时使用）",
          },
          targetBlockIds: {
            type: "array",
            items: { type: "string" },
            description: "要批量删除的区块 ID 列表（delete 模式可选）",
          },
          startBlockId: {
            type: "string",
            description: "区间替换起始区块 ID（replace_range 时必填）",
          },
          endBlockId: {
            type: "string",
            description: "区间替换结束区块 ID（replace_range 时必填）",
          },
          blocks: {
            type: "array",
            description: "要写入的 DocBlock 数组（delete 模式可省略）",
            items: { type: "object" },
          },
        },
        required: ["summary", "mode"],
      },
    }),
    makeHostTool(bridge, {
      name: "update_style_profile",
      label: "调整文档样式",
      description:
        "切换预置样式方案（modern-report / gov-gbt9704 / academic-thesis / bid-proposal）或微调当前样式（如正文字号、中文字体、行距、表格风格、是否开启编号）。",
      parameters: {
        type: "object",
        properties: {
          styleId: { type: "string", description: "切换到指定样式 ID（可选）" },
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
            description: "是否启用标题自动编号（可选）",
          },
        },
      },
    }),
    makeHostTool(bridge, {
      name: "lint_document",
      label: "文档排版质检",
      description:
        "检查当前文档的标题层级、重复编号、图表序号、表格列数一致性、空块、公文规范及系统字体安装情况；可选自动修复。",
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
        "读取已有 .docx 文件的段落索引、文本内容、样式 ID、是否在表格中及是否包含绘图对象，用于后续原地修订或批注。",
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
        "在不破坏原 .docx 样式、页眉页脚、主题与嵌入图片的前提下，按段落索引原地替换段落、查找替换、插入段落、删除段落（默认记录为 Word 修订痕迹）或添加批注。",
      parameters: {
        type: "object",
        properties: {
          sourcePath: {
            type: "string",
            description: "源 .docx 文件绝对路径或工作区相对路径",
          },
          outputPath: {
            type: "string",
            description: "输出 .docx 路径（可选）",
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
      description: "将当前文档按激活的 StyleProfile 确定性编译导出为标准 .docx 文件。",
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
        "将当前文档按激活的 StyleProfile 导出为 PDF 文件（自动检测 LibreOffice / Word / Edge Headless，不可用时回退系统打印）。",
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

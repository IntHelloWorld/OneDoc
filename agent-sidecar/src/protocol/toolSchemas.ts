const EDIT_REVISION_RULE =
  "仅当 od_tree 含 writing 且 edits 使用 action 时才用 writing.revision。正文 XML 传 sectionId 时用 od_read 的 revision，否则用 docRevision。多正文禁止传 action。";

/**
 * Single Source of Truth for all 13 OneDoc Agent tool contracts.
 * Consumed by both `agent-sidecar/src/tools.ts` and the frontend via `@onedoc/agent-protocol`.
 */
export const ONEDOC_TOOL_DEFINITIONS = [
  {
    name: "od_tree",
    label: "读取文档章节大纲",
    description:
      "【首选】获取大纲、行号、docRevision 与资源清单。单正文 writing 提供 revision、填写项、重复行、可插入的目标和可复用表格版式。多正文另返回 targets 和 fields。章节和行号只定位，不授权。",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "od_read",
    label: "读取文档 XML 切片",
    description:
      "【首选】按 sectionId 或起止行号读取带行号的源码、节级 revision 与整篇 docRevision。多正文返回带原始 id 的源码、targets 和 fields，仅按允许的目标修改。普通文档返回无 id 的受限 XHTML。",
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
  {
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
  },
  {
    name: "od_edit",
    label: "精准批量编辑文档 XML",
    description:
      `【首选】整批提交审阅。多正文 multiBody=true 必须传顶层 expectedRevision，正文指定 ownerId 与 blockId，填写项单独用 fieldKey。${EDIT_REVISION_RULE}结构化填写、增行或建表的 action 不混用 XML 或 sectionId。普通文档不写 id，按唯一 oldText 或绝对行号编辑。行号必须提供 expectedRevision。`,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "本次修改的简短中文摘要" },
        edits: {
          type: "array",
          minItems: 1,
          description:
            "基于同一份原始快照的原子编辑列表（支持 1 至多项互不重叠替换）",
          items: {
            type: "object",
            properties: {
              action: { type:"string", enum:["field","rowValue","appendRow","newTable"],
                description:"仅 od_tree 含 writing 对象时使用，多正文禁止传 action。field 指定 fieldKey 和 newText，rowValue 另传 blockId 与 rowId。appendRow 指定 blockId，可附 values。newTable 传 afterBlockId、layoutId、headers、rows，可附 caption。" },
              rowId: { type:"string",description:"来自 writing.rowPatterns 的已有行标识" },
              values: { type:"array", items:{type:"object",additionalProperties:false,properties:{
                fieldKey:{type:"string"},newText:{type:"string"},
              },required:["fieldKey","newText"]} },
              afterBlockId: { type:"string", description:"writing.targets 中 canInsertAfter 为真的正文块" },
              layoutId: { type:"string", description:"来自 writing.tableLayouts" },
              headers: { type:"array",items:{type:"string"} },
              rows: { type:"array",items:{type:"array",items:{type:"string"}} },
              caption: { type:"string" },
              ownerId: { type: "string", description: "多正文可写区域标识，配合 blockId 使用" },
              blockId: { type: "string", description: "多正文中限定本项匹配的唯一块标识" },
              fieldKey: { type: "string", description: "独立填写项键，只与纯文本 newText 配合，更新所有联动位置" },
              oldText: {
                type: "string",
                description:
                  "待替换的原始 XML 片段（不含行号前缀，多正文须在指定块内唯一匹配，普通文档须在目标节或全文中唯一匹配；可与 startLine/endLine 配合校验）",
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
                  "替换片段。删除文字显式传空字符串。多正文保留原有标识及标记，普通文档禁止写 id，填写值传单行纯文本",
              },
            },
            anyOf: [
              { required:["newText"] },
              { required:["action","blockId"], properties:{action:{enum:["appendRow"]}} },
              { required:["action","afterBlockId","layoutId","headers","rows"], properties:{action:{enum:["newTable"]}} },
            ],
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
            `多正文或按行编辑时必填。${EDIT_REVISION_RULE}`,
        },
      },
      required: ["summary", "edits"],
    },
  },
  {
    name: "od_write",
    label: "起草或整章重写 XML",
    description:
      "【首选】按完整源码或 sectionId 起草，提交审阅。多正文必须传 ownerId 与 expectedRevision，逐字保留区域、原有 id、块类型和顺序，只改所选可写区域。普通文档用无 id 的 od-doc 或章节片段，不写细节样式。",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "本次起草或整章重写的简短中文摘要" },
        ownerId: { type: "string", description: "多正文必填，仅授权修改此可写区域" },
        xml: {
          type: "string",
          description:
            "普通文档传完整 od-doc 或章节片段。多正文传 od_read 的规范源码（去行号、保留缩进、标识和换行）",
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
  {
    name: "inspect_style_profile",
    label: "查看样式规范",
    description:
      "查看当前激活的 StyleProfile 排版规范（页面边距、字体字号、行距、缩进、编号规则、表格风格及可用样式 ID）。",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "list_workspace_files",
    label: "列出工作区文件",
    description:
      "列出当前本地工作区中的全部支持文件（.od / .docx / .md / .txt / .json / .pdf）。",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "read_workspace_file",
    label: "读取参考文件",
    description:
      "读取工作区中指定文件的内容（自动解析 .od / .docx / .pdf / .md / .txt / .json 可读文本），支持 offset/limit 分段读取大文件。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件绝对路径或工作区相对路径" },
        offset: { type: "number", description: "起始字符偏移量（可选，默认 0）" },
        limit: { type: "number", description: "最大读取字符数（可选，默认 12000）" },
      },
      required: ["path"],
    },
  },
  {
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
  },
  {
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
  },
  {
    name: "lint_document",
    label: "文档排版质检",
    description:
      "对当前文档执行智能排版合规检查（标题跳级、编号规范合规性、过期交叉引用、图表题注序列、表格列数一致性、空块、公文 GB/T 9704 规范、推荐目录及系统字体安装情况）；可选自动修复。",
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
  },
  {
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
  },
  {
    name: "export_pdf",
    label: "导出 PDF",
    description:
      "将当前文档按激活的样式方案导出为 PDF，依次尝试 Word COM、LibreOffice、无头 Edge 或 Chrome，均不可用时可转用系统打印。含填写项时禁止转用系统打印。含静态绘图时必须使用 Word 或 LibreOffice。",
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
] as const;

export type OneDocToolDefinition = (typeof ONEDOC_TOOL_DEFINITIONS)[number];

export type OneDocToolName = OneDocToolDefinition["name"];

export const ONEDOC_TOOL_NAMES: readonly OneDocToolName[] =
  ONEDOC_TOOL_DEFINITIONS.map((tool) => tool.name);

export interface OpenAiFunctionToolSchema {
  type: "function";
  function: {
    name: OneDocToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export function toOpenAiToolSchemas(): OpenAiFunctionToolSchema[] {
  return ONEDOC_TOOL_DEFINITIONS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as unknown as Record<string, unknown>,
    },
  }));
}

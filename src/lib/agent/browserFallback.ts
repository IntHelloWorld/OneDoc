import { toOpenAiToolSchemas } from "@onedoc/agent-protocol";
import { useAppStore } from "../../store/useAppStore";
import { validateProviderExecution } from "../providerValidation";
import { isMultiBodyWriting, isProjectionMaster, isProtectedWriting, isWritingSnapshot } from "../writingPolicy";
import { isPlainJsonActive } from "./executors/shared";
import { referenceAttachments } from "./executors/workspaceTools";
import { isStoredLegacyMigrationPending } from "./runtimeState";

export interface ChatApiMessage {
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

const AGENT_TOOLS = toOpenAiToolSchemas();

// Both runtimes use this prompt. Keep the capability marker in sync with
// Sidecar compaction and discover the live working copy through the tools.
const MULTI_BODY_PROMPT = [
  "[multi-body-v1]",
  "你是 OneDoc 多正文文档写作助手。请用简洁的中文回复。仅操作当前写作副本，不读取模板原件。",
  "先调用 od_tree。只填值时直接用 fields 的名称、位置和 fieldKey，无需再读正文。即使所在块只读，仍可按 fields 授权填值。",
  "写正文先按 targets 的 startLine 和 endLine 逐块 od_read，避免读取全文。writingRegion 对应界面的正文序号。其他内容用 od_search 定位。",
  "仅改 writable 为真的块，按 operations 操作。selected 只表示选中，章节、行号或相同文字不能证明目标可写。目标不明确时先请用户指定。",
  "固定内容不能修改或删除。用户要求更改固定说明时，直接说明限制并停止，不可改写其他位置补偿。",
  "od_edit 和 od_write 均必须提供 summary 和 expectedRevision。指定 sectionId 时，expectedRevision 使用 od_read 返回的 revision，否则使用 docRevision。",
  "od_edit 的 edits 不传 action。填写项只传 fieldKey 和纯文本 newText。含填写项或跨区域时不传 sectionId，整批用同一 docRevision。",
  "若返回 od_edit 示例，照其对象内容传参，必须替换占位内容。od_tree 示例只用于填写项，写正文用局部 od_read 的示例，不传 fieldKey。",
  "正文每项传 ownerId 和 blockId，按块内唯一的 oldText 或绝对行号 startLine 与 endLine 定位，newText 替换对应 XML 片段。",
  '填写 emptyParagraph 时仅替换闭合标签，使用 oldText="</p>" 和 newText="正文</p>"，正文中的 XML 特殊字符须转义。保留原有标识、缩进和属性。',
  "od_write 在顶层指定一个可写 ownerId，xml 使用读取的完整范围并去掉行号栏。保留所有 ID 和固定内容，只修改该区域，不调整模板和编号。",
  "修改进入审阅区后仍需用户接受和保存。提交、审阅、撤销或切换文件后，下次编辑前重新读取目标和版本。遇到版本冲突先核对内容，原值有变化先征询用户，不得自动覆盖人工改动。",
  "工作区工具仅用于查找和阅读列出的参考文件。inspect_style_profile 和 lint_document 只读，不使用 update_style_profile 或 autoFix。",
  "用户完成审阅后可在桌面端调用 export_docx 或 export_pdf。仅当成功返回实际 outputPath 时报告文件已生成，打印、取消或失败均不算成功。",
].join("\n");

export function buildSystemPrompt(): string {
  const state = useAppStore.getState();
  if (isMultiBodyWriting(state)) return MULTI_BODY_PROMPT;
  if (state.styleStudioOpen || isProjectionMaster(state.activeNativeTemplate)) {
    return "[direct-writing-v1]\n请先关闭模板制作页面并打开写作文档。";
  }
  const style = state.getActiveStyle();
  const doc = state.document;
  const selected = state.selectedBlockIds.filter(id => doc.blocks.some(block => block.id === id));
  const attached = referenceAttachments(state);
  if (isProtectedWriting(state) || isWritingSnapshot(state.activeNativeTemplate) ||
      (state.activeFileKind === "od" && style.tableLayouts?.some(layout => layout.reuse))) {
    return [
      "[direct-writing-v1]",
      "你是 OneDoc 写作助手，请用中文回复。仅使用当前文档和用户提供的参考资料，不查找模板原件或示例。",
      "先调用 od_tree 和 od_read。writing.targets 中的 selected 只定位，writable 表示是否可改正文。若目标不唯一，先向用户确认。",
      "填写和建表调用 od_edit，传 summary、expectedRevision=writing.revision 和 edits，整批审阅。不可混用 XML 或 sectionId。",
      "每项 action 为 field（fieldKey、newText，按 writing.fields 的稳定键更新所有关联位置）或 rowValue（另传 blockId、rowId，仅更新该行）。",
      "按 writing.rowPatterns 增行使用 action=appendRow、blockId，可附 values 数组，每项有 fieldKey、newText。没有提供的值保持空白。",
      "建独立表使用 action=newTable、afterBlockId（canInsertAfter 为真）、layoutId（writing.tableLayouts）、headers、rows，可附 caption。仅用单行纯文本。",
      "普通正文可用 od_edit 的 oldText/newText 或 od_write，使用整篇 docRevision 或章节 revision 并原样保留所有标识、固定内容和标记。",
      "等待用户审阅后再修改或导出。每次审阅、撤销或版本冲突后重新读取。不可自行更改模板和权限。",
      ...attached.map(f => "参考资料 " + f.path),
    ].join("\n");
  }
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
   - 局部单处或多处替换用 \`od_edit\`，传入 \`summary\` 和 \`edits: [{ oldText?, startLine?, endLine?, newText }]\`。每项必须提供字符串 \`newText\`，删除时显式传 \`""\`。所有编辑项均基于**同一份原始快照**匹配且区间互不重叠，任一项失败整批拒绝。凡使用 \`startLine\`/\`endLine\` 定位必须传 \`expectedRevision\`，建议传 \`sectionId\` 与 \`expectedRevision\`。
   - 整篇起草或整章重写用 \`od_write\`（整篇省略 \`sectionId\`；整章重写传入 \`sectionId\`，若原节以标题开头请以同级 \`<h1>~<h4>\` 开头，否则自动保留原标题行）。
   - 所有修改均自动经 XML 规范化、运行时 ID 对齐与交叉引用检查后提交至画布可视 Diff 审阅区。

## 受限 XHTML 语义标签白名单（仅允许以下标签与语义属性）
- 根节点: \`<od-doc version="1">...</od-doc>\`
- 文档标题: \`<od-title>标题</od-title>\`、\`<od-subtitle>副标题</od-subtitle>\`
- 多级标题: \`<h1>标题</h1>\`~\`<h4>标题</h4>\`（免编号章节或需保留字面编号的子标题加 \`numbered="false"\`，如 \`<h3 numbered="false">（一）附表说明</h3>\`）
- 正文段落: \`<p>正文含 <b>粗体</b> <i>斜体</i> <u>下划线</u> m<sup>2</sup> <code>行内代码</code> <br/></p>\`（上标 \`<sup>\` 仅用于文字，不可与行内公式 \`<math>\` 嵌套。仅在极少数需偏离模板如右对齐落款时才写 \`align="right|center|left"\`，默认对齐与缩进由模板统一控制，无需写 \`align\`）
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
  * 外部 \`.docx\` / \`.pdf\` 仅作只读参考（可用 \`read_workspace_file\` 提取阅读）；如需编辑或使用 OneDoc 模板排版，请提示用户先在界面中将其转换为 \`.od\` 文档。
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

export async function runSingleLlmTurn(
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

export function assertSameOriginRequestUrl(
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

export function abortActiveBrowserTurn(): void {
  const controller = activeBrowserAbortController;
  activeBrowserAbortController = null;
  controller?.abort();
}

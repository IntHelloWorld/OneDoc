# OneDoc Agent 工具契约与排版质检规范

> 本文档是 OneDoc 15 个 Agent 工具契约、真实布尔 `isError` 宿主桥接协议、`.od` 五件套乐观锁与原子 MultiEdit 语义以及 `docLinter` 排版质检规则集的**唯一真相源（SSOT）**，核验基线为 [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts)、[tools.ts](../../agent-sidecar/src/tools.ts)、[toolRegistry.ts](../../src/lib/agent/toolRegistry.ts) 与 [docLinter.ts](../../src/lib/docLinter.ts)。Sidecar JSONL 传输帧、实例栅栏与三通道鉴权请见 [IPC_AND_SIDECAR_RPC.md](./IPC_AND_SIDECAR_RPC.md)；ODXML 标签白名单与 `DocBlock` 规格请见 [OD_FORMAT_AND_ODXML.md](./OD_FORMAT_AND_ODXML.md)。

---

## 1. 全量 Agent 工具契约（15 个工具）

### 1.1 自动校验工具索引

<!-- AUTO-GEN:AGENT-TOOLS -->
> **自动校验 Agent Tools 索引（共 15 项，按字母序）**：`export_docx` · `export_pdf` · `inspect_docx_structure` · `inspect_style_profile` · `lint_document` · `list_workspace_files` · `od_edit` · `od_read` · `od_search` · `od_tree` · `od_write` · `patch_existing_docx` · `read_workspace_file` · `search_workspace` · `update_style_profile`
<!-- /AUTO-GEN:AGENT-TOOLS -->

- **单源定义与编译期锁死**：全部 15 个工具在 [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts) 中通过 `ONEDOC_TOOL_DEFINITIONS as const` 统一声明，并导出 `OneDocToolName`、`ONEDOC_TOOL_NAMES` 与 `toOpenAiToolSchemas()`，经 `@onedoc/agent-protocol` 同时供 Sidecar（[tools.ts](../../agent-sidecar/src/tools.ts)）与前端消费；前端 [toolRegistry.ts](../../src/lib/agent/toolRegistry.ts) 通过 `TOOL_EXECUTORS: Record<OneDocToolName, ToolExecutor>` 在编译期穷举锁死全部 15 个执行器；`node scripts/verify-docs.mjs`（INV-2）校验代码定义与本文档双向一致。
- **安全隔离红线**：`read_local_image_data_uri` 仅限前端显式文件选择对话框调用，**严禁注册为 Agent 工具**；`od_tree` 仅返回 `assets/*` 文件名列表，严禁向模型暴露 Base64 图片载荷。

### 1.2 工具规格明细表

| 分组 | 工具名 | 中文标签 | 核心参数（`*` 为必填） | 运行边界与核心行为 |
| :--- | :--- | :--- | :--- | :--- |
| **`.od` 语义五件套** | `od_tree` | 读取文档章节大纲 | 无 | 拒外部只读 `.docx`/`.pdf` 及纯文本 `.json`；返回虚拟章节大纲（`sectionId`、计算后 `displayNumber`、起止行号、块数、字数）、`docRevision`、`totalLines`、`hasPendingDiff`、`assets`（仅文件名）与精简 `template` 元信息 |
| | `od_read` | 读取文档 XML 切片 | `sectionId?`, `startLine?`, `endLine?` | 拒只读文件；按章节或 1-based 行号区间返回带纯行号栏（`N: ...`）的受限 XHTML 切片、节级 `revision` 与整篇 `docRevision` |
| | `od_search` | 搜索当前文档内容 | `query*`, `regex?`, `caseSensitive?`, `maxResults?`（默认 30，上限 100） | 拒只读文件；在内存工作 AST（含未保存修改与待审阅 `pendingDiff`）中检索标题（含计算后编号）、正文/列表/引用/代码块/表格/图注/目录，返回 `line`/`sectionId`/`sectionTitle`/`snippet` 与 `docRevision` |
| | `od_edit` | 精准批量编辑文档 XML | `summary*`, `edits*`, `sectionId?`, `expectedRevision?` | 拒只读文件；单快照原子 MultiEdit（支持 `oldText` 与 `startLine/endLine` 定位），校验通过后提交画布 `PendingDiff` 审阅区（详见 §3） |
| | `od_write` | 起草或整章重写 XML | `summary*`, `xml*`, `sectionId?`, `expectedRevision?` | 拒只读文件；省略 `sectionId` 为整篇起草，指定 `sectionId` 为整章重写（自动保护原标题行），提交画布 `PendingDiff` 审阅区（详见 §3） |
| **样式与质检** | `inspect_style_profile` | 查看样式规范 | 无 | 返回当前生效 `activeStyle` 完整 `StyleProfile` 及全部 `availableStyles`（`id`/`name`/`category`） |
| | `update_style_profile` | 调整文档样式 | `styleId?`, `bodyFontZh?`, `bodySizePt?`, `bodyLineSpacingValue?`, `bodyFirstLineIndentChars?`, `tableStyle?`, `numberingEnabled?` | 切换绑定模板或仅对当前文档写入 RFC 6901 Overrides，绝不污染本机 `.ods` 全局样式库；覆写参数校验失败返回 `isError: true` |
| | `lint_document` | 文档排版质检 | `autoFix?`, `checkFonts?` | 拒只读文件；运行 `lintDocument`（可选调用 `check_installed_fonts`）；`autoFix: true` 时执行 `autoFixLintIssues` 并写入文档、刷新 `lintReport` 与回报 `staleReferences` |
| **工作区资料** | `list_workspace_files` | 列出工作区文件 | 无 | 展平当前工作区文件树，返回全部支持文件（`.od`/`.docx`/`.md`/`.txt`/`.json`/`.pdf`）路径与类型 |
| | `read_workspace_file` | 读取参考文件 | `path*`, `offset?`（默认 0）, `limit?`（默认 12000，夹紧 `[100, 50000]`） | 仅桌面端；按扩展名自动派发 `extract_od_text` / `extract_docx_text` / `extract_pdf_text` / `read_text_file` 并返回分段切片及 `hasMore`/`truncated` |
| | `search_workspace` | 搜索工作区 | `query*`, `maxResults?`（默认 30） | 仅桌面端且需已打开工作区；调用 Rust `search_workspace` 跨多格式全文检索 |
| **外部 DOCX 无损修订** | `inspect_docx_structure` | 检查 DOCX 段落结构 | `path*`, `startIndex?`（默认 0）, `limit?`（默认 80，夹紧 `[1, 200]`） | 仅桌面端；调用 `inspect_docx_paragraphs` 分页返回段落索引、文本、`styleId`、`inTable`、`hasDrawing` |
| | `patch_existing_docx` | 无损修订已有 DOCX | `sourcePath*`, `operations*`, `outputPath?`（默认 `_patched.docx`）, `author?`（默认 `"OneDoc AI"`） | 仅桌面端；规范化 5 种 `DocxPatchOperation` 调用 `patch_docx` 输出独立修订副本（保留原样式/主题/媒体），随后刷新工作区文件树 |
| **终稿导出** | `export_docx` | 编译导出 DOCX | `filename?` | 调用 `store.exportActiveDocx` 确定性编译导出；未给 `filename` 时弹系统保存框，取消则返回 `isError: true` |
| | `export_pdf` | 导出 PDF | `filename?` | 调用 `store.exportActivePdf`；`res.ok || res.fallbackPrint` 为成功，用户取消或引擎失败返回 `isError: true` |

---

## 2. 真实布尔 `isError` 语义与宿主桥接

OneDoc 工具调用采用 **Sidecar 调度 + 宿主执行 + 显式布尔错误态** 链路，**严禁**下游通过正则猜测返回文本是否包含 `"error"` 来判定失败：

1. **宿主侧结构化结果（[toolRegistry.ts](../../src/lib/agent/toolRegistry.ts)）**：
   - `executeTool(name, argsRaw)` 统一返回 `ToolExecutionOutcome { result: string; isError: boolean }`（由 `toolOk(payload)` 设 `isError: false`、`toolErr(payload)` 设 `isError: true`）。
   - 参数 JSON 解析失败、未知工具名、只读文件所有权拦截、乐观锁冲突、MultiEdit 校验或重叠错误、ODXML 解析失败、纯浏览器模式调用本地 IPC、异常抛出、用户取消导出等场景全部显式产出 `isError: true`。
2. **跨进程透传（`pi-tool-request` ↔ `tool_call_result`）**：
   - Sidecar [tools.ts](../../agent-sidecar/src/tools.ts) 中 `HostToolBridge.callHostTool` 以 `executionMode: "sequential"` 串行发出 `tool_call_request`，默认超时 `60_000 ms` 并绑定 `AbortSignal`；
   - 前端监听器核验入站 `instanceId` 有效后执行 `executeTool`，执行完毕前再次校验 `reqInstanceId` 仍为当前存活实例，随后发送 `{ type: "tool_call_result", callId, result, isError }`（异常兜底同样设 `isError: true`）；
   - `HostToolBridge.resolveHostResult` 以 `Boolean(isError)` 唤醒挂起 Promise，`makeHostTool` 直接把 `outcome.isError` 写入 `AgentToolResult.isError`（超时或中断异常亦返回 `isError: true`）；
   - `runtime.ts` 将 `ev.isError` 原样透传至 `NormalizedAgentEvent.tool_execution_end.isError`，前端 UI 精确渲染 `status: "error" | "done"`，大模型也可据此准确决策重试或修正参数。

---

## 3. `.od` 五件套核心语义（乐观锁、MultiEdit 与所有权护栏）

### 3.1 文件所有权护栏与工作快照

- **只读与纯文本拦截（`checkEditableDocumentOwnership`）**：当前活动标签为外部 `.docx`、`.pdf` 或普通 `.json`（`activeFileKind === "txt"` 且文件名以 `.json` 结尾）时，所有 `od_*` 工具与 `lint_document` 立即返回 `isError: true`，提示改用 `read_workspace_file` 或 `inspect_docx_structure` + `patch_existing_docx`（普通打开态 `.txt`/`.md`/`.od` 文档允许使用 `od_*`）。
- **工作快照来源（`getCanonicalCurrentOdXml`）**：
  - 若当前画布存在待审阅 `pendingDiff`，基于 `pendingDiff.proposedBlocks` 序列化当前规范 XML 与 `lineMap`，使 Agent 可在单次任务中连续多步迭代而不会基于旧基准反复覆盖；
  - 若文档处于 `odCorruptError` 且无 `pendingDiff`，直接以原始损坏 `odDocXml` 作为快照，允许 Agent 定位并修复语法错误。

### 3.2 乐观锁机制（`docRevision` 与节级 `revision`）

- `od_tree` / `od_read` / `od_search` 返回整篇 `docRevision`（由 `computeOdXmlRevision` 基于规范化 LF 文本计算）；`od_read(sectionId)` 同时返回该节独立的 `revision`。
- `od_edit` 与 `od_write` 传入 `expectedRevision` 时：
  - 指定 `sectionId` → 校验 `expectedRevision === currentSectionRevision`（节级并发锁，避免其他章节改动引发误冲突）；
  - 省略 `sectionId` → 校验 `expectedRevision === currentDocRevision`；
  - 不匹配时整批拒绝，返回 `{ ok: false, conflict: true, docRevision, sectionRevision?, error }` 且 `isError: true`。
- **行号定位强制锁**：`od_edit` 的 `edits` 数组中只要任意一项含 `startLine` 或 `endLine`，顶层**必须**提供 `expectedRevision`，否则拒绝执行以防行号漂移误改。

### 3.3 原子 MultiEdit 语义（`od_edit` · `applyAtomicBatchXmlEdits`）

1. **输入契约**：要求非空 `edits: Array<{ oldText?, startLine?, endLine?, newText }>`（另兼容省略 `edits` 时顶层传 `oldText`/`newText` 的旧式调用）。每项必须提供字符串 `newText`（删除传 `""`）以及至少一种定位条件（`oldText` 或 `startLine/endLine`）。
2. **单快照独立解析与全错聚合**：
   - 所有编辑项均针对**同一份原始快照**（若提供 `sectionId` 则限定于该章节行范围 `[scopeStartLine, scopeEndLine]`）独立定位：
     - **纯 `oldText`**：必须在目标作用域内**严格唯一匹配**（0 次或 ≥ 2 次均报错）；
     - **纯 `startLine`/`endLine`**：要求 1-based 正整数且 `scopeStartLine <= startLine <= endLine <= scopeEndLine`（省略 `endLine` 默认等于 `startLine`）；
     - **`startLine/endLine` + `oldText` 组合**：先切出指定行区间，再在该切片内要求 `oldText` 唯一匹配，精确定位字符起止偏移。
   - 遍历全部项并收集所有 `BatchEditValidationError`，只要有任意一项不合法即**整批拒绝**（返回 `failedIndex`、`failedItemNumber` 与完整 `errors[]`）。
3. **两两互不重叠校验**：按 `(start, end)` 升序检查任意相邻两项，命中字符区间重叠（含同起点零宽重叠）或行区间重叠即整批拒绝。
4. **逆序应用、解析归一化与 ID 对齐**：
   - 按 `start` 降序一次性切片拼接生成 `candidateXml`；
   - 经 `odXmlToBlocks(..., { allowGenericSafe: true, existingIds })` 解析，其中 `existingIds` 汇集 `document.blocks`、`pendingDiff.baseBlocks` 与 `pendingDiff.proposedBlocks` 全部 ID，杜绝新块复用已删除块 ID 造成 Diff 错乱；
   - 经 `normalizeBlocksAgainstProfile(..., { migrateLegacyNum: true })` 清洗手写编号残留，再由 `reconcileBlockIds` 维持未改动区块 ID 稳定；
   - 若样式启用自动编号，调用 `buildChangedReferenceSummary` 计算前后标题编号变更数 `headingNumberChanges` 与正文过期交叉引用 `staleReferences[]` 一并回传模型；
   - 通过 `store.applyAgentProposal` 提交至画布可视化 Diff 审阅区（原文档为空时自动直接生效）。

### 3.4 整篇起草与整章重写（`od_write`）

- **整篇模式（省略 `sectionId`）**：若传入 XML 片段未含 `<od-doc` 根元素，自动补包 `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n...\n</od-doc>\n` 后经完整解析、归一化、`reconcileBlockIds` 与交叉引用检查提交 Diff。
- **整章模式（指定 `sectionId`）**：
  - 自动剥离传入片段外层冗余 `<od-doc>` 壳；
  - **防误删标题保护**：若原章节以 `<h1>`~`<h4>` 标题开头，而传入新内容首块不是同级标题，自动在顶部保留原标题行并追加 `preserved-section-heading` 告警；
  - 若目标节首标题在替换前后层级与前置块结构类型一致且不冲突，主动继承原 `sectionId` 以保持 Diff 对齐与后续连续编辑锚点稳定。

---

## 4. `docLinter` 排版质检规则集（[docLinter.ts](../../src/lib/docLinter.ts)）

### 4.1 评分公式与数据结构

- 输出结构 `LintReport = { score, issues: LintIssue[], checkedAt, summary: { errors, warnings, infos } }`；
- 扣分公式（夹紧至 `[0, 100]`）：

$$\text{score} = \max\bigl(0,\;\min(100,\;100 - 15 \times \text{errors} - 6 \times \text{warnings} - 2 \times \text{infos})\bigr)$$

- `autoFixLintIssues(doc, style, issueIds?)` 支持仅修复指定 `issueIds` 或默认修复全部 `autoFixable: true` 问题；有实际改动时刷新 `doc.updatedAt` 并返回 `{ doc, fixedCount }`。

### 4.2 全量规则矩阵（10 条规则）

| 规则 ID (`rule`) | 检测范围与触发条件 | 级别 (`severity`) | 自动修复 (`autoFixable`) | 自动修复行为（`autoFixLintIssues`） |
| :--- | :--- | :---: | :---: | :--- |
| `empty-block` | 空 `title`/`subtitle`/`heading`（`warning`）、空 `paragraph`（`info`）、空 `list`/`quote`/`code_block`（`warning`）、无表头无数据行空 `table`（`error`）、空 `src` 的 `image`（`error`） | `error` / `warning` / `info` | 否 | 需人工或 Agent 补充内容或删除区块 |
| `heading-level-skip` | 首个章节标题 `level > 1`，或相邻标题发生跨级跳跃（`level > prevLevel + 1`） | `warning` | 否 | 提示调整层级或补充中间标题 |
| `caption-sequence` | 表格或图片缺失题注（`info`），或题注编号与文档内 1-based 序号不连续（匹配 `表N`/`Table N`、`图N`/`Figure N`/`Fig. N`，`warning`） | `info` / `warning` | **是** | 缺题注补 `表N 数据表` / `图N <alt 或 插图>`；序号错位时保留题注尾文本并连续重编 |
| `table-column-mismatch` | 表格缺少表头，或任意数据行、`colWidths`、`colAligns` 长度与目标列数不一致 | `error` | **是** | 按最大列数补齐 `headers`（`列K`）、`rows`（`""`）、`headerRuns`/`rowRuns`、`colWidths`（`1`）与 `colAligns`（`"left"`） |
| `heading-manual-prefix` | 自动编号启用（`style.numbering.enabled === true`）时，标题正文含残留手写前缀或存在旧 `numPrefix`（来自 `checkHeadingNumberingCompliance`） | `warning` / `info` | **是** | 调用 `stripAutoNumberingPrefix(..., { allowGenericSafe: true })` 剥离手写前缀并移除 `numPrefix` |
| `heading-numbering-mismatch` | 自动编号关闭（`!style.numbering.enabled`）时，标题前缀与规则期望不一致（来自 `checkHeadingNumberingCompliance`） | `warning` / `info` | **是** | 通过共享状态机 `renumberDocumentHeadings` 确定性重编全部受管标题 |
| `stale-cross-reference` | 正文、引用、列表或表格中引用了不存在的章节编号（忽略 `《...》` 紧邻外部文献/法条引用） | `warning` | 否 | 标出目标块与引用文本，提示更新引用编号 |
| `toc-recommended` | 全文章节标题数 `≥ 6` 且尚未插入 `toc` 区块 | `info` | **是** | 在首个 `heading` 前插入 `{ type: "toc", title: "目 录", maxLevel: 3 }` |
| `gov-compliance` | 当 `style.category === "gov"` 时核验 GB/T 9704：页边距 `37/35/28/26 mm`（容差 `±1 mm`）、正文中文字体含 `"仿宋"`、正文字号 `16pt`（`±0.5pt`）、正文行距 `exact 28pt`（`±1pt`）、正文首行缩进 `≥ 2` 字符、存在 `title` 块（以上 `warning`）及红头双线 `divider(double_red)`（`info`） | `warning` / `info` | 否 | 提示用户在样式工作室调整国标参数或插入红头双线 |
| `missing-font` | 传入 `opts.fontChecks`（由 `check_installed_fonts` 返回）时，去重检查 `installed === false` 的样式引用字体 | `warning` | 否 | 提示安装对应字体或更换为系统已安装字体 |

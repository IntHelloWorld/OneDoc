# OneDoc 扩展开发实操手册

> 本文档面向需要为 OneDoc 扩展新能力（新增 `DocBlock` 语义块、新增 Tauri Command、新增 Agent 工具或新增内置 `StyleProfile` 预置）的开发者与 AI Agent。OneDoc 通过 **Rust 穷举 `match`（禁 `_ =>`）**、**TS 快速失败 `assertNever`**、**`Record<OneDocToolName, ToolExecutor>` 编译期锁死** 以及 **跨端命令名/文档自动校验**，把绝大多数跨层遗漏拦截在编译期与测试期。各域完整 Schema 请查阅 `docs/specs/`，本文不重复定义字段明细。

---

## 1. 新增一种 `DocBlock` 语义块

当前 13 种 `DocBlock` 定义见 [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md)。新增第 `N` 种块时，**先改两端类型定义，再直接跑 `cargo check` 与 `npm run typecheck` 让编译器列出全部穷举触点**，切勿手工猜漏或添加通配分支绕过检查。

### 1.1 Rust 侧触点清单（严禁对 `DocBlock` 使用 `_ =>` 通配）

| 阶段 | 文件路径 | 修改要点 |
| :--- | :--- | :--- |
| **1. 模型定义** | [src-tauri/src/models/document.rs](../../src-tauri/src/models/document.rs) | 在 `DocBlock` 枚举新增变体（`#[serde(rename = "...")]` + 字段 `#[serde(skip_serializing_if = "Option::is_none")]`），补齐 `DocBlock::id()` 与 `plain_text()` |
| **2. ODXML 编解码与容器** | [od_format/xml_writer.rs](../../src-tauri/src/od_format/xml_writer.rs) · [xml_parser.rs](../../src-tauri/src/od_format/xml_parser.rs) · [xml_parser_active.rs](../../src-tauri/src/od_format/xml_parser_active.rs) · [xml_parser_state.rs](../../src-tauri/src/od_format/xml_parser_state.rs) · [container.rs](../../src-tauri/src/od_format/container.rs) | 补齐权威 XML 序列化、容错解析状态机与文本提取；若含内嵌资产同步更新 [od_format/assets.rs](../../src-tauri/src/od_format/assets.rs) |
| **3. DOCX 编译与媒体** | [docx_compiler/block_emitters.rs](../../src-tauri/src/docx_compiler/block_emitters.rs) · [media_renderer.rs](../../src-tauri/src/docx_compiler/media_renderer.rs) | 实现对应 OOXML 发射；**严禁破坏既有 `w:body` 元素顺序**（必要时同步评估 `docx_compiler/sections.rs`） |
| **4. DOCX 逆向与红线对齐** | [docx_inspector/ast_import.rs](../../src-tauri/src/docx_inspector/ast_import.rs) · [docx_patcher/alignment.rs](../../src-tauri/src/docx_patcher/alignment.rs) | 如需从外部 `.docx` 导入则在 `ast_import.rs` 构造新块；在 `alignment.rs` 补齐红线摘要分支 |
| **5. 编号交叉引用与 PDF HTML** | [numbering/cross_ref_tokens.rs](../../src-tauri/src/numbering/cross_ref_tokens.rs) · [pdf_exporter/html_renderer.rs](../../src-tauri/src/pdf_exporter/html_renderer.rs) | 补齐正文交叉引用扫描分支与 PDF HTML 强类型渲染分支 |
| **6. 夹具与示例** | [src-tauri/tests/fixtures/odxml/](../../src-tauri/tests/fixtures/odxml) · [fixtures/ipc/doc_document.json](../../src-tauri/tests/fixtures/ipc/doc_document.json) · [docx_compiler_golden.rs](../../src-tauri/tests/docx_compiler_golden.rs) | 扩充跨语言 ODXML 夹具、G1 IPC JSON 夹具与 G2 编译黄金测试 |

### 1.2 TypeScript 侧触点清单（`switch (block.type)` 统一以 `assertNever` 收尾）

| 阶段 | 文件路径 | 修改要点 |
| :--- | :--- | :--- |
| **1. 类型定义** | [src/types/document.ts](../../src/types/document.ts) | 向 `DocBlock` 辨识联合新增接口变体，字段与 Rust `models/document.rs` 100% 对齐 |
| **2. ODXML 全链路** | [odxml/serializer.ts](../../src/lib/odxml/serializer.ts) · [xmlParser.ts](../../src/lib/odxml/xmlParser.ts) · [converter.ts](../../src/lib/odxml/converter.ts) · [normalizer.ts](../../src/lib/odxml/normalizer.ts) · [outlineSlice.ts](../../src/lib/odxml/outlineSlice.ts) · [reconcile.ts](../../src/lib/odxml/reconcile.ts) · [search.ts](../../src/lib/odxml/search.ts) | 同步序列化（无 profile 模式必须与 Rust 逐字节一致）、解析、归一化、字数统计、ID 对齐与行级检索 |
| **3. Markdown 与文档算法** | [markdown/blockCodec.ts](../../src/lib/markdown/blockCodec.ts) · [docDiff.ts](../../src/lib/docDiff.ts) · [docLinter.ts](../../src/lib/docLinter.ts) · [docSearch.ts](../../src/lib/docSearch.ts) · [numbering/crossReferences.ts](../../src/lib/numbering/crossReferences.ts) | 补齐 Markdown 降级/往返、行内 Diff 文本提取、空块质检、全文查找替换与交叉引用扫描（全部由 [assertNever.ts](../../src/lib/assertNever.ts) 编译期强制覆盖） |
| **4. 预览画布与行内编辑** | [preview/BlockContent.tsx](../../src/components/preview/BlockContent.tsx) · [BlockInlineEditor.tsx](../../src/components/preview/BlockInlineEditor.tsx) · [FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx) · [documentSlice.ts](../../src/store/slices/documentSlice.ts) | 补齐纸张预览渲染、按需支持行内编辑与文档替换 |
| **5. 文档与门禁同步** | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) | 补充新块 ODXML 标签与属性说明，运行 `node scripts/verify-docs.mjs --write`（`INV-3` 校验 TS == Rust == 文档三方一致） |

---

## 2. 新增一个 Tauri Command（IPC 命令）

1. **在对应领域模块实现命令**：在 `src-tauri/src/commands/`（`workspace.rs` / `document.rs` / `style.rs` / `od.rs` / `docx.rs` / `agent.rs`）编写 `#[tauri::command]` 函数。
   - **线程模型纪律**：凡涉及磁盘 IO、ZIP 解包、OOXML/PDF 编译或外部进程探测，必须声明为 `async` 并委托 `tokio::task::spawn_blocking` 执行，严禁阻塞 Tauri 主线程；
   - **OD-3 B 线缆纪律**：跨端 DTO 定义于 `src-tauri/src/models/`，所有 `Option<T>` 字段一律标注 `#[serde(skip_serializing_if = "Option::is_none")]`，禁止序列化出显式 JSON `null`。
2. **注册至启动器**：在 [src-tauri/src/lib.rs](../../src-tauri/src/lib.rs) 的 `tauri::generate_handler![...]` 中以**完整子模块路径**（`commands::<domain>::<cmd_name>`）注册（避免 Tauri v2 宏生成 `__cmd__*` 路径解析失败）。
3. **添加前端强类型封装**：在 `src/lib/tauri/` 对应域文件（`workspaceApi.ts` / `documentApi.ts` / `styleApi.ts` / `recoveryApi.ts` / `sidecarApi.ts`）编写 `invoke<ReturnType>("<cmd_name>", ...)` 包装并从 [src/lib/tauri/index.ts](../../src/lib/tauri/index.ts) 重导出；严禁在业务组件或 Store 中裸调 `invoke()`。
4. **锁定跨端契约**：
   - 如引入新 IPC DTO，在 `src-tauri/tests/fixtures/ipc/` 新增黄金 JSON，并在 [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) 与 [ipcContract.golden.test.ts](../../src/types/__tests__/ipcContract.golden.test.ts) 补齐双向 round-trip 与零 `null` 断言（该测试同时自动校验 Rust `generate_handler!` 与 TS `invoke()` 命令名集合 100% 相等）。
5. **同步 SSOT 文档**：在 [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) 分域明细表记录参数、执行模型与安全约束，运行 `node scripts/verify-docs.mjs --write` 刷新 `AUTO-GEN:IPC-COMMANDS`（`INV-1`）。

---

## 3. 新增一个 Agent 工具

1. **在物理单一协议源声明 Schema**：在 [agent-sidecar/src/protocol/toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts) 的 `ONEDOC_TOOL_DEFINITIONS as const` 数组中追加工具定义（`name`、`label`、`description`、`parameters`）。声明后 `OneDocToolName` 与 `ONEDOC_TOOL_NAMES` 会自动扩展，Sidecar [tools.ts](../../agent-sidecar/src/tools.ts) 也会自动经 `HostToolBridge` 注册该工具（**安全红线**：绝不将无界本地文件读取或 `read_local_image_data_uri` 暴露为 Agent 工具）。
2. **实现前端宿主执行器**：在 `src/lib/agent/executors/` 对应域文件（`odTools.ts` / `workspaceTools.ts` / `docxTools.ts` / `styleLintExportTools.ts`）实现 `ToolExecutor`，统一返回 [shared.ts](../../src/lib/agent/executors/shared.ts) 提供的 `toolOk(payload)`（`isError: false`）或 `toolErr(payload)`（`isError: true`），严禁依赖返回字符串内容猜测错误。
3. **注册至编译期锁死映射表**：在 [src/lib/agent/toolRegistry.ts](../../src/lib/agent/toolRegistry.ts) 的 `TOOL_EXECUTORS: Record<OneDocToolName, ToolExecutor>` 中挂接新执行器（若遗漏，`npm run typecheck` 直接编译失败）。
4. **补齐自动化测试**：在 [agentProtocolAndTools.test.ts](../../src/lib/__tests__/agentProtocolAndTools.test.ts)、[toolRegistryAndLifecycle.test.ts](../../src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts) 与 `agent-sidecar/test/tools-and-compaction.test.mjs` 补充正常路径与 `isError: true` 边界测试。
5. **同步 SSOT 文档**：在 [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md) 规格表补充参数与行为边界，运行 `node scripts/verify-docs.mjs --write` 刷新 `AUTO-GEN:AGENT-TOOLS`（`INV-2`）。

---

## 4. 新增一套内置 `StyleProfile` 预置

1. **定义预置对象**：在 [src/presets/stylePresets.ts](../../src/presets/stylePresets.ts) 的 `BUILTIN_STYLE_PRESETS` 中追加新 `StyleProfile`（必须满足 `schemaVersion: 1`、合法 ASCII `id` 及 [style_store/validation.rs](../../src-tauri/src/style_store/validation.rs) 全部页面/边距/字号/行距几何不变量；自动编号模板若开启，需与 [numbering/patterns.ts](../../src/lib/numbering/patterns.ts) 及 Rust [numbering/parser.rs](../../src-tauri/src/numbering/parser.rs) 兼容）。
2. **保护内置 ID 不可被覆盖或删除**：在 [src-tauri/src/style_store/mod.rs](../../src-tauri/src/style_store/mod.rs) 的 `BUILTIN_STYLE_IDS` 中登记新预置 ID（由 [validation.rs](../../src-tauri/src/style_store/validation.rs) `is_builtin_style_id` 与 [store.rs](../../src-tauri/src/style_store/store.rs) 共同消费），确保 `import_style_ods` 遇到同名 ID 时自动重命名防遮蔽且 `delete_installed_style` 拒绝删除内置预置（若 Rust 侧样本/测试需复用，同步补充至 [presets.rs](../../src-tauri/src/style_store/presets.rs)）。
3. **验证与文档同步**：运行 `npm run verify`（重点确认 `styleOverrides.golden.test.ts` 与 `style_store::tests` 全绿），同步更新 [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) 中的内置预置表。

---

## 5. 扩展完成后的必跑核对清单

```powershell
# 1. 自动刷新所有受管 AUTO-GEN 文档索引并立即只读校验
node scripts/verify-docs.mjs --write

# 2. 全栈全量门禁（类型、测试、Sidecar、0 循环依赖、Vite、Cargo、Clippy、Docs）
npm run verify
```

提交前核对 [AGENTS.md#code-to-doc-ownership](../../AGENTS.md#code-to-doc-ownership) 确认所有受影响 SSOT 文档已同步更新，并在本地 `npm run tauri dev` 中针对新增能力执行对应冒烟检查。

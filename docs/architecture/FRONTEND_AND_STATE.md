# OneDoc 前端架构与状态管理规范

> 本文档是 OneDoc 前端状态切片（Zustand 7 Slices + Domain Services）、控制反转事件总线、渲染性能隔离策略、`ModalDialog` 嵌套模态栈以及 UI 目录边界红线的**唯一真相源（SSOT）**。全栈分层、Rust 模块地图与持久化全景见 [OVERVIEW.md](./OVERVIEW.md)；IPC 命令与 Sidecar RPC 详见 [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md)。

---

## 1. 状态架构：Zustand 7 Slices + Domain Services

[src/store/useAppStore.ts](../../src/store/useAppStore.ts)（59 行）保持极薄组合入口，将全部状态与动作按业务域切分为 **7 个 Slice**（[src/store/slices/](../../src/store/slices/)）与正交领域服务（[src/store/services/](../../src/store/services/)），类型统一收口于 [src/store/types.ts](../../src/store/types.ts)。

### 1.1 7 个 Zustand Slices 职责边界

| Slice 文件 | 核心状态字段 | 核心职责 |
| :--- | :--- | :--- |
| [workspaceSlice.ts](../../src/store/slices/workspaceSlice.ts) | `workspacePath`、`fileTree`、`activeFilePath`、`activeFileKind`、`isLoadingWorkspace`、`workspaceWatchDegraded`、`unsavedPrompt` | 工作区加载/刷新、文件树节点打开/新建/删除/导入 PDF 转 `.od`、未保存切换拦截、文件保存编排（委托 `fileOpenService` / `fileSaveService` / `fileCreationService`） |
| [documentSlice.ts](../../src/store/slices/documentSlice.ts) | `document`、`rawText`、`odDocXml`、`odAssets`、`isDirty`、`editRevision`、`docContentVersion`、`odManifest`、`odCorruptError`、`pendingOdRecoveryDraft`、`undoStack`、`redoStack`、`selectedBlockIds` | 文档 AST 与源码更新、全文替换、标题重编、块选区与插入、撤销/重做（委托 `HistoryManager`）、崩溃恢复草稿恢复/丢弃与未引用图片资产裁剪 |
| [styleSlice.ts](../../src/store/slices/styleSlice.ts) | `stylesLoaded`、`activeStyleId`、`customStyles`、`templateSnapshot`、`docOverrides`、`effectiveStyle`、`templateUpgradeBanner`、`pendingStyleAnalysis`、`styleVersion` | 全局 `.ods` 样式初始化与增删改导（委托 `styleLibraryService`）、文档模板切换与 RFC 6901 覆写管理、外部 `.docx` 样式逆向分析与角色映射导入（委托 `docxImportService`） |
| [diffSlice.ts](../../src/store/slices/diffSlice.ts) | `pendingDiff` | 接收 Agent 提案构建块级 Diff、单块/全量采纳与拒绝、自动推进并同步 `odAssets` 与恢复态 |
| [lintAndExportSlice.ts](../../src/store/slices/lintAndExportSlice.ts) | `lintReport`、`isExporting`、`printRequestedNonce` | 运行 `docLinter` 排版质检与一键自动修复、驱动 `.docx` / 红线 `.docx` / `.pdf` 导出与浏览器打印回退 |
| [agentSlice.ts](../../src/store/slices/agentSlice.ts) | `providerConfig`、`providerCatalog`、`authFlow`、`agentMessages`、`agentSessions`、`activeSessionId`、`isAgentRunning`、`sidecarStatus` | 持久化并同步三通道 AI 配置、承载 Pi Sidecar 流式消息/思考块/工具调用状态与会话列表 |
| [uiSlice.ts](../../src/store/slices/uiSlice.ts) | `viewMode`、`zoom`、`sidebarCollapsed`、`sidebarTab`、`agentPanelOpen`、`styleStudioOpen`、`settingsOpen`、`findReplaceOpen`、`scrollToBlockRequest`、`toast` | 三栏布局与面板显隐、画布视图切换、查找替换状态、块跳转信号与全局 Toast 通知 |

### 1.2 核心领域服务与设计不变量（`src/store/services/`）

1. **原子派生 `effectiveStyle` 与 `useActiveStyle()`（[styleHelpers.ts](../../src/store/services/styleHelpers.ts) / [useAppStore.ts](../../src/store/useAppStore.ts)）**：
   - 任何修改 `templateSnapshot` 或 `docOverrides` 的写操作均在同一 `set(...)` 事务中通过纯函数 `deriveEffectiveStyle(templateSnapshot, docOverrides)` 同步更新 `effectiveStyle` 字段（覆写为空或校验失败时直接复用 `templateSnapshot` 引用，零多余对象分配）。
   - 组件侧统一通过 `useActiveStyle()`（即 `useAppStore(selectActiveStyle)`）订阅生效样式，彻底消除早期依赖模块级缓存或 `void customStyles` 强刷的脆弱写法。
2. **独立历史管理器与按文件类型惰性序列化（[historyManager.ts](../../src/store/services/historyManager.ts) / [documentHelpers.ts](../../src/store/services/documentHelpers.ts)）**：
   - `HistoryManager` 持有最多 `MAX_UNDO_STEPS = 50` 步快照，并对连续源码/XML 击键（`kind: "typing-raw" | "typing-xml"`）施加 `DEFAULT_UNDO_COALESCE_MS = 800ms` 合并窗口，同时将结构化离散编辑（`kind: "discrete"`，如块编辑、模板切换、Diff 采纳）保留为独立可撤销帧。
   - `deriveDocumentRepresentations()` 按活动文件类型惰性维护文本表达：`.od` 仅同步规范 `odDocXml`（跳过无谓 `astToMarkdown`，`rawText` 留空）；`.md` / `.txt` 仅同步 `rawText`（`odDocXml` 按需由 Agent 工具现场序列化）；`welcome` 示例文档同时保持二者同步。
3. **`odAssets` 引用稳定性与全栈存活保留（[assetManager.ts](../../src/store/services/assetManager.ts)）**：
   - 空资产统一复用 `Object.freeze({})` 常量 `EMPTY_OD_ASSETS`，内容未变时通过 `areAssetMapsEqual` 保持原对象引用，避免触发预览组件无谓重算；切换或清理资产时自动调用 `URL.revokeObjectURL` 释放废弃 `blob:` URL。
   - `reconcileSavedOdAssets` 与 `collectLiveDocumentBlockLists` 联合扫描**当前文档、`pendingDiff`（基准与提案）、`undoStack` 与 `redoStack`** 四组活块集合：即使磁盘保存已 GC 删除某张图片，只要撤销栈仍引用该 `assets/*` 路径，内存中仍保留其数据，确保用户“保存 → 撤销 → 再保存”时经 `fallbackAssets` 完整恢复且不丢图。
4. **OD-4 B 原生崩溃恢复 FIFO IPC 队列（[odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts)）**：
   - 仅在桌面端通过 [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts) 调用 Rust `<app_data_dir>/recovery/` 原子命令（500ms 防抖写入），**零 `localStorage` 回退路径**。
   - 模块内通过单条 FIFO Promise 链 `enqueueRecoveryOp` 严格串行化全部 `save` / `load` / `clear` 调用（且单次异常不毒化后续队列），杜绝 Tokio 多线程 `spawn_blocking` 池中出现乱序覆盖。
5. **IoC 控制反转事件总线（[storeEvents.ts](../../src/store/services/storeEvents.ts)）**：
   - 为彻底斩断历史上的 `src/store/ ↔ src/lib/agent/` 运行时循环依赖，Store 切片与文件服务严禁导入 `src/lib/agent/*`，仅向 `storeEvents` 发射强类型事件 `"workspace:loaded"` 与 `"document:switched"`。
   - 应用启动时由 [useWorkspaceSync.ts](../../src/hooks/useWorkspaceSync.ts) 调用 `bindAgentStoreLifecycle()`（定义于 [src/lib/agent/index.ts](../../src/lib/agent/index.ts)）订阅这些事件并驱动 Sidecar 会话刷新与文档切换。

---

## 2. UI 目录拓扑与生命周期 Hooks

### 2.1 薄壳入口与全局 Hooks

- **[src/App.tsx](../../src/App.tsx)**（56 行）：纯布局装配壳，仅负责挂载三栏工作台、4 个全局弹窗与 `ToastViewport`，并调用两个顶层 Hook：
  - **[useWorkspaceSync.ts](../../src/hooks/useWorkspaceSync.ts)**：应用级副作用唯一所有者 —— 绑定 `bindAgentStoreLifecycle()`、启动 `initPiSidecar()` 与 `initInstalledStyles()`、独占管理 `startWorkspaceWatchSession`（`notify` 原生监听 + 120ms 窗口焦点/可见性防抖健康检查与文件树刷新）、脏文档 `beforeunload` 防丢保护（损坏 `.od` 立即 `flushOdRecoveryDraft()`）及非 Tauri 打印触发。
  - **[useGlobalShortcuts.ts](../../src/hooks/useGlobalShortcuts.ts)**：注册 `Ctrl/Cmd+S`（保存）、`Ctrl/Cmd+F` & `H`（查找/替换，排除只读 `.docx`/`.pdf`）及非输入框焦点下的 `Ctrl/Cmd+Z` / `Y` / `Shift+Z` 撤销重做。
  - **[useJumpToBlock.ts](../../src/hooks/useJumpToBlock.ts)**：供大纲与质检面板复用的块选中与平滑滚动 Hook。

### 2.2 `src/components/` 模块分组拓扑

| 目录 / 顶层文件 | 定位与职责 | 关键子模块 |
| :--- | :--- | :--- |
| [common/](../../src/components/common/) | **零业务、零 Store 通用 UI 基座** | `ModalDialog.tsx`、`FormControls.tsx`、`ColorPickerField.tsx`、`useAnchoredPopover.ts`、`ReadOnlyExternalNotice.tsx`、`ToastViewport.tsx` |
| [titlebar/](../../src/components/titlebar/) | 顶栏导航、样式快速切换、视图模式与导出菜单 | `TitleBar.tsx` |
| [sidebar/](../../src/components/sidebar/) | 左侧三标签工作区栏（文件树 / 大纲 / 排版质检）与折叠窄轨 | `FileTreeSidebar.tsx`、`FileTreeRow.tsx`、`CollapsedSidebarRail.tsx`、`OutlinePanel.tsx`、`LintPanel.tsx` |
| [canvas/](../../src/components/canvas/) | 中央文档工作区容器、告警横幅、实时 DOCX 预览与视口缩放 Hook | `DocumentCanvas.tsx`、`CanvasBanners.tsx`、`LiveOdDocxPreview.tsx`、`LiveOdDocxChrome.tsx`、`useDocxViewport.ts` |
| [preview/](../../src/components/preview/) | 交互式 AST 纸张预览画布、13 块渲染、行内编辑与 Diff 审阅 | `PagedPreview.tsx`、`BlockCard.tsx`、`BlockContent.tsx`、`BlockInlineEditor.tsx`、`DiffReviewBlock.tsx`、`InlineRenderers.tsx`、`LocalImageView.tsx`、`SectionChrome.tsx`、`SectionSheetChrome.tsx`、`usePreviewBlockActions.ts`、`previewHelpers.ts` |
| [docx/](../../src/components/docx/) | 外部 `.docx` / `.pdf` 只读预览、角色映射导入与无损外科修订弹窗 | `DocxPreviewPane.tsx`、`PdfPreviewPane.tsx`、`DocxConvertModal.tsx`、`StyleRoleMappingModal.tsx`、`DocxPatchModal.tsx`、`DocxPatchOpForm.tsx`、`DocxParagraphList.tsx` |
| [style-studio/](../../src/components/style-studio/) | 样式工作室沙盒编辑器、样张预览与编号迁移确认 | `StyleStudioModal.tsx`、`useStyleStudioDraft.ts`、`useStyleStudioActions.ts`、`StyleStudioHeader.tsx`、`StyleTemplateSidebar.tsx`、`TypographyTab.tsx`、`PageAndHeaderTab.tsx`、`NumberingAndTableTab.tsx`、`NumberingConfigCard.tsx`、`StyleSpecimenPreview.tsx`、`HeadingMigrationDialog.tsx` |
| [settings/](../../src/components/settings/) | 三通道 AI 服务商设置、OAuth 交互登录与连接测试 | `SettingsModal.tsx`、`useSettingsDrafts.ts`、`SettingsNavRail.tsx`、`OAuthProvidersTab.tsx`、`ApiKeyProvidersTab.tsx`、`CustomEndpointTab.tsx`、`AuthFlowBanner.tsx`、`InferenceControls.tsx` |
| [agent/](../../src/components/agent/) | 右侧 Pi Agent 对话面板、流式渲染、会话历史与 Diff 摘要条 | `AgentPanel.tsx`、`AgentHeader.tsx`、`SessionHistoryPopover.tsx`、`AgentMessageList.tsx`、`AgentMessageItem.tsx`、`PendingDiffStrip.tsx`、`AgentComposer.tsx` |
| 顶层共享组件 | 跨视图内聚单元（保持 ≤620 行不强拆） | [CodeEditor.tsx](../../src/components/CodeEditor.tsx)、[FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx)、[UnsavedChangesModal.tsx](../../src/components/UnsavedChangesModal.tsx)、[docx-preview.css](../../src/components/docx-preview.css) |

---

## 3. 渲染隔离与性能纪律

高频编辑、AI 流式输出（10–60 tokens/s）与大文件树场景下，前端强制执行四项渲染隔离模式：

1. **薄门控外壳（Mount-Gated Shell）消除离屏订阅风暴**：
   - [SettingsModal.tsx](../../src/components/settings/SettingsModal.tsx)、[StyleStudioModal.tsx](../../src/components/style-studio/StyleStudioModal.tsx) 与 [FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx) 外层组件**仅订阅单一开关布尔值**（`settingsOpen` / `styleStudioOpen` / `findReplaceOpen`），关闭时直接 `return null`，确保未打开期间零重选择器订阅、零 `useMemo` 搜索/排序与零副作用执行。
2. **`React.memo` 列表与块级边界隔离**：
   - [FileTreeRow.tsx](../../src/components/sidebar/FileTreeRow.tsx) 为纯 props `memo` 行组件，由父级统一传入选中/重命名状态，杜绝 O(N) 行级 Store 订阅；
   - [AgentMessageItem.tsx](../../src/components/agent/AgentMessageItem.tsx) 与 [AgentMessageList.tsx](../../src/components/agent/AgentMessageList.tsx) 使用 `memo` 隔离历史消息项，AI 流式输出仅重渲染末尾活跃消息；
   - [BlockCard.tsx](../../src/components/preview/BlockCard.tsx) 与 [BlockContent.tsx](../../src/components/preview/BlockContent.tsx) 使用 `memo` 避免单块聚焦/编辑波及整篇文档。
3. **输入草稿状态下沉局部组件**：
   - [AgentComposer.tsx](../../src/components/agent/AgentComposer.tsx) 独立持有输入框草稿，打字不触发消息列表重渲染；
   - [BlockInlineEditor.tsx](../../src/components/preview/BlockInlineEditor.tsx) 独立持有块级行内编辑态草稿，失焦或确认后一次性提交 Store。
4. **原子样式选择与打印隔离**：
   - 预览、大纲、顶栏与画布统一通过 `useActiveStyle()` 订阅已派生的 `effectiveStyle`；
   - 打印样式继续依托 `@media print` 与 `.no-print` / `.onedoc-print-sheet` 类名契约，拆分或重构预览组件时不得破坏其 DOM 嵌套层级。

---

## 4. `ModalDialog` 嵌套模态栈规范

全仓所有模态弹窗统一经 [src/components/common/ModalDialog.tsx](../../src/components/common/ModalDialog.tsx) 渲染，由模块级全局模态栈集中仲裁 `Escape` 键与遮罩点击，**严禁业务弹窗自行注册裸 `window.addEventListener("keydown", ...)` 监听 `Escape`**。

### 4.1 三级层级与仲裁规则

| `layer` 属性 | 层级权重 (`layerRank`) | Tailwind `z-index` | 典型使用场景与现存弹窗 |
| :--- | :---: | :---: | :--- |
| `"base"` | `10` | `z-50` | 主功能弹窗：`StyleStudioModal`、`SettingsModal`、`DocxConvertModal`、`DocxPatchModal` |
| `"stacked"` | `20` | `z-[55]` | 覆盖在主弹窗之上的二级流程弹窗：`StyleRoleMappingModal`（可在 `StyleStudioModal` 内唤起） |
| `"confirm"` | `30` | `z-[60]` | 最高优先级确认弹窗：`HeadingMigrationDialog`（样式工作室编号迁移确认）、`UnsavedChangesModal` |

- **栈顶判定（`getTopModalEntry`）**：优先比较 `layerRank`（大者胜出），同层再比较单调递增注册序号 `seq`（后打开者胜出）；
- **安全关闭约束**：按下 `Escape` 或点击遮罩时**仅栈顶弹窗响应**；当栈顶弹窗设 `closeDisabled={true}`（例如 OAuth 正在进行或存在挂起的样式映射分析）时，按键事件被吞掉且不会穿透关闭底层弹窗；当栈清空时自动卸载全局 `keydown` 监听器。

---

## 5. 前端依赖边界红线（由 `npm run check:cycles` 强制锁死）

[scripts/check-cycles.mjs](../../scripts/check-cycles.mjs) 在每次 `npm run verify:fe` 与 `npm run verify` 中静态扫描全仓 `src/` 生产源码（当前基线 `KNOWN_CYCLES = []`、`KNOWN_DAG_VIOLATIONS = []`），强制执行以下 **8 条 DAG 铁律**：

| 规则 ID | 禁止方向 | 工程意图 |
| :--- | :--- | :--- |
| `store-no-agent` | `src/store/*` → `src/lib/agent/*` | 防止 `store ↔ agent` 运行时循环，跨层通知一律经 `storeEvents` |
| `store-no-components` | `src/store/*` → `src/components/*` / `App.tsx` | 保持状态层与视图层单向解耦 |
| `pure-lib-no-store` | `src/lib/*`（纯算法）→ `src/store/*` | 保证纯算法可在 Node Vitest 无 UI/Store 环境下毫秒级单测 |
| `pure-lib-no-tauri` | `src/lib/*`（纯算法）→ `src/lib/tauri/*` | 禁止纯算法直接触发桌面 IPC（仅 `odPreviewController.ts` 与 `providerUtils.ts` 为显式非纯库例外） |
| `pure-lib-no-localstorage` | `src/lib/*`（纯算法）访问 `localStorage` | 禁止纯算法隐式耦合浏览器持久化 |
| `common-no-store` | `src/components/common/*` → `src/store/*` | 通用组件必须纯 props 驱动，可跨业务域复用 |
| `common-no-feature-components` | `src/components/common/*` → 其他 `src/components/*` | 禁止基座组件反向依赖业务特性组件 |
| `types-no-upward` | `src/types/*` → 非 `src/types/*` 相对源码 | 保持类型契约位于最底层，零运行期上行依赖 |

> **补充 UI 约束**：展示型子组件严禁直接调用 `useAppStore.setState` 或绕过 Store 直接调用写盘 IPC；跨 feature 目录互导仅允许 `canvas/` 装配 `preview/` 与 `docx/` 的根入口。

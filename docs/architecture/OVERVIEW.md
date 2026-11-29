# OneDoc 全栈架构总览

> 本文档是 OneDoc 全栈分层架构、Rust / 前端 / Sidecar 模块地图、三通道预览管线、全量磁盘与 `localStorage` 持久化布局以及范围外已知基线（Known Limitations）的**唯一真相源（SSOT）**。前端状态切片与渲染隔离详见 [FRONTEND_AND_STATE.md](./FRONTEND_AND_STATE.md)；协议与格式明细请查阅 [docs/INDEX.md](../INDEX.md) 指向的 `docs/specs/`（本文不复写 IPC 命令签名表、Agent 工具参数表或 `DocBlock`/`StyleProfile` 字段 Schema）。

---

## 1. 全栈分层架构图

OneDoc 采用 **内容语义（`.od` / `DocBlock[]`）与版式契约（`StyleProfile` / `.ods` + RFC 6901 Overrides）解耦** 的四进程/分层桌面架构：React + Zustand 工作台负责高频交互与编排，独立 Node.js Pi Agent Sidecar 经 JSONL stdio 承载多模型推理与三通道鉴权，纯 Rust 零 C/C++ 依赖内核负责确定性 OOXML 编译、逆向样式解析、无损 `.docx` 外科修订、`.od` 容器持久化与本地文件系统监管。

```mermaid
flowchart TD
  subgraph FE_UI["Frontend UI Layer (src/App.tsx, src/hooks/*, src/components/*)"]
    APP["App.tsx (56L Thin Shell)"]
    HOOKS["src/hooks/* (useWorkspaceSync / useGlobalShortcuts / useJumpToBlock)"]
    UI_COMMON["components/common/* (ModalDialog / FormControls / ColorPickerField)"]
    UI_FEAT["Feature Modules (titlebar / sidebar / canvas / preview / docx / style-studio / settings / agent)"]
  end

  subgraph FE_STATE["Frontend State & Agent Orchestration"]
    STORE["src/store/* (7 Zustand Slices + Domain Services + effectiveStyle)"]
    EVENTS["store/services/storeEvents.ts (Typed IoC Bus)"]
    AGENT["src/lib/agent/* (rpcTransport / toolRegistry / executors / reconciler)"]
  end

  subgraph FE_CORE["Frontend Pure Core & Bridge"]
    TAURI_API["src/lib/tauri/* & odPreviewController.ts"]
    PURE_LIB["src/lib/* Pure Core (odxml / numbering / markdown / style / paginator / workspace / docDiff / docLinter / docSearch / imagePolicy / crypto)"]
    TYPES["src/types/* & src/presets/*"]
  end

  subgraph SIDECAR["Pi Agent Sidecar & Protocol SSOT (agent-sidecar/)"]
    PROTO["agent-sidecar/src/protocol/* (@onedoc/agent-protocol)"]
    SC_RT["agent-sidecar/src/* (server / runtime* / tools / streamRouter / providerCatalog / authManager / credentials/* / sessionStore)"]
  end

  subgraph RUST_L43["Rust IPC & Orchestration (src-tauri/src/ L4-L3)"]
    R_L4["lib.rs (118L) & commands/* (6 Domain Modules)"]
    R_L3["workspace/* & pdf_exporter/*"]
  end

  subgraph RUST_L2["Rust Document Engines (src-tauri/src/ L2)"]
    R_COMP["docx_compiler/*"]
    R_INSP["docx_inspector/*"]
    R_PATCH["docx_patcher/* (redline -> docx_compiler)"]
    R_OD["od_format/*"]
  end

  subgraph RUST_L10["Rust Foundations & Contracts (src-tauri/src/ L1-L0)"]
    R_L1["ooxml/* · style_store/* · numbering/* · recovery · font_checker · pdf_reader · pi_sidecar/*"]
    R_L0["models/* & common/*"]
  end

  APP --> UI_FEAT & UI_COMMON & HOOKS
  UI_FEAT --> UI_COMMON & HOOKS & STORE & AGENT & PURE_LIB
  HOOKS --> STORE & AGENT & TAURI_API & PURE_LIB
  AGENT --> EVENTS & STORE & TAURI_API & PURE_LIB & PROTO
  STORE --> EVENTS & TAURI_API & PURE_LIB & TYPES
  TAURI_API --> PURE_LIB & TYPES & PROTO
  SC_RT --> PROTO
  TAURI_API -- "Tauri invoke / Events" --> R_L4
  R_L4 --> R_L3 & R_COMP & R_INSP & R_PATCH & R_OD & R_L1 & R_L0
  R_L3 --> R_COMP & R_INSP & R_OD & R_L1 & R_L0
  R_PATCH --> R_COMP & R_L1 & R_L0
  R_COMP --> R_L1 & R_L0
  R_INSP --> R_L1 & R_L0
  R_OD --> R_L1 & R_L0
  R_L1 --> R_L0
  R_L1 -- "JSONL stdio" --> SC_RT
```

---

## 2. 模块地图与无环依赖边界

### 2.1 Rust 5 层无环内核（`src-tauri/src/` 全量 16 个顶层模块）

[lib.rs](../../src-tauri/src/lib.rs)（118 行）仅作为纯桌面启动器：声明以下全部 **16 个 `pub mod`**，挂载 `PiSidecarManager` 与 `WorkspaceWatcherManager` 状态，通过完整模块路径向 `tauri::generate_handler!` 注册全部 Tauri 命令，并在 `RunEvent::Exit` 中同步清理子进程与文件监听（完整依赖纪律见 [AGENTS.md](../../AGENTS.md)，纯 Rust 零 C/C++ 约束见 [ADR-0002](../adr/0002-tauri-v2-pure-rust-zero-c-deps.md)）。

| 层级 | 顶层模块 (`pub mod`) | 源码入口 | 核心职责与依赖边界 |
| :---: | :--- | :--- | :--- |
| **L4** | `commands` | [commands/mod.rs](../../src-tauri/src/commands/mod.rs) | Tauri IPC 边界层（`workspace`、`document`、`style`、`od`、`docx`、`agent` 6 域）；承载重 IO `async` + `spawn_blocking` 与 `compile_od_preview_base64` 装配（详细命令见 [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md)） |
| **L3** | `workspace` | [workspace/mod.rs](../../src-tauri/src/workspace/mod.rs) | 工作区规则（`rules`）、文件树与安全删除（`fs_ops`）、示例目录生成（`sample`）、跨格式全文检索（`search`）与 `notify` v8 实时监听（`watcher` / `watcher_loop`） |
| **L3** | `pdf_exporter` | [pdf_exporter/mod.rs](../../src-tauri/src/pdf_exporter/mod.rs) | `DocBlock` 强类型穷举 HTML 渲染（`html_renderer`）与四级 PDF 导出引擎回退调度（`engines`：LibreOffice → Word COM → Edge/Chrome Headless → 前端打印） |
| **L2** | `docx_compiler` | [docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs) | 确定性纯 Rust OOXML 编译器（`style_builder`、`numbering_xml`、`sections`、`block_emitters`、`table_renderer`、`media_renderer`）；**零依赖 `od_format`** |
| **L2** | `docx_inspector` | [docx_inspector/mod.rs](../../src-tauri/src/docx_inspector/mod.rs) | 外部 `.docx` 主题/样式继承链/编号/页眉页脚解析、统计角色聚类（`role_cluster` / `role_assign` / `style_analysis`）与 AST 导入（`ast_import`） |
| **L2** | `docx_patcher` | [docx_patcher/mod.rs](../../src-tauri/src/docx_patcher/mod.rs) | 存量 `.docx` 字节保留式外科修订（`patch` / `comments` / `xml_helpers`）与 AST 双版本红线导出（`redline` / `redline_xml` / `alignment` / `diff`；生产层内唯一允许调用 `docx_compiler`） |
| **L2** | `od_format` | [od_format/mod.rs](../../src-tauri/src/od_format/mod.rs) | `.od` ZIP 容器打包解包（`container`）、内嵌图片收编与 GC（`assets`）、ODXML 权威写盘（`xml_writer`）与容错解析（`xml_parser*`）；**零依赖 `docx_compiler`** |
| **L1** | `ooxml` | [ooxml/mod.rs](../../src-tauri/src/ooxml/mod.rs) | 共享 OOXML 基础设施：单位换算常量（`spec`）、HSL/十六进制色值（`color`）、XML 写入原语（`xml_writer`）与受控压缩包封装（`package`） |
| **L1** | `style_store` | [style_store/mod.rs](../../src-tauri/src/style_store/mod.rs) | 全局 `.ods` 样式编解码（`ods_codec`）、ID 与几何校验（`validation`）、RFC 6901 Overrides（`overrides`）、目录存取（`store`）与内置预置（`presets`）；**零 `tauri` 依赖** |
| **L1** | `numbering` | [numbering/mod.rs](../../src-tauri/src/numbering/mod.rs) | OD-1 B 原生多级标题编号引擎（`numerals`、`parser`、`pattern_matcher`、`plan`、`unnumbered`）与交叉引用扫描（`cross_ref*`），与 TS 端由 5 组共享夹具锁死同构 |
| **L1** | `recovery` | [recovery.rs](../../src-tauri/src/recovery.rs) | OD-4 B 原生崩溃恢复草稿持久化（`<app_data_dir>/recovery/` SHA-256 文件名派生、跨平台路径键归一化与原子替换） |
| **L1** | `font_checker` | [font_checker.rs](../../src-tauri/src/font_checker.rs) | 本机系统字体目录扫描与中英文字体别名归一化检测 |
| **L1** | `pdf_reader` | [pdf_reader.rs](../../src-tauri/src/pdf_reader.rs) | 纯 Rust `lopdf` PDF 文本提取 |
| **L1** | `pi_sidecar` | [pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) | Node.js Pi Sidecar 子进程监管（`process`）、单调 `instanceId` 标记与去重事件转发（`events`）、协议校验（`protocol`） |
| **L0** | `models` | [models/mod.rs](../../src-tauri/src/models/mod.rs) | 全量领域与 IPC DTO 数据模型（`document`、`style`、`ipc`），统一 `Option<T>` 零 `null` 线缆契约（OD-3 B） |
| **L0** | `common` | [common/mod.rs](../../src-tauri/src/common/mod.rs) | 跨领域无业务依赖底层工具：纯 Rust FIPS 180-4 SHA-256（`crypto`）、原子写盘（`fs_io`）、统一图片策略与 BMP/栅格魔数嗅探（`image`）、ZIP 安全守卫（`zip_guard`）、XML/文本工具（`xml` / `text`） |

> **关键 crate 基线（[Cargo.toml](../../src-tauri/Cargo.toml)）**：`tauri` v2、`tauri-plugin-dialog`、`serde` / `serde_json`、`zip`（仅启用纯 Rust `deflate`）、`quick-xml`、`lopdf`、`walkdir`、`base64`、`uuid`、`tokio`、`notify` v8 —— 全链路零 C/C++/CMake 原生构建依赖。

### 2.2 前端 6 层无环架构（`src/`）

前端通过 [scripts/check-cycles.mjs](../../scripts/check-cycles.mjs)（`npm run check:cycles`）在构建门禁中强制锁死 **0 循环依赖 / 0 DAG 边界违规**：

- **单向层级**：`UI (App.tsx, components/*, hooks/*)` → `Agent (lib/agent/*)` → `Store (store/*)` → `Tauri API (lib/tauri/*)` → `PureLib (lib/* 纯算法)` → `Types & Presets (types/*, presets/*)`。
- **核心子目录职责**：
  - `src/types/`：与 Rust `models` 与 `@onedoc/agent-protocol` 对齐的前端类型契约；
  - `src/presets/`：4 套内置样式预置（`stylePresets.ts`）、色板（`colorPalette.ts`）与欢迎文档（`welcomeDocument.ts`）；
  - `src/lib/`：纯算法子系统（`odxml/`、`numbering/`、`markdown/`、`style/`、`paginator/`、`workspace/`、`crypto/canonicalHash.ts`、`imagePolicy.ts`、`assertNever.ts`、`docDiff.ts`、`docLinter.ts`、`docSearch.ts`、`docUtils.ts`、`pathUtils.ts`）、IPC 桥（`tauri/*`）、实时预览控制器（`odPreviewController.ts`）、配置解析器（`providerUtils.ts`）及 Agent 客户端与工具执行器（`agent/*`）；
  - `src/store/`、`src/hooks/`、`src/components/`：详见 [FRONTEND_AND_STATE.md](./FRONTEND_AND_STATE.md)。

### 2.3 Pi Agent Sidecar 架构（`agent-sidecar/`）

独立的 Node.js ESM 服务（编译产物 `agent-sidecar/dist/server.js`，由 Rust `pi_sidecar` 通过 stdin/stdout JSONL 监管）：

- **物理单一协议源**：[agent-sidecar/src/protocol/](../../agent-sidecar/src/protocol/index.ts)（`rpc.ts`、`toolSchemas.ts`），经 `@onedoc/agent-protocol` 别名同时被 Sidecar 与前端单向消费；
- **运行态与入口**：[server.ts](../../agent-sidecar/src/server.ts)（47 行极薄入口）装配 [runtime.ts](../../agent-sidecar/src/runtime.ts)、[runtimeConfig.ts](../../agent-sidecar/src/runtimeConfig.ts)、[runtimeSessionHandlers.ts](../../agent-sidecar/src/runtimeSessionHandlers.ts) 与 [transport.ts](../../agent-sidecar/src/transport.ts)；
- **三通道路由与凭据库**：[streamRouter.ts](../../agent-sidecar/src/streamRouter.ts)、[channelRegistries.ts](../../agent-sidecar/src/channelRegistries.ts)、[providerCatalog.ts](../../agent-sidecar/src/providerCatalog.ts)、[customEndpoint.ts](../../agent-sidecar/src/customEndpoint.ts)、[authManager.ts](../../agent-sidecar/src/authManager.ts) 与 [credentials/](../../agent-sidecar/src/credentials/index.ts)（`fileCredentialStore`、`lockManager`、`atomicReplaceWindows`、`atomicReplacePosix`、`pathAndSchema`、`types`）；
- **工具桥接与会话压缩**：[tools.ts](../../agent-sidecar/src/tools.ts)（`HostToolBridge` 串行回调宿主并透传真实布尔 `isError`）、[sessionStore.ts](../../agent-sidecar/src/sessionStore.ts) 与 [sessionCompaction.ts](../../agent-sidecar/src/sessionCompaction.ts)。

---

## 3. 三通道预览与编辑管线

[DocumentCanvas.tsx](../../src/components/canvas/DocumentCanvas.tsx) 按打开文件类型与视图模式（`ViewMode = "preview" | "docx_preview" | "split" | "source"`）分派至三条互补的渲染通道（架构取舍见 [ADR-0003](../adr/0003-dual-channel-preview-architecture.md)）：

```mermaid
flowchart LR
  AST["Active DocDocument + effectiveStyle + odAssets"] --> FAST["Channel 1: Fast AST-to-CSS\nPagedPreview + style/cssMapper"]
  AST --> LIVE["Channel 2: Live True DOCX\nLiveOdDocxPreview -> compile_od_preview_base64\n-> docx-preview + lib/paginator"]
  SRC["ODXML / Markdown / Text Source"] <-->|"Bidirectional Sync"| AST
  SRC --> CM["CodeMirror 6 (CodeEditor)\nsource / split ViewMode"]
  EXT_DOCX["External .docx (Read-Only)"] --> DOCX_PANE["Channel 3a: DocxPreviewPane\nread_file_base64 -> docx-preview"]
  EXT_PDF["External .pdf (Read-Only)"] --> PDF_PANE["Channel 3b: PdfPreviewPane\nNative PDF View + Import to .od"]
```

1. **快通道（交互式 AST → CSS 纸张画布）**：[PagedPreview.tsx](../../src/components/preview/PagedPreview.tsx) + [cssMapper.ts](../../src/lib/style/cssMapper.ts) 将 `DocBlock[]` 与原子派生的 `effectiveStyle` 实时映射为毫米比例纸张 DOM，支持 60fps 样式微调、行内编辑（`BlockInlineEditor`）、Agent 红/绿块级 Diff 审阅（`DiffReviewBlock`）与 `@media print` 浏览器兜底打印。
2. **高保真 Word 实景通道（`.od` 实时真 DOCX 预览）**：[LiveOdDocxPreview.tsx](../../src/components/canvas/LiveOdDocxPreview.tsx) 经 [odPreviewController.ts](../../src/lib/odPreviewController.ts) 计算内容/样式/资产复合缓存键并调用 Rust `compile_od_preview_base64` 内存生成真 `.docx`，通过双缓冲 staging DOM + `docx-preview` + [src/lib/paginator/](../../src/lib/paginator/index.ts) 完成精确跨页与域代码预览；桌面端编辑 `.od` 时支持后台预挂载以消除视图切换闪烁。
3. **外部原生只读与源码通道**：外部 `.docx` 由 [DocxPreviewPane.tsx](../../src/components/docx/DocxPreviewPane.tsx) 经 `read_file_base64` + `docx-preview` + [useDocxViewport.ts](../../src/components/canvas/useDocxViewport.ts) 渲染（并可唤起无损外科修订 `DocxPatchModal`、样式提取或转 `.od`）；外部 `.pdf` 由 [PdfPreviewPane.tsx](../../src/components/docx/PdfPreviewPane.tsx) 预览并支持通过 Store 导入为 `.od`；[CodeEditor.tsx](../../src/components/CodeEditor.tsx)（CodeMirror 6）承接 ODXML / Markdown / 纯文本的源码与分屏编辑。

---

## 4. 全量持久化布局（磁盘路径 & `localStorage`）

### 4.1 磁盘持久化路径全景

| 持久化目录 / 文件 | 拥有模块 | 格式与写入语义 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `<workspace>/**/*.od` | `od_format` / `commands/od` | 受限 ZIP（`manifest.json` + `doc.xml` + `style.json` + `overrides.json` + `assets/*`），原子替换 | 核心语义文档包（详见 [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md)） |
| `<app_data_dir>/styles/*.ods` | `style_store` / `commands/style` | `onedoc-style` v1 JSON，ID 校验 + 原子替换 | 本机全局自定义样式模板库（详见 [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)） |
| `<app_data_dir>/recovery/{path\|doc}_<sha256前32hex>.json` | `recovery` / `commands/od` | JSON（`RecoveryDraft`），SHA-256 派生文件名 + `atomic_write` | OD-4 B 原生 `.od` 崩溃恢复草稿（前端 FIFO IPC 队列串行化，**已彻底废除 `localStorage` 恢复草稿**） |
| `<workspace>/.onedoc/sessions/*.jsonl` & `*.meta.json` | `agent-sidecar/src/sessionStore.ts` | JSONL 消息流 + 元数据 JSON（支持 `compact` 原子重写） | 按工作区隔离的 Pi Agent 多轮会话历史与压缩快照 |
| `$PI_CODING_AGENT_DIR/auth.json`（默认 `~/.pi/agent/auth.json`，Windows `%USERPROFILE%\.pi\agent\auth.json`） | `agent-sidecar/src/credentials/*` | JSON，`proper-lockfile` 跨进程目录锁 + 原子替换（Windows 私有 DACL / POSIX `0o600`） | 与原生 `pi` CLI 共享的 OAuth 令牌与内置服务商 API Key 凭据库 |

> **历史迁移说明**：全局样式库主存储统一为 `<app_data_dir>/styles/*.ods`；首次打开含旧版工作区遗留样式目录的工程时，`migrate_legacy_styles` 仅执行**一次性只读迁移**（并登记至 `onedoc.migratedStyleWorkspaces.v1`），不再向工作区写入样式文件。

### 4.2 前端 `localStorage` 全量键清单（共 8 项，由 `INV-6` 自动核验）

| Key | 定义位置 | 存储内容与安全/生命周期约束 |
| :--- | :--- | :--- |
| `onedoc.autoSaveEnabled.v1` | [autoSaveController.ts](../../src/store/services/autoSaveController.ts) | 布尔字符串（`"true"` / `"false"`），控制 1500ms 桌面端自动保存开关 |
| `onedoc.customEndpointDraft.v1` | [providerUtils.ts](../../src/lib/providerUtils.ts) | 自定义端点非敏感表单草稿（`baseUrl` / `model` / `api`）；**严格剥离且主动清洗历史明文 `apiKey`**（密钥仅驻留 UI 内存态） |
| `onedoc.customStyles.v1` | [styleHelpers.ts](../../src/store/services/styleHelpers.ts) | 非 Tauri 纯浏览器降级模式下的自定义样式缓存及一次性向 `.ods` 迁移的遗留来源 |
| `onedoc.lastWorkspace.v1` | [workspaceHelpers.ts](../../src/store/services/workspaceHelpers.ts) | 上次打开的本地工作区绝对路径，用于启动自动恢复工作区 |
| `onedoc.legacyStylesMigrated.v1` | [styleHelpers.ts](../../src/store/services/styleHelpers.ts) | 一次性标记（`"true"`），标识浏览器历史 `onedoc.customStyles.v1` 已导入 `<app_data_dir>/styles/*.ods` |
| `onedoc.migratedStyleWorkspaces.v1` | [styleHelpers.ts](../../src/store/services/styleHelpers.ts) | 字符串数组 JSON，记录已完成旧工作区样式一次性只读导入的工作区路径集合 |
| `onedoc.providerConfig.v1` | [providerUtils.ts](../../src/lib/providerUtils.ts) | 三通道 AI 服务商选择配置（`oauth` / `apikey` / `custom`、服务商 ID、模型 ID、思考强度与端点元数据） |
| `onedoc.recentColors.v1` | [colorPalette.ts](../../src/presets/colorPalette.ts) | 最多 8 个大写 `#RRGGBB` 最近使用颜色数组，供颜色选择器复用 |

---

## 5. 范围外已知基线（Known Limitations）

以下三项限制已正式登记于 [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md)，属于当前本地桌面开发阶段的公开已知边界（**常规开发与维护 PR 严禁未经立项评审顺带臆改**，将在面向外部终端用户公开发布安装包前单独立项治理）：

1. **WebView CSP 尚未收紧**：[src-tauri/tauri.conf.json](../../src-tauri/tauri.conf.json) 当前配置 `"security": { "csp": null }`。
2. **基础读写 IPC 未施加工作区围栏**：`read_text_file`、`write_text_file` 与 `read_file_base64` 当前接受绝对路径而未校验是否位于已打开工作区根目录内（仅 `delete_workspace_file` 与 `read_local_image_data_uri` 强制执行 `canonicalize` 工作区边界检查）。
3. **Sidecar 运行期依赖宿主 `node`**：[pi_sidecar/process.rs](../../src-tauri/src/pi_sidecar/process.rs) 运行期依赖宿主环境中的 `node`（或环境变量 `ONEDOC_NODE_PATH`）；`tauri.conf.json` 当前未配置 `externalBin` / `resources` 将 `agent-sidecar/dist/server.js` 与精简 Node 运行时打入桌面安装包。

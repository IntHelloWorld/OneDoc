# OneDoc Tauri IPC 与 Pi Sidecar RPC 协议规范

> 本文档是 OneDoc 全量 Tauri Commands、Tauri Events、IPC 线缆序列化契约（OD-3 B）、崩溃恢复草稿持久化（OD-4 B）、Pi Sidecar JSONL RPC 协议（`@onedoc/agent-protocol`）以及三通道鉴权与凭据隔离机制的**唯一真相源（SSOT）**，核验基线为 [lib.rs](../../src-tauri/src/lib.rs)、[commands/mod.rs](../../src-tauri/src/commands/mod.rs)、[recovery.rs](../../src-tauri/src/recovery.rs)、[pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs)、[workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs)、[src/lib/tauri/index.ts](../../src/lib/tauri/index.ts)、[odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts)、[rpc.ts](../../agent-sidecar/src/protocol/rpc.ts)、[runtime.ts](../../agent-sidecar/src/runtime.ts)、[streamRouter.ts](../../agent-sidecar/src/streamRouter.ts)、[authManager.ts](../../agent-sidecar/src/authManager.ts)、[credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts) 与 [providerUtils.ts](../../src/lib/providerUtils.ts)。Agent 15 个工具的业务逻辑与 `docLinter` 规则请见 [AGENT_TOOLS_AND_LINTER.md](./AGENT_TOOLS_AND_LINTER.md)。

---

## 1. 全量 Tauri Commands 契约（43 个活跃命令）

### 1.1 自动校验命令索引

<!-- AUTO-GEN:IPC-COMMANDS -->
> **自动校验 Tauri Commands 索引（共 43 项，按字母序）**：`analyze_docx_styles` · `apply_role_mapping_to_profile` · `check_installed_fonts` · `clear_recovery_draft` · `compile_od_preview_base64` · `create_od_file` · `create_sample_workspace` · `delete_installed_style` · `delete_workspace_file` · `export_docx` · `export_docx_redline` · `export_pdf` · `export_style_ods` · `extract_docx_style_profile` · `extract_docx_text` · `extract_od_text` · `extract_pdf_text` · `get_workspace_watch_status` · `import_docx_to_ast_with_mapping` · `import_style_ods` · `inspect_docx_paragraphs` · `list_installed_styles` · `load_recovery_draft` · `migrate_legacy_styles` · `open_external_url` · `patch_docx` · `pi_send_command` · `pi_sidecar_status` · `pi_start_sidecar` · `pi_stop_sidecar` · `read_file_base64` · `read_local_image_data_uri` · `read_od_file` · `read_text_file` · `read_workspace_file` · `save_installed_style` · `save_recovery_draft` · `scan_workspace` · `search_workspace` · `unwatch_workspace` · `watch_workspace` · `write_od_file` · `write_text_file`
<!-- /AUTO-GEN:IPC-COMMANDS -->

> **跨端双锁门禁**：[ipcContract.golden.test.ts](../../src/types/__tests__/ipcContract.golden.test.ts) 断言 Rust `generate_handler!` 与 TS `src/lib/tauri/*.ts` 全部 `invoke()` 命令名集合 **43 == 43** 严格双向相等；`node scripts/verify-docs.mjs`（INV-1）同步锁死 Rust 注册表与本文档一致。按 OD-2 A，6 个业务零调用历史命令（`load_workspace_styles`、`save_workspace_style`、`import_docx_to_ast`、`llm_chat_stream`、`llm_cancel_stream`、`llm_test_connection`）及 `llm_proxy.rs` 已彻底移除。

### 1.2 分域命令规格明细

#### A. 工作区文件与目录监听（11 命令 · [workspaceApi.ts](../../src/lib/tauri/workspaceApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `scan_workspace` | `async` (`spawn_blocking`) | `rootPath` | `FileTreeNode[]` | 递归扫描支持类型（`.od`/`.docx`/`.pdf`/`.md`/`.txt`/`.json`），最大深度 6，忽略隐藏文件与依赖目录；根目录异常返回 `[WORKSPACE_NOT_FOUND]` / `[NOT_A_DIRECTORY]` / `[PERMISSION_DENIED]` |
| `watch_workspace` | `async` (`spawn_blocking`) | `rootPath` | `number` (`watchId`) | 启用 `notify` 递归监听；切换目录前先摘除旧句柄防僵尸监听；返回单调递增 `watchId` |
| `unwatch_workspace` | `async` | `watchId` | `boolean` | 仅当 `watchId` 匹配当前活跃或待提交监听时终止并返回 `true` |
| `get_workspace_watch_status` | `async` | `watchId` | `WorkspaceWatchStatus` | 查询监听生命周期状态（`active` / `stopped` / `superseded` / `detached_emit_error` / `detached_task_exited` / `unknown`） |
| `read_workspace_file` | `async` (`spawn_blocking`) | `path` | `WorkspaceFileContent` | 识别文件类型；`.od`/`.docx` 返回空文本由专用命令接管，`.pdf` 经 `lopdf` 提取文本，其余 UTF-8 读取 |
| `read_text_file` | `async` (`spawn_blocking`) | `path` | `string` | 直接读取 UTF-8 文本文件（范围外已知基线：接受绝对路径，见 [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md)） |
| `write_text_file` | `async` (`spawn_blocking`) | `path`, `content`, `createNew?` | `void` | 写入 UTF-8 文本；`createNew: true` 时独占新建（目标已存在即拒错），否则自动创建父目录覆写 |
| `read_file_base64` | `async` (`spawn_blocking`) | `path` | `string` | 读取任意文件并标准 Base64 编码（用于只读 `.docx` 交由前端 `docx-preview` 渲染） |
| `delete_workspace_file` | `async` (`spawn_blocking`) | `workspaceRoot`, `filePath` | `void` | 对两路径执行 `fs::canonicalize`，强制校验 `target.starts_with(root)`，越界直接安全拦截 |
| `search_workspace` | `async` (`spawn_blocking`) | `rootPath`, `query`, `maxResults?`, `caseSensitive?` | `WorkspaceSearchHit[]` | 跨 `.od`/`.docx`/`.pdf`/`.md`/`.txt`/`.json` 全文检索；最大深度 8，纯文本单文件上限 2 MiB，结果上限夹紧至 `[1, 500]`（默认 50） |
| `create_sample_workspace` | `async` (`spawn_blocking`) | `targetDir` | `string` | 生成示例工作区（含预置 `.od`、`.docx`、`.md` 示例文稿）并返回规范目录路径 |

#### B. `.od` 文档包与受限本地图片读取（6 命令 · [documentApi.ts](../../src/lib/tauri/documentApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `read_od_file` | `async` (`spawn_blocking`) | `path` | `OdPackagePayload` | 解包校验 `.od` ZIP（单条 ≤ 20 MiB、总量 ≤ 64 MiB、条目 ≤ 1024、防 Zip-Slip）；解析 `manifest.json` / `doc.xml` / `style.json` / `overrides.json` / `assets/*` |
| `write_od_file` | `async` (`spawn_blocking`) | `path`, `doc`, `templateSnapshot`, `docOverrides?`, `workspaceRoot?`, `sourceOdPath?`, `fallbackAssets?` | `OdSaveResult` | 按 Rust 权威 writer 规范化 `doc.xml`、去重写入 `assets/*` 与未引用资产 GC，原子替换落盘 |
| `create_od_file` | `async` (`spawn_blocking`) | `path`, `doc`, `templateSnapshot`, `docOverrides?`, `workspaceRoot?` | `OdSaveResult` | 以 `create_new: true` 独占创建新 `.od` 包，若目标路径已存在则失败，防止竞态覆盖 |
| `compile_od_preview_base64` | `async` (`spawn_blocking`) | `doc`, `style`, `odPath?`, `workspaceRoot?` | `string` | 内存编译高保真 `.docx` 字节并返回 Base64，供前端“Word 实景预览”消费 |
| `extract_od_text` | `async` (`spawn_blocking`) | `path` | `string` | 从 `.od` 包提取纯文本（供参考资料阅读与工作区检索复用） |
| `read_local_image_data_uri` | `async` (`spawn_blocking`) | `imagePath`, `workspaceRoot?` | `string` | **仅限用户显式插图文件选择器调用，严禁暴露给 Agent 工具**；拒 UNC 路径，强制工作区边界、`≤ 20 MiB` 及 PNG/JPEG/GIF/WebP/BMP 魔数核验 |

#### C. 崩溃恢复草稿持久化（OD-4 B · 3 命令 · [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `save_recovery_draft` | `async` (`spawn_blocking`) | `draft: RecoveryDraft` | `RecoveryDraft` | 原子写入 `<app_data_dir>/recovery/{path\|doc}_<sha256前32hex>.json`；校验非空 `docId`/`xml` 且 `xml ≤ 20 MiB`，缺失 `savedAt` 时自动补填 UTC ISO 时间戳 |
| `load_recovery_draft` | `async` (`spawn_blocking`) | `filePath?`, `docId?` | `RecoveryDraft \| null` | 至少提供一个键；按 `filePath` 优先、`docId` 兜底查找；单文件上限 `24 MiB`，损坏 JSON 显式报错不静默吞错 |
| `clear_recovery_draft` | `async` (`spawn_blocking`) | `filePath?`, `docId?` | `boolean` | 清理 `filePath` 与/或 `docId` 对应全部候选草稿；至少删掉 1 份返回 `true`，幂等无文件返回 `false` |

#### D. 本机全局样式库 `.ods`（6 命令 · [styleApi.ts](../../src/lib/tauri/styleApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `list_installed_styles` | `async` (`spawn_blocking`) | 无 | `StyleProfile[]` | 枚举 `<app_data_dir>/styles/*.ods` 全部合法自定义样式 |
| `save_installed_style` | `async` (`spawn_blocking`) | `profile` | `StyleProfile` | 校验 `validate_style_id`（1–128 ASCII、拒保留名）与 `validate_style_profile` 几何不变量后原子写入 `.ods` |
| `delete_installed_style` | `async` (`spawn_blocking`) | `styleId` | `boolean` | 校验 `styleId` 后删除 `<app_data_dir>/styles/<styleId>.ods`（禁止删除内置预置） |
| `export_style_ods` | `async` (`spawn_blocking`) | `profile`, `targetPath` | `string` | 将样式模板原子导出为标准 `onedoc-style` v1 `.ods` 文件 |
| `import_style_ods` | `async` (`spawn_blocking`) | `sourcePath` | `StyleProfile` | 拒绝 LibreOffice ZIP `.ods`（拒 `PK` 魔数/NUL/超 5 MiB）；若 ID 与 4 套内置预置冲突自动重命名防遮蔽 |
| `migrate_legacy_styles` | `async` (`spawn_blocking`) | `legacyProfiles`, `workspaceRoot?` | `StyleProfile[]` | 一次性只读导入历史 `localStorage` 与旧工作区样式至 `<app_data_dir>/styles/*.ods`，不覆盖已有同名 `.ods` |

#### E. DOCX / PDF 编译、导入、无损修订与字体检测（12 命令 · [documentApi.ts](../../src/lib/tauri/documentApi.ts) & [styleApi.ts](../../src/lib/tauri/styleApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `export_docx` | `async` (`spawn_blocking`) | `doc`, `style`, `outputPath`, `workspaceRoot?`, `odPath?` | `string` | 确定性编译输出 `.docx`；提供 `odPath` 时自动挂载 `.od` 内嵌 `assets/*` |
| `export_docx_redline` | `async` (`spawn_blocking`) | `baseDoc`, `proposedDoc`, `style`, `outputPath`, `author?`, `odPath?` | `string` | 编译基准与提案双版本并生成带 Word `<w:ins>`/`<w:del>` 修订痕迹的 `.docx`；支持 `odPath` 渲染 `.od` 内嵌图片（OD-3 B） |
| `export_pdf` | `async` (`spawn_blocking`) | `doc`, `style`, `outputPath`, `workspaceRoot?`, `htmlContent?`, `odPath?` | `PdfExportResult` | 支持 `odPath` 渲染 `.od` 内嵌图片（OD-3 B）；引擎回退顺序：`LibreOffice` → `Word COM (Windows)` → `Edge/Chrome Headless` → `{ ok: false, fallbackPrint: true }` 交由前端系统打印 |
| `check_installed_fonts` | `async` (`spawn_blocking`) | `fonts: string[]` | `FontCheckResult[]` | 扫描系统字体目录并做中英文字体别名归一化匹配，返回安装状态与命中字体文件路径 |
| `inspect_docx_paragraphs` | `async` (`spawn_blocking`) | `path` | `DocxParagraphInfo[]` | 经 `common::zip_guard` 安全解包后扫描外部 `.docx` 段落索引、文本、样式 ID、表内标记与绘图对象标记 |
| `patch_docx` | `async` (`spawn_blocking`) | `sourcePath`, `outputPath`, `operations`, `author?` | `DocxPatchResult` | 无损字节切片修订外部 `.docx`（5 种 `DocxPatchOperation`，支持 Track Changes 与 Word 批注，非修改条目逐字节原样复制） |
| `extract_docx_style_profile` | `async` (`spawn_blocking`) | `path`, `baseProfile` | `ExtractedStyleResult` | `analyze_docx_styles` 的单步快捷包装，直接返回自动映射后的 `StyleProfile` 与摘要 |
| `analyze_docx_styles` | `async` (`spawn_blocking`) | `path`, `baseProfile` | `DocxStyleAnalysis` | 逆向解析 `.docx` 主题/样式继承链（≤ 10 层）/编号/版心并输出确定性 `InferredRoleCluster` 聚类 |
| `apply_role_mapping_to_profile` | 同步 | `analysis`, `mapping` | `StyleProfile` | 按用户确认的聚类-角色映射合成最终 `StyleProfile` |
| `import_docx_to_ast_with_mapping` | `async` (`spawn_blocking`) | `path`, `styleProfileId`, `roleOverrides?` | `DocDocument` | 按确认后的角色映射将外部 `.docx` 转换为语义 `DocDocument` AST |
| `extract_docx_text` | `async` (`spawn_blocking`) | `path` | `string` | 安全提取外部 `.docx` 纯文本 |
| `extract_pdf_text` | `async` (`spawn_blocking`) | `path` | `string` | 使用纯 Rust `lopdf` 提取 `.pdf` 可读文本 |

#### F. Pi Sidecar 进程监管与外部浏览器唤起（5 命令 · [sidecarApi.ts](../../src/lib/tauri/sidecarApi.ts) & [workspaceApi.ts](../../src/lib/tauri/workspaceApi.ts)）

| 命令名 | 执行模型 | 核心入参（JS camelCase） | 返回类型 | 语义与安全约束 |
| :--- | :---: | :--- | :--- | :--- |
| `pi_sidecar_status` | `async` | 无 | `PiSidecarStatus` | 检查子进程存活态并返回 `{ running, instanceId, entryPath?, lastError? }` |
| `pi_start_sidecar` | `async` | 无 | `PiSidecarStatus` | `lifecycle_lock` 串行化幂等拉起 `node agent-sidecar/dist/server.js`，分配严格单调 `instanceId` 并启动 stdout/stderr 读取器 |
| `pi_send_command` | `async` | `commandJson`, `expectedInstanceId?` | `number` (`deliveredInstanceId`) | 向 Sidecar stdin 写入单行 JSONL；传入 `expectedInstanceId` 时强校验当前存活实例匹配，不匹配直接返回 `[SIDECAR_INSTANCE_MISMATCH]` 且**不触发自动重启** |
| `pi_stop_sidecar` | `async` | 无 | `void` | 终止子进程并带 3s 有界等待；若 kill 或等待超时且子进程仍存活，保留存活句柄并返回 `[SIDECAR_STOP_FAILED]` |
| `open_external_url` | 同步 | `url` | `void` | 仅放行 `http://` 与 `https://`；Windows 经隐藏 PowerShell `Start-Process -FilePath $env:ONEDOC_OPEN_URL` 环境变量传参，杜绝命令行注入与 `&` 截断 |

### 1.3 OD-3 B 线缆零 `null` 契约与 OD-4 B 崩溃恢复细则

1. **OD-3 B 线缆零 `null` 规则**：
   - 所有跨端 IPC 返回与双向 DTO 的 Rust `Option<T>` 字段统一声明 `#[serde(skip_serializing_if = "Option::is_none")]`（反序列化侧 `DocBlock` 与 `DocxPatchOperation` 同时兼容 `camelCase` 与历史 `snake_case` 别名），确保 Rust 序列化输出与 TS 可选字段 `?:` 严格一致，不再出现显式 JSON `null`。
   - 13 组 G1 黄金夹具位于 `src-tauri/tests/fixtures/ipc/*.json`（覆盖 `doc_document`、`style_profile`、`od_package_payload`、`docx_style_analysis`、`docx_paragraph_info`、`docx_patch_operation`、`docx_patch_result`、`pdf_export_result`、`font_check_result`、`workspace_search_hit`、`pi_sidecar_status`、`workspace_watch_status`、`recovery_draft`），由 [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) 与 [ipcContract.golden.test.ts](../../src/types/__tests__/ipcContract.golden.test.ts) 双端校验字节级 round-trip 与递归零 `null`。
2. **OD-4 B 崩溃恢复路径归一化与原子落盘**：
   - 恢复目录固定为 `<app_data_dir>/recovery/`，文件名仅由规范化路径或 `docId` 的 SHA-256 前 32 位小写十六进制派生（`path_<32hex>.json` / `doc_<32hex>.json`），彻底消除路径穿越与 Windows 保留名风险。
   - Windows 路径键归一化（`normalize_recovery_path_key`，与 `src/lib/pathUtils.ts` 对齐）：去 `\\?\` / `\\?\UNC\` 前缀、反斜杠转正斜杠、去尾斜杠（盘符根除外）并全小写折叠，确保同一文件的多种路径形态命中唯一草稿；POSIX 保持大小写敏感。
   - 写入经 `common::fs_io::atomic_write`（同目录临时文件 + `sync_all()` + 原子替换），不留 `.tmp` 残片；按 OD-4 B，前端 [odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts) 已全面切换至原生 [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts) 并通过 FIFO IPC 队列串行化 save/load/clear 防乱序竞争，历史 `localStorage` 草稿代码已彻底清零（不留双轨回退）。

---

## 2. Tauri Events 契约（5 个后端推送事件）

| 事件名 | Rust 发射者 | TS 订阅包装 | 载荷 Schema（camelCase） | 并发与防乱序语义 |
| :--- | :--- | :--- | :--- | :--- |
| `workspace-changed` | [workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs) | `subscribeWorkspaceChanged` | `{ rootPath: string, watchId: number }` | 250ms 防抖 + 1000ms 最大等待合批；过滤忽略目录、不支持扩展名及深度 > 7 段路径；前端按 `watchId` 丢弃过时监听事件 |
| `workspace-watch-error` | [workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs) | `subscribeWorkspaceWatchError` | `{ rootPath: string, watchId: number, kind: "not_found" \| "permission" \| "io_error" \| "watcher", message: string }` | 错误通道有界容量 16 且 `select!` 优先消费；若 `app.emit` 自身失败，后端自动摘除监听器并记录 `detached_emit_error` |
| `pi-agent-event` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiAgentEvent` | `SidecarRpcEvent`（即 `RpcEvent & { instanceId: number, sidecarInstanceId: number }`） | 转发除 `tool_call_request` 外的全部 Sidecar stdout JSONL 事件；Rust 强制覆盖注入单调 `instanceId`（并附兼容字段 `sidecarInstanceId`） |
| `pi-tool-request` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiToolRequest` | `{ callId: string, name: string, args: unknown, instanceId: number, sidecarInstanceId: number }` | 独立事件通道转发 `type === "tool_call_request"`，避免与高频流式文本事件互相阻塞 |
| `pi-sidecar-exit` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiSidecarExit` | `{ instanceId: number, reason: string, lastError?: string }` | 每个 `instanceId` 严格去重仅发射一次（有界已退出集合 64 + 单调 `evicted_exit_watermark`）；旧实例迟到 EOF 绝不覆写已重启的新实例状态 |

---

## 3. Pi Sidecar 进程监管与 JSONL RPC 协议

### 3.1 入口解析、生命周期与传输层

- **协议单一真相源**：[agent-sidecar/src/protocol/rpc.ts](../../agent-sidecar/src/protocol/rpc.ts) 与 [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts) 通过 `@onedoc/agent-protocol` 路径别名被 Sidecar 与前端共同单向消费。
- **入口查找顺序（`resolve_sidecar_entry`）**：`ONEDOC_PI_SIDECAR_PATH` 环境变量 → `<cwd>/agent-sidecar/dist/server.js` → `<cwd>/../agent-sidecar/dist/server.js` → `<exe_dir>/agent-sidecar/dist/server.js` → `<resource_dir>/agent-sidecar/dist/server.js`。
- **进程启动与退出清理**：通过 `ONEDOC_NODE_PATH`（默认宿主 `node`）+ `kill_on_drop(true)`（Windows 附加 `CREATE_NO_WINDOW`）拉起，stdin/stdout 以 UTF-8 JSONL（每帧一行 `\n`）双向通信；stderr 非空行写入当前实例 `lastError`；应用退出钩子（`RunEvent::Exit`）调用 `PiSidecarManager::stop_sync()` 与 `WorkspaceWatcherManager::stop_sync()` 零残留清理。

### 3.2 入站 `RpcCommand`（20 种指令 · `KNOWN_RPC_COMMAND_TYPES`）

所有入站 JSON 帧在分发前先经 `validateInboundRpcCommand()` 严格校验（非对象、未知指令、非法 `requestId` 或缺字段直接拒错返回 `command_result(ok: false)` / `test_connection_result(ok: false)` / `error`）：

| 控制域 | 指令名 (`type`) | 核心字段与 ACK 行为 |
| :--- | :--- | :--- |
| **配置与状态** | `configure` | `SidecarProviderConfig` + `requestId?` + `configRevision?`；经 `configureQueue` FIFO 串行校验并提交模型配置，成功推送 `state` + ACK `{ mode, provider, model, api, configRevision }` |
| | `get_state` | `requestId?`；等待 `configureQueue` 与 `sessionQueue` 排空后推送 `state` 并 ACK 完整快照（含 `configRevision` 与 `maxSeenConfigRevision`） |
| | `test_connection` | `requestId`（必填）, `mode?`, `provider`, `api`, `baseUrl`, `apiKey`, `model`；独立隔离测试连接，回发 `test_connection_result`（不走 `command_result`） |
| **服务商与鉴权** | `list_providers` | `requestId?`；探测全部内置服务商双通道鉴权状态，推送 `providers_catalog` 并 ACK 元数据 |
| | `login_start` / `login_prompt_response` / `login_cancel` | `loginId`, `providerId`, `authType: "oauth" \| "api_key"` / `promptId`, `value?`, `cancelled?`；驱动异步交互式 OAuth/API 登录状态机 |
| | `logout` | `requestId?`, `providerId`, `authType?`；按类型条件原子删除 `auth.json` 凭据，ACK `{ removed, reason, committed: true, catalogRefreshed, catalogError? }` |
| | `set_api_key` / `clear_api_key` | `requestId?`, `providerId`, (`apiKey`)；单锁原子写入或清除本地 API Key（空串走清除语义），保留并发写入的 `env` 身份配置 |
| **对话与流控** | `prompt` | `requestId?`, `message`, `systemPrompt`, `expectedConfigRevision?`；校验配置代次与非忙碌后启动 `agent.prompt()`，ACK `{ started: true, configRevision, sessionId, model, mode }` |
| | `steer` / `follow_up` | `message`；分别向运行中 Agent 注入途中纠偏（`steeringMode: "one-at-a-time"`）或轮次后续问（`followUpMode: "one-at-a-time"`） |
| | `abort` | 无附加字段；立即触发当前运行 `AbortSignal` |
| | `compact` | `requestId?`；空闲时经 `sessionQueue` 压缩早期消息（保留最近 6 条），原子重写 `.jsonl` 与 `.meta.json` 并推送 `compacted` |
| **会话持久化** | `reset` | `requestId?`, `sessionId?`, `docKey?`；中止当前流（如运行中）、重置内存上下文、生成新 `sessionId` 并推送 `state` |
| | `list_sessions` | `requestId?`, `workspacePath?`, `docKey?`, `unfiltered?`；等待 `sessionQueue` 后枚举 `<workspace>/.onedoc/sessions/`；`unfiltered: true` 开启严格解析用于权威删除核销且不发 `sessions_list` 广播 |
| | `load_session` | `requestId?`, `workspacePath?`, `sessionId`；先验证会话存在，中止旧流、重建系统提示与历史消息，更新 `workspaceBindingSeq` 并推送 `session_loaded` + `state` |
| | `delete_session` | `requestId?`, `workspacePath?`, `sessionId`, `docKey?`；删除活跃会话前先加入 `suppressedPersistenceSessionIds` 再中止并等待空闲，防止 `agent_end` 回写复活已删文件 |
| **宿主工具回传** | `tool_call_result` | `callId`, `result: string`, `isError?: boolean`；唤醒 `HostToolBridge` 等待中的工具 Promise |

### 3.3 出站 `RpcEvent`（16 种事件帧）

- **启动与状态**：`ready`（`version: "1.6.0"`, `tools: string[]`）、`state`（`sessionId`, `isStreaming`, `messageCount`, `tools`, `config` 脱敏 `hasApiKey`, `configRevision`, `maxSeenConfigRevision`）、`command_result`（`requestId`, `command`, `ok`, `error?`, `data?`）、`error`。
- **服务商与登录交互**：`providers_catalog`（`authFilePath`, `authStoreError?`, `providers: ProviderSummary[]`）、`auth_event`（含 `auth_url` / `device_code` / `info` / `progress`）、`auth_prompt`（`text | secret | select | manual_code`）、`auth_prompt_cancelled`（本地回调先行完成时自动取消手填提示）、`auth_complete`、`auth_error`。
- **Agent 流式事件**：`agent_event` 包裹 10 种 `NormalizedAgentEvent`（`agent_start`、`turn_start`、`text_delta`、`thinking_delta`、`toolcall_start`、`tool_execution_start`、`tool_execution_end`、`turn_end`、`agent_end`、`error`）、`tool_call_request`、`compacted`、`test_connection_result`。
- **会话事件**：`sessions_list`、`session_loaded`（含 `requestId?` 与合并连续助手轮次后的 `RestoredUiMessage[]`）。

### 3.4 分布式一致性与防乱序不变量

1. **`requestId` ACK 与未知状态核对（[rpcTransport.ts](../../src/lib/agent/rpcTransport.ts) / [reconciler.ts](../../src/lib/agent/reconciler.ts)）**：
   - 前端 `sendPiCommandWithAckMeta` 为关键命令分配全局递增 `requestId`，收到 `command_result` 后严格校验：① 来源 `instanceId` 匹配；② `typeof ok === "boolean"`；③ `ev.command === waiter.command`；④ 通过对应指令的 schema 校验器（如 `validateConfigureAck` / `validatePromptAck` / `validateDeleteSessionAck`）。
   - 异常被精确分类为 5 种 `RpcCommandError.outcome`：`rejected`（服务端明确拒绝）、`transport_error`（写入 stdin 失败）、`unknown_disconnected`（发出后实例退出）、`unknown_timeout`（超时，并记入 `timedOutRpcCommands` 60s 窗口捕获迟到 ACK）、`unknown_invalid_ack`。凡属 `unknown_*` 一律触发有界核对队列 `scheduleStateReconcileAfterUnknownOutcome`（按受影响域串行补发 `list_providers` / `get_state` / `list_sessions(unfiltered: true)`），**绝不臆断成功或私自清空 UI 状态**。
2. **`expectedInstanceId` 严格实例栅栏**：
   - Rust `pi_send_command` 在收到 `Some(expected)` 时拒绝一切 `running == false || instance_id != expected` 的写入并返回 `[SIDECAR_INSTANCE_MISMATCH]`，**绝不隐式重启**；
   - 前端对每条入站事件（含 `pi-tool-request`）先经 `acceptInboundSidecarInstance` 过滤，丢弃缺失/非法/已退出/旧代次 `instanceId` 的事件；工具执行完毕回传 `tool_call_result` 前二次核验 `reqInstanceId` 仍为当前存活实例，防止慢工具把结果写进重启后的新进程。
3. **`configRevision` 与 `maxSeenConfigRevision` 代次锁**：
   - Sidecar 追踪 `committedConfigRevision` 与 `latestRequestedConfigRevision`；即使先前 `configure(rev=N)` 校验失败，高水位 `maxSeenConfigRevision` 仍保留为 `N`，前端重连已运行 Sidecar 时必须先调 `get_state` 将本地 `configRevisionCounter` 对齐至 `max(configRevision, maxSeenConfigRevision)`。
   - `configure` 在异步 `validateModel()` 前后双次核对代次：落后代次报 `[CONFIG_REVISION_STALE]`，同代次不同配置报 `[CONFIG_REVISION_CONFLICT]`，仅完全相同指纹允许幂等重放；`prompt` 必须携带 `expectedConfigRevision`，若与已提交代次不一致则报 `[CONFIG_REVISION_MISMATCH]` 拒发。
   - 每次 `prompt` 运行通过 `WeakMap<AbortSignal, ActiveRunBinding>` 冻结绑定该次 run 的 `{ model, signal }`；自动压缩（`transformContext`，阈值 `messages.length > 24 || estTokens > 60000`，保留最近 8 条）只读取该不可变绑定，绝不读取后续已切换的 `agent.state.model`。
4. **`steer` / `follow_up` 与 `prompt` 分流**：
   - Sidecar 在 `agent.state.isStreaming || Boolean(agent.signal)` 时拒绝新 `prompt`（返回 `[AGENT_BUSY]`）；
   - 前端 `sendAgentPrompt` 在 `isAgentRunning === true` 时自动改走 `steerAgentPrompt`（绑定 `activeAssistantInstanceId` 发送 `steer`），确保运行中插话不触发双并发流；所有宿主工具在 Sidecar 内以 `toolExecution: "sequential"` 严格串行执行。

---

## 4. 三通道鉴权与凭据隔离

### 4.1 三通道与协议矩阵

| 通道 (`ActiveProviderMode`) | 服务商与凭据来源 | 支持协议 | 桌面端 / 浏览器端可用性 |
| :--- | :--- | :--- | :--- |
| **`oauth`**（订阅账号） | `@earendil-works/pi-ai` 内置 OAuth 服务商，令牌存于 `auth.json` 并由 `pi-ai` 自动续期 | 全部 10 种 `BUILTIN_API_PROTOCOLS`（与 `KnownApi` 编译期双向穷举对齐） | 仅 Tauri 桌面端（Sidecar） |
| **`apikey`**（内置 API 服务商） | `auth.json` 本地 `key` / 真实环境变量（`envApiKeySource`） / 云环境身份（`ambientAuthSource` / `cred.env`） | 全部 10 种 `BUILTIN_API_PROTOCOLS` | 仅 Tauri 桌面端（Sidecar） |
| **`custom`**（私有端点 / Ollama） | 用户填写的 `baseUrl` + 可选 `apiKey`（本地/局域网地址免 Key，默认占位 `"ollama"`） | 4 种 `CUSTOM_API_PROTOCOLS`：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai` | 桌面端支持全 4 种协议；纯浏览器预览仅支持 `openai-completions`（`fetch` + `redirect: "error"` + 同源断言） |

> **历史 `"builtin"` 迁移守卫**：前端 `parseStoredProviderConfig` 识别 `localStorage` (`onedoc.providerConfig.v1`) 中的历史 `mode: "builtin"` 或缺 `mode` 旧配置并置 `needsCatalogMigration: true`，在收到 Sidecar 首个 `providers_catalog` 前阻断发送请求，随后经 `completeLegacyBuiltinMigration` 明确收敛至 `"oauth"` 或 `"apikey"` 并剥离残留 `baseUrl`/`apiKey`。

### 4.2 通道隔离与不可变执行绑定（[streamRouter.ts](../../agent-sidecar/src/streamRouter.ts)）

1. **分域注册表（`createChannelRegistries`）**：基于共享 `FileCredentialStore` 构造 4 个注册表视图——`piModels`（全量）、`oauthModels`（仅见 `type === "oauth"` 凭据）、`apiKeyModels`（仅见 `type === "api_key"` 凭据）与 `envOnlyModels`（空存储，仅探测进程环境变量与云环境身份）。确保 `oauthModels` 与 `apiKeyModels` 各自的 `checkAuth` 与 `filterModels` 互不串扰。
2. **三类 API 身份严格区分**：`hasRealStoredApiKey` 仅在 `type === "api_key"` 且 `key` 非空时为真；Vertex ADC / AWS Profile / ECS Task Role 等归类为 `hasStoredConfig` 或 `ambientAuthSource`——首次启动自动继承（auto-adopt）**仅采纳**已登录 OAuth、真实本地 API Key 或真实环境变量 API Key，绝不误把环境云角色当作手动 API Key；执行 `clear_api_key` 时若条目同时含 `env`，仅剥离 `key` 并保留 `env`（返回 `reason: "key_cleared_env_preserved"`）。
3. **私有端点零共享状态与强 URL 校验**：`createCustomRequestContext` 为每次解析与 `test_connection` 构造全新冻结的 `Model` 与独立 `MutableModels`；`validateCustomBaseUrl` 强制 `http://` / `https://`、有效主机名、禁止内嵌 `user:pass`、禁止 `?query` / `#hash`、校验规范化与 `anthropic-messages` 尾 `/v1` 剥离后 origin 零偏移。
4. **不可变通道 WeakMap 绑定**：`resolveActiveModel` 返回冻结模型副本并写入 `executionChannelsByModel: WeakMap<Model, BoundExecutionChannel>`；`createPiStreamFn` 仅按该绑定路由且对内置模型**不传入**覆盖性 `options.apiKey`（防止压制 `pi-ai` OAuth 自动续期），未绑定或身份不匹配立即抛错中止。

### 4.3 `auth.json` 跨进程文件锁与原子写入（[credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts)）

- **共享路径与符号链接归一**：默认 `$PI_CODING_AGENT_DIR/auth.json`（未设时 `~/.pi/agent/auth.json`），与原生 `pi` CLI 共用；操作前经 `resolveRealAuthFilePath` 追随文件及祖先目录符号链接（上限 40 层），确保所有别名共享同一 `<realpath>.lock` 目录锁。
- **双层串行 + 单飞读合批**：进程内按规范路径在 `fileQueues` 串行排队，并发只读快照经 `pendingReadSnapshots` 线性化合批（一旦有写请求入队或进入跨进程锁即失效，绝不复读过期快照）。
- **Pi CLI 兼容 `proper-lockfile` 目录锁**：
  - 默认等待超时 `30_000 ms`、stale 阈值 `30_000 ms`、心跳续租 `3_000 ms`（同时兼容同步 `pi` CLI 的 `10_000 ms` stale 窗口与异步 `30_000 ms` 窗口），Windows 下对瞬态 `EPERM` 执行至多 5 次退避重试；
  - 锁建立后记录锁目录 `ino` 与 `mtime`，所有提交与释放前调用 `verifyOwnership()` 复检，发现被窃取立即抛 `ECOMPROMISED` 并拒绝误删他人锁目录；
  - **拒绝不安全路径级过期锁清理**：在未获锁状态下对锁目录的自动 `rmdir` 一律拦截并返回 `ELOCKSTALE`，避免并发窗口误删他进程活锁。
- **读严写原子与明文隔离**：
  - `readAuthMapSync` 仅在 `ENOENT` 时返回 `{}`；任何 JSON 损坏、非对象根或非法凭据条目（按 `api_key` / `oauth` 字段 schema 强校验）直接抛错，通过 `providers_catalog.authStoreError` 通知前端，**严禁静默覆盖原文件**；
  - 写入经同目录临时文件 + `fsync` + 原子替换（POSIX `0o600`；Windows 创建即附带当前用户独占受保护 DACL，零宽权限暴露窗）；
  - [authManager.ts](../../agent-sidecar/src/authManager.ts) 将凭据落盘提交与后续目录刷新解耦：`logout`/`setApiKey`/`clearApiKey` 在落盘成功后即使目录刷新出错，仍返回 `committed: true, catalogRefreshed: false, catalogError`；前端 `onedoc.customEndpointDraft.v1` 严格剔除并主动清洗历史明文 `apiKey` 字段（`scrubLegacyCustomDraftApiKey`）。

# OneDoc 本地开发、测试与冒烟验证指南

> 本文档是 OneDoc 本地 Windows 开发环境搭建、Git 行尾与 `blame` 规范、全栈自动化测试矩阵、`npm run verify` 门禁说明以及 **12 步桌面端核心冒烟清单** 的**唯一真相源（SSOT）**。核心工程红线与 Code-to-Doc 归属表见 [AGENTS.md](../../AGENTS.md)；架构决策背景见 [docs/adr/README.md](../adr/README.md)。

---

## 1. Windows 本地环境搭建

按 [ADR-0002](../adr/0002-tauri-v2-pure-rust-zero-c-deps.md)，OneDoc Rust 后端严守**纯 Rust 零 C/C++/CMake 原生构建依赖**，无需安装 OpenSSL、SQLite C 库或 Python 环境。

### 1.1 前置依赖
- **Node.js `>= 20`**（推荐 22 / 24 LTS，附带 `npm`）
- **Rust 工具链**（`rustup` / `rustc` / `cargo`，需启用 `rustfmt` 与 `clippy` 组件）
- **Windows MSVC 工具链**：Visual Studio Build Tools（C++ 桌面生成工具，仅用于链接 Rust 可执行文件与 Windows SDK）
- **Microsoft Edge WebView2 Runtime**（Windows 10/11 通常已预装）
- **可选（用于 PDF 导出引擎测试）**：LibreOffice（`soffice`）、Microsoft Word（COM）或 Edge/Chrome 浏览器

### 1.2 仓库初始化与 Git 规范

```powershell
# 1. 配置 git blame 自动忽略历史机械归一化提交（LF 统一 + cargo fmt 基线）
git config blame.ignoreRevsFile .git-blame-ignore-revs

# 2. 安装前端与 Pi Agent Sidecar 依赖并编译 Sidecar
npm install
npm --prefix agent-sidecar install
npm run build:sidecar

# 3. 启动桌面端热重载开发模式
npm run tauri dev
```

> **行尾与编码纪律**：仓库根目录 [.gitattributes](../../.gitattributes) 强制全部源码与 Markdown 文档统一使用 **无 BOM UTF-8 + `LF`**（仅 `*.bat`/`*.cmd` 为 `CRLF`）。提交前建议运行 `git diff --check` 确认无尾随空白或混合行尾。

### 1.3 常用环境变量

| 环境变量 | 作用 |
| :--- | :--- |
| `ONEDOC_NODE_PATH` | 覆盖 Rust `pi_sidecar` 启动 Sidecar 时调用的 `node` 可执行文件路径（默认取 `PATH` 中的 `node`） |
| `ONEDOC_PI_SIDECAR_PATH` | 覆盖 `agent-sidecar/dist/server.js` 入口解析路径 |
| `PI_CODING_AGENT_DIR` | 覆盖共享凭据 `auth.json` 所在目录（默认 `~/.pi/agent`，Windows 下为 `%USERPROFILE%\.pi\agent`） |

---

## 2. 本地验证门禁命令体系（OD-5 权威门禁）

按 [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md)（OD-5），本仓库**不配置 `.github/workflows/` 云端 CI**，所有提交与里程碑合入均以本地 Windows 宿主机实跑以下脚本为准（定义于 [package.json](../../package.json)）：

| 命令 | 覆盖范围与通过标准 |
| :--- | :--- |
| `npm run verify` | **全栈权威门禁**：依次执行 `verify:fe` → `test:rust` → `check:rust` → `check:docs`，全部 exit 0 视为通过 |
| `npm run verify:fe` | 前端与 Sidecar 组合门禁：`typecheck` → `test:fe` → `test:sidecar` → `check:cycles` → `vite build` |
| `npm run typecheck` | 前端 `tsc --noEmit` + Sidecar `tsc --noEmit -p tsconfig.json` 双向类型检查（含 `@onedoc/agent-protocol` 别名解析） |
| `npm run test:fe` | `vitest run` 全量前端/跨端契约/Store/UI 单测 + `node --test tests/workspace-sync.test.mjs` |
| `npm run test:sidecar` | `npm run build:sidecar` 编译 Sidecar + 运行 `agent-sidecar/test/` 全部 8 个 `node:test` 单测套件与 `rpc-smoke.mjs` 端到端进程冒烟 |
| `npm run test:rust` | `cargo test --manifest-path src-tauri/Cargo.toml`（涵盖全部模块内联单测与 `src-tauri/tests/` 黑盒/Golden 集成测试） |
| `npm run check:rust` | `cargo fmt --check`（零格式差异） + `cargo clippy --all-targets -- -D warnings`（全目标零告警硬门禁） |
| `npm run check:cycles` | [scripts/check-cycles.mjs](../../scripts/check-cycles.mjs)：强制前端 **0 循环依赖 / 0 DAG 边界违规** |
| `npm run check:docs` | [scripts/verify-docs.mjs](../../scripts/verify-docs.mjs)：校验全部 6 项文档不变量（`INV-1`–`INV-6`）；加 `--write` 可同步 `AUTO-GEN` 索引区间 |
| `npm run build` | 编译 Sidecar、前端 `tsc --noEmit` 与 `vite build` 生产产物 |
| `npm run tauri build` | 打包本地 Windows 桌面端可执行文件与安装包（注意已知限制：Sidecar 运行时依赖见 [OVERVIEW.md](../architecture/OVERVIEW.md)） |

---

## 3. 自动化测试矩阵

### 3.1 前端 Vitest、Happy-DOM 与 Node 测试（[vitest.config.ts](../../vitest.config.ts)）

默认运行环境为轻量快速的 `node`（通过 [tests/setup/memoryStorage.ts](../../tests/setup/memoryStorage.ts) 提供确定性内存 `localStorage` 桩），仅在需要 DOM 的分页器与 React 组件测试文件顶部显式声明 `// @vitest-environment happy-dom` 并配合 `@testing-library/react`：

| 测试域 | 测试文件 | 锁定的核心不变量 |
| :--- | :--- | :--- |
| **跨端 IPC 与命令对账** | [ipcContract.golden.test.ts](../../src/types/__tests__/ipcContract.golden.test.ts) | 校验 13 组 `src-tauri/tests/fixtures/ipc/*.json` 与 TS 类型双向匹配、零 `null` 线协议，并断言 Rust `generate_handler!` == TS `invoke()` 命令名集合双向相等 |
| **ODXML 16 组黄金夹具** | [odxmlFixtures.golden.test.ts](../../src/lib/__tests__/odxmlFixtures.golden.test.ts) | 无 profile 模式下消费 `src-tauri/tests/fixtures/odxml/*.{in,out}.xml`，断言与 Rust 逐字节一致 |
| **穷举守卫与 OD-1 B 编号** | [assertNeverAndOd1b.test.ts](../../src/lib/__tests__/assertNeverAndOd1b.test.ts) · [headingNumbering.test.ts](../../src/lib/__tests__/headingNumbering.test.ts) · [migration.test.ts](../../src/lib/numbering/__tests__/migration.test.ts) | `assertNever` 快速失败、多级编号状态机、免编号子树传播、交叉引用与样式工作室编号迁移 |
| **样式指纹与覆写矩阵** | [styleOverrides.golden.test.ts](../../src/lib/__tests__/styleOverrides.golden.test.ts) | FIPS 180-4 SHA-256 / Canonical JSON 与 Rust 同向量一致、RFC 6901 覆写合法性校验 |
| **纯算法与分页器** | [reconcileAndMultiEdit.test.ts](../../src/lib/odxml/__tests__/reconcileAndMultiEdit.test.ts) · [docDiff.test.ts](../../src/lib/__tests__/docDiff.test.ts) · [pureUtils.test.ts](../../src/lib/__tests__/pureUtils.test.ts) · [docxPaginator.test.ts](../../src/lib/paginator/__tests__/docxPaginator.test.ts) | 原子 MultiEdit、块 ID 对齐、Diff、搜索/图片策略与 Happy-DOM 分页度量 |
| **Agent 协议与注册表** | [agentProtocolAndTools.test.ts](../../src/lib/__tests__/agentProtocolAndTools.test.ts) · [toolRegistryAndLifecycle.test.ts](../../src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts) | 15 工具 Schema 与 `TOOL_EXECUTORS` 全量绑定、真实布尔 `isError`、实例栅栏与 IoC 生命周期 |
| **Store 特征与并发队列** | [useAppStore.characterization.test.ts](../../src/store/__tests__/useAppStore.characterization.test.ts) · [effectiveStyleAtomic.test.ts](../../src/store/__tests__/effectiveStyleAtomic.test.ts) · [historyLazySyncAndAssets.test.ts](../../src/store/__tests__/historyLazySyncAndAssets.test.ts) · [odRecoveryQueue.test.ts](../../src/store/__tests__/odRecoveryQueue.test.ts) | `.od` 打开/保存闭环、`effectiveStyle` 原子性、800ms 历史合并与惰性序列化、`odAssets` 撤销保留、OD-4 B FIFO 恢复队列零 `localStorage` |
| **UI 组件与基座** | [commonFoundation.test.ts](../../src/components/common/__tests__/commonFoundation.test.ts) · [wave5aComponents.test.tsx](../../src/components/__tests__/wave5aComponents.test.tsx) · [wave5bComponents.test.tsx](../../src/components/__tests__/wave5bComponents.test.tsx) | `ModalDialog` 嵌套 Esc 栈、薄门控壳离屏零订阅、大纲刷新、Agent 面板与画布交互回归 |
| **工作区同步与 DAG 规则** | [tests/workspace-sync.test.mjs](../../tests/workspace-sync.test.mjs) · [tests/check-cycles.test.ts](../../tests/check-cycles.test.ts) | 文件监听状态机、防抖/重试与静态无环检查器自身单测 |

### 3.2 Pi Agent Sidecar 测试（`agent-sidecar/test/`）

基于 Node 原生 `node:test` + `node:assert/strict`（零外部测试框架依赖），通过 `npm run test:sidecar` 运行：
- 单元测试：`credential-store.test.mjs`、`auth-channels.test.mjs`、`provider-utils.test.mjs`、`tools-and-compaction.test.mjs`、`unit/protocol.test.mjs`、`unit/runtime.test.mjs`、`unit/transport.test.mjs`、`agent-engine.test.mjs`；
- 端到端进程冒烟：`rpc-smoke.mjs`（真实子进程拉起 `dist/server.js` 校验 JSONL RPC 握手、配置、工具回调与退出）。

### 3.3 Rust Cargo 测试（`src-tauri/`）

- **黑盒集成与跨语言 Golden 套件（`src-tauri/tests/`）**：
  - [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs)（G1：13 组 `fixtures/ipc/*.json` 零 `null` 线缆契约）；
  - [docx_compiler_golden.rs](../../src-tauri/tests/docx_compiler_golden.rs)（G2：13 块 + 多分节 + 表格 + 内嵌图编译黄金测试，守护 `w:body` 发射顺序）；
  - [docx_inspector_golden.rs](../../src-tauri/tests/docx_inspector_golden.rs)（G3：逆向样式聚类确定性与角色映射导入）；
  - [docx_patcher_golden.rs](../../src-tauri/tests/docx_patcher_golden.rs)（G4：5 种无损外科操作与红线导出）；
  - [odxml_fixtures.rs](../../src-tauri/tests/odxml_fixtures.rs)（16 组无 profile 共享 ODXML 夹具）；
  - [numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs)（5 组 `fixtures/numbering/*.json` OD-1 B 同构编号夹具）。
- **就近内联模块测试**：各子模块同级 `tests.rs`（`#[cfg(test)] mod tests;`，如 `style_store/tests.rs`、`od_format/tests.rs`、`docx_compiler/tests.rs`、`pdf_exporter/tests.rs`、`workspace/watcher_tests.rs`、`pi_sidecar/tests.rs`、`common/fs_io_tests.rs` 等），完整保留 `use super::*` 对私有函数的访问权。

---

## 4. 12 步桌面端核心冒烟清单（`npm run tauri dev`）

自动化门禁 `npm run verify` 全绿后，凡涉及核心架构、IPC、编辑器画布、样式或 Agent 的里程碑合入前，须在本地 Windows 运行 `npm run tauri dev` 逐项验证以下 **12 步核心路径**：

1. **工作区与 `.od` 打开**：生成/打开示例工作区及任意 `.od` 文档，确认无误报模板升级横幅、无报错 Toast。
2. **四视图切换无闪烁**：在语义预览（`preview`）/ Word 实景预览（`docx_preview`）/ 分屏（`split`）/ XML 源码（`source`）间切换，确认双缓冲渲染流畅且无白屏闪烁。
3. **编辑、保存与重开稳定**：执行段落/标题行内编辑与源码模式编辑 → 保存（`Ctrl+S`）→ 切走再重开，确认内容完整且文件初始未脏、字节稳定。
4. **模板切换与文档覆写**：切换内置样式模板并微调局部样式覆写，确认大纲编号前缀、正文纸张排版与顶栏样式徽标同步刷新。
5. **样式工作室沙盒与编号迁移**：打开 `StyleStudioModal`，切换自动编号 `开 ↔ 关` 触发 `HeadingMigrationDialog` 确认弹窗，测试取消不污染主文档、应用后正确更新。
6. **范文提取与叠层模态栈 Esc 顺序**：从外部 `.docx` 提取样式并唤起 `StyleRoleMappingModal`（`stacked` 层），验证按 `Escape` 先关闭顶层映射弹窗而不误关底层 `StyleStudioModal`（`base` 层）。
7. **外部 `.docx` 只读预览与无损修订**：打开外部 `.docx` 验证 `docx-preview` 渲染，唤起 `DocxPatchModal` 执行段落修订或批注，确认生成独立修订副本且原样式/媒体无损。
8. **多渠道终稿导出与打印**：依次测试导出 `.docx`、导出修订红线 `.docx`、导出 `.pdf`（含内嵌图片 `.od`）及浏览器打印预览（`@media print`）。
9. **外部 `.pdf` 预览与转 `.od`**：打开工作区内 `.pdf` 文件，测试提取并导入转为可编辑 `.od` 文档。
10. **Agent `.od` 批量编辑与 Diff 审阅**：在右侧 Agent 面板发起触发 `od_edit` 的写作任务（含正文出现字面量 `"error"` 的用例，验证真实布尔 `isError` 不误报），在画布中逐块或全部采纳/拒绝 Diff。
11. **三通道设置与会话管理**：打开 `SettingsModal` 检查 OAuth / 内置 API Key / 自定义端点状态、环境变量识别、连接测试，以及在 Agent 面板测试历史会话切换与上下文压缩（`compact`）。
12. **外部文件变更实时同步**：在 Windows 资源管理器中向当前工作区外部新增或删除文件（含删除当前打开文件），验证左侧文件树实时刷新与外部删除只读提示正确弹出。

---

## 5. 常见本地排障速查

- **Sidecar 启动报错找不到 `dist/server.js`**：先执行 `npm --prefix agent-sidecar install && npm run build:sidecar`，确保产物位于 `agent-sidecar/dist/server.js`。
- **Rust `cargo clippy` 报未格式化或告警**：执行 `cargo fmt --manifest-path src-tauri/Cargo.toml`，并用 `npm run check:rust` 逐条清零告警后再提交。
- **`npm run check:docs` 报 `AUTO-GEN` 漂移**：先确认源码与规格正文一致，再运行 `node scripts/verify-docs.mjs --write` 同步受管索引区间，最后以只读 `npm run check:docs` 复验。
- **PowerShell 5.1 传参或单行脚本引号问题**：复杂脚本优先写入临时 ESM 并经管道传入 `node --input-type=module`，避免 PowerShell 吞掉双引号。

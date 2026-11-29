# OneDoc 工程宪章与 AI Agent 协作指南

> 本文档是 OneDoc 仓库面向 AI Agent 与人类开发者的**唯一工程宪章**（不另设 `CONTRIBUTING.md`）。详细数据格式、样式、协议与架构决策请通过 [docs/INDEX.md](./docs/INDEX.md) 查阅 `docs/architecture/`、`docs/specs/`、`docs/guides/` 与 `docs/adr/`，本文件不复写协议细节。

---

## 1. 核心工程铁律

### 1.1 纯 Rust 零 C/C++ 编译依赖（[ADR-0002](./docs/adr/0002-tauri-v2-pure-rust-zero-c-deps.md)）
- Windows 宿主机面向精简 MSVC 工具链构建，`src-tauri/` **严禁**引入依赖 C/C++/CMake 原生构建的 crate（禁止 `rusqlite`、`ring`、`aws-lc-rs`、`openssl-sys` 等）。
- 统一采用纯 Rust 生态：`zip`（`default-features = false, features = ["deflate"]`）、`quick-xml`、`lopdf`、`notify`、`walkdir`、`tokio`、`base64`、`uuid` 及 `common::crypto` 自研纯 Rust FIPS 180-4 SHA-256。

### 1.2 拒绝防御式编程与编译期快速失败
- **边界严格校验，内部快速失败**：外部不可信输入（ZIP、XML、磁盘文件、IPC 载荷）在解析边界显式拒错；内部领域逻辑**禁止**静默吞错、冗余 `|| fallback`、盲目按名删文件及 `null`/`undefined` 双轨兼容。
- **Rust `DocBlock` 穷举**：凡对 `DocBlock` 执行 `match`，**严禁**使用 `_ =>` 通配，确保新增块类型在编译期暴露全链路触点。
- **TS `DocBlock` 穷举**：凡对 `block.type` 执行 `switch`，统一以快速失败的 `assertNever(x: never): never`（[src/lib/assertNever.ts](./src/lib/assertNever.ts)，直接抛错，不留静默运行时回退）收尾。
- **Agent 工具编译期锁死**：15 个工具契约收归 [agent-sidecar/src/protocol/toolSchemas.ts](./agent-sidecar/src/protocol/toolSchemas.ts)（`ONEDOC_TOOL_DEFINITIONS as const`，经 `@onedoc/agent-protocol` 共享），前端 [toolRegistry.ts](./src/lib/agent/toolRegistry.ts) 强制类型 `Record<OneDocToolName, ToolExecutor>`。

### 1.3 零死代码与禁止永久过渡 Shim（OD-2 A）
- 已彻底清零业务零调用旧命令、`llm_proxy.rs`（含 `reqwest`）、死依赖 `marked` 与全部过渡 `re-export` 门面；当前 [lib.rs](./src-tauri/src/lib.rs) 稳定基线为 **43 命令**（Rust `generate_handler!` == TS `src/lib/tauri/*.ts` 43 == 43）。
- 后续重构若确需短期过渡 `re-export` 门面，须在同一里程碑收口清零，**严禁永久留 shim**。

### 1.4 已落地的长期架构准绳（OD-1 ~ OD-5）
- **OD-1 B（前后端原生同构多级编号）**：Rust [src-tauri/src/numbering/](./src-tauri/src/numbering/mod.rs)（L1）与 TS [src/lib/numbering/](./src/lib/numbering/index.ts) 由 5 组 `src-tauri/tests/fixtures/numbering/*.json` 锁死语义一致，已彻底移除前端 `prepareDocForCompile` 注入与 Rust 旧死代码。
- **OD-3 B（干净 IPC 协议 + `.od` 内嵌图导出）**：全量 IPC DTO `Option<T>` 统一 `#[serde(skip_serializing_if = "Option::is_none")]`（13 组零 `null` G1 夹具锁死），`export_pdf` 与 `export_docx_redline` 均支持 `od_path: Option<String>` 渲染 `.od` 内嵌 `assets/*`。
- **OD-4 B（Rust 原生恢复与干净历史/资产）**：[recovery.rs](./src-tauri/src/recovery.rs) 与 [odRecoveryStorage.ts](./src/store/services/odRecoveryStorage.ts) 通过 FIFO 原生 IPC 队列原子落盘 `<app_data_dir>/recovery/`（废除 `localStorage` 草稿，不留双轨回退）；[historyManager.ts](./src/store/services/historyManager.ts)（800ms 合并 + 按类型惰性序列化）与 [assetManager.ts](./src/store/services/assetManager.ts) 清晰托管历史与 `odAssets` 生命周期。
- **OD-5（直删旧文档 + 仅本地 Windows 校验）**：已直接删除旧 `docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`（零存根）；**严禁创建 `.github/workflows/` CI 文件**，以本地 Windows `npm run verify` 与桌面端 12 步冒烟为唯一权威门禁。

### 1.5 PR 严格二分、`git mv` 历史保全与模块体量纪律
- **PR 严格二分**：每个 PR 仅属单一类型，**绝不混提**：
  - `[refactor]`：纯结构搬移/模块拆分，严禁夹带行为或线程模型变化；既有断言与 Golden 夹具内容**零修改**（仅允许迁测试位置与调 import）。
  - `[fix]` / `[perf]` / `[feat]`：独立小 PR，**必须附带定向自动化测试**验证预期行为变化。
  - `[docs]` / `[chore]` / `[test]`：与业务逻辑修改隔离提交。
- **`git mv` 两步历史保全**：拆分 >1,000 行巨型文件时，先提交纯 `git mv` 将原文件迁入目标目录最大核心子模块，再在后续提交剥离其余切片，保全 `git log --follow`。
- **体量控制与热点协作**：业务模块与 React 组件目标 **150–480 行**，避免 <80 行过度碎片化；≤620 行健康内聚模块保持原状不拆；纯数据表（预置样式与工具 Schema）按完整性保留；改动共享热点文件（`package.json`、`vitest.config.ts`、`src-tauri/src/lib.rs`、`src/store/useAppStore.ts`、`agent-sidecar/src/protocol/*`）须串行合入。
- **Rust 测试就近迁移**：内联 `#[test]` 随子模块放入同级 `tests.rs`（`#[cfg(test)] mod tests;`），保留 `use super::*`，严禁为外部测试盲目扩权 `pub(crate)`；`src-tauri/tests/` 仅放黑盒集成与跨端 Golden 测试。

### 1.6 跨端红线、Windows LF 规范与范围外基线
- **跨端契约红线**：严禁破坏 `compute_style_hash`（Canonical JSON + SHA-256）、`.od` ZIP 限额与无 profile 16 组 ODXML 黄金夹具、`docx_compiler` 面向 `docx_patcher::export_docx_redline` 的 `w:body` 元素发射顺序，以及 Rust `generate_handler!` 与 TS `invoke()` 命令名集合双向一致。
- **Windows LF 换行**：根目录 [.gitattributes](./.gitattributes) 强制源码与文档统一 `LF`（仅 `*.bat`/`*.cmd` 为 `CRLF`），新增脚本与文档必须输出无 BOM UTF-8 + `LF`；本地建议配置 `git config blame.ignoreRevsFile .git-blame-ignore-revs`。
- **范围外已知基线（禁止顺带臆改，见 [ADR-0010](./docs/adr/0010-security-boundaries-and-image-policy.md) 与 [OVERVIEW.md](./docs/architecture/OVERVIEW.md)）**：`src-tauri/tauri.conf.json` 当前 `"csp": null`；`read_text_file` / `write_text_file` / `read_file_base64` 接受绝对路径；Sidecar 运行期依赖宿主 `node` 且尚未打入桌面安装包（对外分发前单独立项治理）。

---

## 2. 严格无环依赖方向与跨端锁死速查

### 2.1 Rust 5 层 DAG（`src-tauri/src/`，16 `pub mod`，[lib.rs](./src-tauri/src/lib.rs) 118 行纯启动器）
- **单向层级**：`L4 (lib / commands)` → `L3 (workspace / pdf_exporter)` → `L2 (docx_* / od_format)` → `L1 (ooxml / style_store / numbering / recovery / font_checker / pdf_reader / pi_sidecar)` → `L0 (models / common)`。
- **禁止边**：严禁 `od_format ↔ docx_compiler`；除 `lib.rs`、`commands/*` 与事件推送者（`workspace::watcher` / `pi_sidecar`）外，文档内核与 `style_store` 零 `tauri` 依赖。
- **层内白名单**：生产仅允许 `docx_patcher::redline → docx_compiler` 与 `common → models`；`#[cfg(test)]` 仅允许同层 `docx_inspector`/`docx_patcher → docx_compiler`，严禁下层测试反向依赖上层。

### 2.2 前端 6 层 DAG（`src/` & `agent-sidecar/`，`npm run check:cycles` 强制 0 环 / 0 违规）
- **单向层级**：`UI (App / components / hooks)` → `Agent (lib/agent)` → `Store (store/*，7 Slices + Services)` → `Tauri API (lib/tauri)` → `PureLib (lib/* 纯算法)` → `Types (types/*)`；`agent-sidecar/src/protocol`（`@onedoc/agent-protocol`）供 Sidecar 与前端单向消费。
- **禁止边**：`src/store/` 严禁导入 `src/lib/agent/` 或 `src/components/`（经 `storeEvents` 反转控制）；纯算法严禁依赖 Store、IPC 或 `localStorage`（仅 `paginator/` 可用 DOM）；`components/common/` 零业务/Store 依赖；严禁跨 feature 互导（`canvas/` 装配 `preview/` 与 `docx/` 根入口除外）；展示型子组件严禁直接调用 `useAppStore.setState` 或写盘 IPC。

### 2.3 跨端契约锁死机制速查

| 跨端契约域 | 单一真相源位置 | 自动化锁死门禁 |
| :--- | :--- | :--- |
| **Agent RPC 与 15 工具** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · [AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) · `agent-sidecar/src/protocol/` | `ONEDOC_TOOL_DEFINITIONS as const` + `Record<OneDocToolName, ToolExecutor>` + `verify-docs` INV-2 |
| **ODXML 与 13 种 `DocBlock`** | [OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) + `src-tauri/tests/fixtures/odxml/` | 无 profile 16 组双端夹具 + Rust 穷举 `match` + TS `assertNever` + `verify-docs` INV-3 |
| **Tauri Commands & IPC DTO** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) + `src-tauri/tests/fixtures/ipc/*.json` | 13 组零 `null` G1 夹具 + Rust `generate_handler!` == TS `invoke()` (43 == 43) + `verify-docs` INV-1 |
| **样式指纹与 RFC 6901 覆写** | [STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) + `style_store/` / `src/lib/style/` | 双端共享 FIPS 180-4 SHA-256 / Canonical JSON 黄金向量与覆写校验矩阵 |
| **多级标题自动编号** | `src-tauri/src/numbering/` + `src/lib/numbering/` | `src-tauri/tests/fixtures/numbering/*.json`（5 组夹具）双端对齐原生同构 |

### 2.4 共享热点文件并行协作约束
- `package.json` / `vitest.config.ts`：串行合入，禁止多泳道并发修改脚本与依赖。
- `src-tauri/src/lib.rs`（118 行纯启动器）：仅在增删顶层 `pub mod` 或注册 `commands/*` 时改动，且命令名须使用完整子模块路径。
- `src/store/useAppStore.ts`（59 行 7 Slices 组合入口）：保持薄组合壳，业务逻辑写入对应 `src/store/slices/*` 与 `src/store/services/*`。
- `agent-sidecar/src/protocol/*`（`@onedoc/agent-protocol`）：前后端共用协议源，修改后必过前端 `tsc` + Sidecar `tsc` + `vite build` 三重检查。

---

## 3. 本地验证门禁（Windows 权威门禁）

```powershell
# 统一全量门禁（已在根 package.json 生效）
npm run verify                                           # 全栈：verify:fe + test:rust + check:rust + check:docs
npm run verify:fe                                        # 前端与 Sidecar：typecheck + test:fe + test:sidecar + check:cycles + vite build

# 分端常用命令
npm run typecheck                                        # 前端 tsc + Sidecar tsc 类型检查
npm run test:fe                                          # Vitest 全部单测/契约测试 + workspace-sync 测试
npm run test:sidecar                                     # Sidecar 编译 + 全部单测与 RPC 冒烟测试
npm run test:rust                                        # cargo test（含 G1-G4、ODXML、numbering 夹具）
npm run check:rust                                       # cargo fmt --check + cargo clippy --all-targets -- -D warnings（零告警）
npm run check:cycles                                     # 前端无环 DAG 依赖校验（0 cycles / 0 violations）
npm run check:docs                                       # node scripts/verify-docs.mjs（全部 INV-1..6；--write 同步 AUTO-GEN 索引）
```

> 里程碑合入在 `npm run verify` 全绿之外，须在本地 `npm run tauri dev` 下完成 [12 步桌面端核心冒烟清单](./docs/guides/DEVELOPMENT_AND_TESTING.md) 并在 PR 描述附结果。

---

## Code-to-Doc Ownership

> **全仓唯一归属表**：凡改动左列任意路径，提交前必须核查并同步右列唯一真相源文档；其他文件严禁复写此表（[.github/PULL_REQUEST_TEMPLATE.md](./.github/PULL_REQUEST_TEMPLATE.md) 仅放本节锚点链接与勾选框）。

| 代码改动路径 | 必查同步文档（唯一真相源） | 核对要点 |
| :--- | :--- | :--- |
| `src-tauri/src/od_format/**`, `src-tauri/src/models/**`, `src/lib/odxml/**`, `src/lib/imagePolicy.ts`, `src/types/document.ts` | [docs/specs/OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) | 13 种 `DocBlock` 变体、ODXML 语法、`.od` ZIP 限额、图片白名单、读宽写严与 16 组黄金夹具 |
| `src-tauri/src/docx_*/**`, `src-tauri/src/ooxml/**`, `src-tauri/src/numbering/**`, `src-tauri/src/style_store/**`, `src/presets/stylePresets.ts`, `src/lib/numbering/**`, `src/lib/style/**`, `src/types/style.ts` | [docs/specs/STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) | `StyleProfile`/`.ods`/RFC 6901 Overrides、4 套内置预置、自动编号状态机、OOXML 映射与 `docx_patcher` 红线 |
| `src-tauri/src/lib.rs`, `src-tauri/src/commands/**`, `src-tauri/src/recovery.rs`, `src-tauri/src/pi_sidecar/**`, `src-tauri/src/workspace/watcher*.rs`, `src/lib/tauri/**`, `agent-sidecar/src/protocol/**`, `runtime*.ts`, `streamRouter.ts`, `authManager.ts`, `credentials/**`, `src/lib/providerUtils.ts` | [docs/specs/IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) | 43 Tauri Commands（`--write` 同步）与 5 Events、OD-3 B/OD-4 B、Sidecar JSONL RPC、三通道鉴权与凭据锁 |
| `agent-sidecar/src/tools.ts`, `agent-sidecar/src/protocol/toolSchemas.ts`, `src/lib/agent/**`, `src/lib/docLinter.ts` | [docs/specs/AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) | 15 工具契约（`--write` 同步）、真实 `isError`、`.od` 五件套乐观锁/MultiEdit 语义与 `docLinter` 规则 |
| `src/store/**`, `src/components/**`, `src/hooks/**` | [docs/architecture/FRONTEND_AND_STATE.md](./docs/architecture/FRONTEND_AND_STATE.md) | 仅在 Slice 边界、目录拓扑、渲染隔离或 `ModalDialog` 模态栈契约变化时更新 |
| `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/src/lib.rs` (`pub mod`), `package.json`, `localStorage` Key 或磁盘持久化路径变更 | [docs/architecture/OVERVIEW.md](./docs/architecture/OVERVIEW.md), [docs/guides/DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md) | 依赖约束、16 模块与 8 `localStorage` 清单（INV-6）、Known Limitations、门禁脚本与持久化布局 |
| 重大架构、格式或安全取舍，或推翻历史决策 | [docs/adr/README.md](./docs/adr/README.md) (`docs/adr/`) | 新增独立编号 ADR 文件；推翻旧决策时保留原文，仅在顶部追加 `Superseded by ADR-XXXX` |

---

## 5. 提交与 PR 审查清单

### 5.1 提交前必核项
- [ ] **事实核验**：文档与注释涉及的命令数、变体名、字段与限额均已核对真实源码，零凭记忆编造。
- [ ] **文档同步**：改动落入上方 Code-to-Doc 表任一左列路径时，已同步更新对应 SSOT 文档。
- [ ] **格式与门禁**：工作区无未跟踪临时文件，行尾全 `LF`，`npm run verify` 与 `node scripts/verify-docs.mjs`（全部 INV-1–6）均 exit 0。
- [ ] **PR 类型纯洁**：未在 `[refactor]` 中夹带行为变化，未在 `[docs]` 中改动业务源码。
- [ ] **强制审查门禁**：每个里程碑合入 `main` 前须提交分支、SHA、文件清单与实测输出，经 `carbon-reviewer` 独立审查取得 `VERDICT: APPROVED`。

### 5.2 快速入口
- 文档总地图：[docs/INDEX.md](./docs/INDEX.md) · 全栈架构：[OVERVIEW.md](./docs/architecture/OVERVIEW.md) · 前端状态：[FRONTEND_AND_STATE.md](./docs/architecture/FRONTEND_AND_STATE.md)。
- 规格手册：[OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) · [STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) · [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · [AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md)。
- 开发与扩展：[DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md) · [EXTENDING_ONEDOC.md](./docs/guides/EXTENDING_ONEDOC.md) · 决策库：[docs/adr/README.md](./docs/adr/README.md)。

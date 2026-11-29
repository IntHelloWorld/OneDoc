# OneDoc 工程宪章与 AI Agent 协作指南

> 本文档是 OneDoc 仓库面向 AI Agent 与人类开发者的**唯一工程宪章**（不另设 `CONTRIBUTING.md`）。详细数据格式、样式、协议与架构决策请通过 [docs/INDEX.md](./docs/INDEX.md) 查阅 `docs/specs/` 与 `docs/adr/`，本文件不复写协议细节。

---

## 1. 核心工程铁律

### 1.1 纯 Rust 零 C/C++ 编译依赖（[ADR-0002](./docs/adr/0002-tauri-v2-pure-rust-zero-c-deps.md)）
- Windows 宿主机面向精简 MSVC 工具链构建，`src-tauri/` **严禁**引入依赖 C/C++/CMake 原生构建的 crate（禁止 `rusqlite`、`ring`、`aws-lc-rs`、`openssl-sys` 等）。
- 统一采用纯 Rust 生态：`zip`（`default-features = false, features = ["deflate"]`）、`quick-xml`、`lopdf`、`notify`、`walkdir`、`tokio`、`base64`、`uuid` 及 `common::crypto` 自研纯 Rust FIPS 180-4 SHA-256（旧 `reqwest` 已随 `llm_proxy.rs` 彻底移除）。

### 1.2 拒绝防御式编程与编译期快速失败
- **边界严格校验，内部快速失败**：外部不可信输入（ZIP、XML、磁盘文件、IPC 载荷）在解析边界显式拒错；内部领域逻辑**禁止**静默吞错、冗余 `|| fallback`、盲目按名删文件及 `null`/`undefined` 双轨兼容。
- **Rust `DocBlock` 穷举**：凡对 `DocBlock` 执行 `match`，**严禁**使用 `_ =>` 通配，确保新增块类型在编译期暴露全链路触点。
- **TS `DocBlock` 穷举**：凡对 `block.type` 执行 `switch`，统一以快速失败的 `assertNever(x: never): never`（规划落位于 `src/lib/assertNever.ts`，Phase 3 落地，直接抛错，不留静默运行时回退）收尾。
- **Agent 工具编译期锁死**：15 个工具契约已收归 `agent-sidecar/src/protocol/toolSchemas.ts` 并声明 `ONEDOC_TOOL_DEFINITIONS as const`（经 `@onedoc/agent-protocol` 共享），Phase 4 前端注册表强制类型 `Record<OneDocToolName, ToolExecutor>`。

### 1.3 零死代码与禁止永久过渡 Shim（OD-2 A）
- Phase 1–2 已清零 6 个业务零调用旧命令（`load_workspace_styles`、`save_workspace_style`、`import_docx_to_ast`、`llm_chat_stream`、`llm_cancel_stream`、`llm_test_connection`）、`llm_proxy.rs`（含 `reqwest`）、死依赖 `marked` 及历史死代码；叠加 OD-4 B 3 个原生恢复命令，当前 `lib.rs` 稳定基线为 **43 命令**（Rust `generate_handler!` == TS `src/lib/tauri/*.ts` 43 == 43）。
- 拆分过渡期薄 `re-export` 门面（如 `src/lib/tauriBridge.ts`）仅用于保持增量 PR 可编译，须在 Phase 6 全量清零，**严禁永久留 shim**。

### 1.4 已拍板长期架构方向（OD-1 ~ OD-5 执行准绳）
- **OD-1 B（Rust 原生多级编号）**：Phase 2 已在 `src-tauri/src/numbering/`（L1）落地原生多级编号、免编号标题与交叉引用引擎并接入 `docx_compiler`（已删死代码 `format_heading_number`），由 5 组 `src-tauri/tests/fixtures/numbering/*.json` 锁死；Phase 3 完成 TS `src/lib/numbering/` 对齐后彻底移除 `prepareDocForCompile` 临时注入。
- **OD-3 B（干净 IPC 协议 + `.od` 内嵌图导出）**：Phase 2 已完成全量 IPC DTO `Option<T>` 统一 `#[serde(skip_serializing_if = "Option::is_none")]`（13 组零 `null` G1 夹具锁死），并为 `export_pdf` 与 `export_docx_redline` 补齐 `od_path: Option<String>` 渲染 `.od` 内嵌 `assets/*`。
- **OD-4 B（Rust 原生恢复与干净历史/资产）**：Phase 2 已在 `src-tauri/src/recovery.rs` 与 `src/lib/tauri/recoveryApi.ts` 落地 `<app_data_dir>/recovery/` 原子命令（`save_recovery_draft` / `load_recovery_draft` / `clear_recovery_draft`）；前端全面废除 `localStorage` 草稿且不留双轨回退，Phase 4 同步抽出 `HistoryManager`（800ms 合并 + 按类型惰性序列化）并清晰托管 `odAssets` 生命周期。
- **OD-5（直删旧文档 + 仅本地 Windows 校验）**：Wave D2 迁移完成后直接删除旧 `docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`（零存根）；**严禁创建 `.github/workflows/` CI 文件**，以本地 Windows `npm run verify` 与桌面端运行验证为权威门禁。

### 1.5 PR 严格二分、`git mv` 历史保全与模块体量纪律
- **PR 严格二分**：每个 PR 仅属单一类型，**绝不混提**：
  - `[refactor]`：纯结构搬移/模块拆分，严禁夹带行为或线程模型变化；既有断言与 Golden 夹具内容**零修改**（仅允许迁测试位置与调 import）。
  - `[fix]` / `[perf]` / `[feat]`：独立小 PR，**必须附带定向自动化测试**验证预期行为变化。
  - `[docs]` / `[chore]` / `[test]`：与业务逻辑修改隔离提交。
- **`git mv` 两步历史保全**：拆分 >1,000 行巨型文件时，先提交纯 `git mv` 将原文件迁入目标目录最大核心子模块，再在后续提交剥离其余切片，保全 `git log --follow`。
- **体量控制与热点冻结**：
  - 业务模块与 React 组件目标 **150–480 行**，避免 <80 行过度碎片化；≤620 行健康内聚模块保持原状不拆；纯数据表（预置样式与工具 Schema）按完整性保留；
  - 巨型文件拆分窗口期内局部冻结，仅接受 P0 bugfix；改动共享热点文件（`package.json`、`src-tauri/src/lib.rs`、`src/lib/tauriBridge.ts`、`src/store/useAppStore.ts`）须遵循泳道所有权串行合入。
- **Rust 测试就近迁移**：内联 `#[test]` 随子模块迁入同级 `tests.rs`（`#[cfg(test)] mod tests;`），保留 `use super::*`，严禁为外部测试盲目扩权 `pub(crate)`；`src-tauri/tests/` 仅放黑盒集成与跨端 Golden 测试。

### 1.6 跨端红线、Windows LF 规范与范围外基线
- **跨端契约红线**：严禁破坏 `compute_style_hash`（Canonical JSON + SHA-256）、`.od` ZIP 限额与无 profile 16 组 ODXML 黄金夹具、`docx_compiler` 面向 `docx_patcher::export_docx_redline` 的 `w:body` 元素发射顺序，以及 Rust `generate_handler!` 与 TS `invoke()` 命令名集合双向一致。
- **Windows LF 换行**：根目录 [.gitattributes](./.gitattributes) 强制源码与文档统一 `LF`（仅 `*.bat`/`*.cmd` 为 `CRLF`），新增脚本与文档写入必须输出无 BOM UTF-8 + `LF`；本地建议配置 `git config blame.ignoreRevsFile .git-blame-ignore-revs`。
- **范围外已知基线（禁止顺带臆改，见 [ADR-0010](./docs/adr/0010-security-boundaries-and-image-policy.md)）**：`src-tauri/tauri.conf.json` 当前 `"csp": null`；`read_text_file` / `write_text_file` / `read_file_base64` 接受绝对路径；Sidecar 运行期依赖宿主 `node` 且尚未打入桌面安装包（对外分发前单独立项治理）。

---

## 2. 严格无环依赖方向速查

### 2.1 Rust 5 层 DAG（`src-tauri/src/`）
- **单向层级**：`L4 (lib / commands)` → `L3 (workspace / pdf_exporter)` → `L2 (docx_* / od_format)` → `L1 (ooxml / style_store / numbering / recovery / font_checker / pdf_reader / pi_sidecar)` → `L0 (models / common)`。
- **禁止边**：严禁 `od_format ↔ docx_compiler`；除 `lib.rs`、`commands/*` 与事件推送者（`workspace_watcher` / `pi_sidecar`）外，文档内核与 `style_store` 零 `tauri` 依赖。
- **层内白名单**：生产仅允许 `docx_patcher::redline → docx_compiler` 与 `common → models`；`#[cfg(test)]` 仅允许同层 `docx_inspector`/`docx_patcher → docx_compiler`，严禁下层测试反向依赖上层。

### 2.2 前端 6 层 DAG（`src/` & `agent-sidecar/`）
- **单向层级**：`UI (components / App)` → `Agent (lib/agent)` → `Store (store/*)` → `Tauri API (lib/tauri)` → `PureLib (lib/* 纯算法)` → `Types (types/*)`；`agent-sidecar/src/protocol`（`@onedoc/agent-protocol`）供 Sidecar 与前端单向消费。
- **禁止边**：`src/store/` 严禁导入 `src/lib/agent/` 或 `src/components/`（经 `storeEvents` 反转控制）；纯算法严禁依赖 Store、IPC 或 `localStorage`（仅 `paginator/` 可用 DOM）；`components/common/` 零业务/Store 依赖；严禁跨 feature 互导（`canvas/` 装配 `preview/` 与 `docx/` 根入口除外）；展示型子组件严禁直接调用 `useAppStore.setState` 或写盘 IPC。

### 2.3 跨端契约锁死机制速查

| 跨端契约域 | 单一真相源位置 | 自动化锁死门禁 |
| :--- | :--- | :--- |
| **Agent RPC 与 15 工具** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · [AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) · `agent-sidecar/src/protocol/` | `ONEDOC_TOOL_DEFINITIONS as const` + `verify-docs` INV-2 + Phase 4 `Record<OneDocToolName, ToolExecutor>` |
| **ODXML 与 13 种 `DocBlock`** | [OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) + `src-tauri/tests/fixtures/odxml/` | 无 profile 16 组双端夹具 + Rust 穷举 `match` + TS `assertNever` + `verify-docs` INV-3 |
| **Tauri Commands & IPC DTO** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) + `src-tauri/tests/fixtures/ipc/*.json` | 13 组零 `null` G1 夹具 + Rust `generate_handler!` == TS `invoke()` (43 == 43) + `verify-docs` INV-1 |
| **样式指纹与 RFC 6901 覆写** | [STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) + `style_store` / `styleOverrides` | 双端共享 FIPS 180-4 SHA-256 / Canonical JSON 黄金向量与覆写校验矩阵 |
| **多级标题自动编号** | `src-tauri/src/numbering/` + `src/lib/numbering/` *(Phase 3)* | `src-tauri/tests/fixtures/numbering/*.json`（5 组夹具）双端对齐，Phase 3 废除 `prepareDocForCompile` |

### 2.4 共享热点文件并行协作约束
- `package.json` / `vitest.config.ts`：串行合入，禁止多泳道并发修改脚本与依赖。
- `src-tauri/src/lib.rs`：仅 Rust 泳道改动，Phase 4 瘦身为 ~65 行纯启动器。
- `src/lib/tauriBridge.ts`：Phase 2 拆分后保持薄门面只读，Phase 6 统一清零。
- `src/store/useAppStore.ts`：拆分为 7 Slices + 4 Services，UI 消费新 Action 须基于切片 PR 之后。
- `PagedPreview.tsx` / `StyleStudioModal.tsx`：Phase 3 纯库重构禁碰，Phase 5 由 UI 泳道独占拆分。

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
npm run check:cycles                                     # 前后端无环 DAG 依赖校验
npm run check:docs                                       # node scripts/verify-docs.mjs（--write 同步 AUTO-GEN 索引）
```

> 每个里程碑出口在 `npm run verify` 全绿之外，须在本地 `npm run tauri dev` 下完成 12 步桌面端核心冒烟检查并在 PR 描述附结果。

---

## Code-to-Doc Ownership

> **全仓唯一归属表**：凡改动左列任意路径，提交前必须核查并同步右列唯一真相源文档；其他文件严禁复写此表（`.github/PULL_REQUEST_TEMPLATE.md` 仅放本节锚点链接与勾选框）。标明 `Wave D2/D3` 或 `Phase 3–5` 的路径为已规划落位，落盘后自动纳入对应校验。

| 代码改动路径（兼容重构前后） | 必查同步文档（唯一真相源） | 核对要点 |
| :--- | :--- | :--- |
| `src-tauri/src/od_format*`, `src-tauri/src/models*`, `src/lib/odXmlCodec.ts`, `src/lib/odxml/**` *(Phase 3)*, `src/lib/imagePolicy.ts` *(Phase 3)*, `src/types/document.ts` | [docs/specs/OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) | 13 种 `DocBlock` 变体、ODXML 语法、`.od` ZIP 限额、图片白名单、读宽写严与 16 组黄金夹具 |
| `src-tauri/src/docx_*`, `src-tauri/src/ooxml/**`, `src-tauri/src/numbering/**`, `src-tauri/src/style_store*`, `src/presets/stylePresets.ts`, `src/lib/headingNumbering.ts`, `src/lib/numbering/**` *(Phase 3)*, `src/lib/styleOverrides.ts`, `src/lib/style/**` *(Phase 3)*, `src/types/style.ts` | [docs/specs/STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) | `StyleProfile`/`.ods`/RFC 6901 Overrides、4 套内置预置、自动编号状态机、OOXML 映射与 `docx_patcher` 红线 |
| `src-tauri/src/lib.rs`, `src-tauri/src/recovery.rs`, `src-tauri/src/pi_sidecar.rs`, `src-tauri/src/workspace_watcher.rs`, `src-tauri/src/commands/**` *(Phase 4)*, `src/lib/tauri/**`, `agent-sidecar/src/protocol/**`, `runtime.ts`, `streamRouter.ts`, `authManager.ts`, `credentialStore.ts`, `src/lib/providerUtils.ts` | [docs/specs/IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) | 43 Tauri Commands（`--write` 同步）与 5 Events、OD-3 B/OD-4 B、Sidecar JSONL RPC、三通道鉴权与凭据锁 |
| `agent-sidecar/src/tools.ts`, `agent-sidecar/src/protocol/toolSchemas.ts`, `src/lib/agentEngine.ts`, `src/lib/agent/**` *(Phase 4)*, `src/lib/docLinter.ts` | [docs/specs/AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) | 15 工具契约（`--write` 同步）、真实 `isError`、`.od` 五件套乐观锁/MultiEdit 语义与 `docLinter` 规则 |
| `src/store/**`, `src/components/**`, `src/hooks/**` *(Phase 5)* | `docs/architecture/FRONTEND_AND_STATE.md` *(Wave D2)* | 仅在 Slice 边界、目录拓扑、渲染隔离或 `ModalDialog` 模态栈契约变化时更新 |
| `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `package.json`, `localStorage` Key 或磁盘持久化路径变更 | `docs/architecture/OVERVIEW.md` *(Wave D2)*, `docs/guides/DEVELOPMENT_AND_TESTING.md` *(Wave D3)* | 依赖约束、Known Limitations（CSP / 路径边界 / Sidecar 打包）、门禁脚本与持久化布局 |
| 重大架构、格式或安全取舍，或推翻历史决策 | [docs/adr/README.md](./docs/adr/README.md) (`docs/adr/`) | 新增独立编号 ADR 文件；推翻旧决策时保留原文，仅在顶部追加 `Superseded by ADR-XXXX` |

---

## 5. 提交与 PR 审查清单

### 5.1 提交前必核项
- [ ] **事实核验**：文档与注释涉及的命令数、变体名、字段与限额均已核对真实源码，零凭记忆编造。
- [ ] **文档同步**：改动落入上方 Code-to-Doc 表任一左列路径时，已同步更新对应 SSOT 文档。
- [ ] **格式与门禁**：工作区无未跟踪临时文件，行尾全 `LF`，相关单测与 `node scripts/verify-docs.mjs` 均 exit 0。
- [ ] **PR 类型纯洁**：未在 `[refactor]` 中夹带行为变化，未在 `[docs]` 中改动业务源码。
- [ ] **强制审查门禁**：每个里程碑合入 `main` 前须提交分支、SHA、文件清单与实测输出，经 `carbon-reviewer` 独立审查取得 `VERDICT: APPROVED`。

### 5.2 快速入口
- 全仓文档总地图与 `verify-docs.mjs` 说明：[docs/INDEX.md](./docs/INDEX.md) · 架构决策库：[docs/adr/README.md](./docs/adr/README.md)。
- `.od` 与 ODXML：[OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) · 样式与 OOXML：[STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md)。
- IPC 与 Sidecar RPC：[IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · Agent 工具与质检：[AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md)。

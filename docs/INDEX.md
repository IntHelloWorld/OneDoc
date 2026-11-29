# OneDoc 项目文档总地图

本文件是 OneDoc 全仓文档的**唯一导航入口**与**单一真相源（SSOT）边界索引**。全仓 12 份活文档与 `docs/adr/` 历史决策库均已完整落地，并由 [scripts/verify-docs.mjs](../scripts/verify-docs.mjs) 的全部 6 项不变量（`INV-1`–`INV-6`）自动防腐校验。

---

## 1. 按场景快速导航

| 你的目标 / 角色 | 推荐首选入口 | 覆盖范围 |
| :--- | :--- | :--- |
| **了解产品能力与快速启动桌面端** | [README.zh-CN.md](../README.zh-CN.md) · [README.md](../README.md) | 产品定位、核心能力、Windows 快速开始与全栈门禁入口 |
| **首次参与开发或作为 AI Agent 接入** | [AGENTS.md](../AGENTS.md) | 工程铁律（纯 Rust、快速失败、零死代码、PR 二分）、无环 DAG、门禁命令与全仓唯一 Code-to-Doc 归属表 |
| **掌握全栈架构、模块地图与持久化布局** | [OVERVIEW.md](./architecture/OVERVIEW.md) | 全栈分层架构图、Rust 16 模块、Sidecar 布局、三通道预览、全量磁盘与 8 个 `localStorage` 键、Known Limitations |
| **开发前端状态切片、UI 组件或弹窗** | [FRONTEND_AND_STATE.md](./architecture/FRONTEND_AND_STATE.md) | Zustand 7 Slices + Domain Services、`effectiveStyle`、`HistoryManager`、`assetManager`、渲染隔离与 `ModalDialog` 嵌套模态栈 |
| **修改 `.od` 容器、ODXML 编解码或 `DocBlock`** | [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | `.od` ZIP 结构与安全限额、13 种 `DocBlock` 契约、无 profile 一致性边界、读宽写严规则、图片白名单与 16 组黄金夹具 |
| **修改 `StyleProfile`、`.ods`、标题编号或 DOCX 引擎** | [STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | `StyleProfile` 全字段 Schema、`<app_data_dir>/styles/*.ods` 与 RFC 6901 Overrides、4 套内置预置、多级编号状态机与 OOXML/Patcher 红线 |
| **修改 Tauri IPC、崩溃恢复、Sidecar RPC 或三通道鉴权** | [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | 43 个 Tauri Commands（`AUTO-GEN` 同步）与 5 个 Events、OD-3 B 零 `null` 线缆与 `od_path`、OD-4 B 恢复草稿、Sidecar JSONL RPC 与 `proper-lockfile` 凭据锁 |
| **修改 15 个 Agent 工具、`.od` 五件套或排版质检** | [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | 15 个 Agent 工具契约（`AUTO-GEN` 同步）、真实布尔 `isError` 桥接、`.od` 五件套乐观锁/原子 MultiEdit 与 `docLinter` 10 条规则集 |
| **搭建本地环境、运行测试或执行 12 步冒烟** | [DEVELOPMENT_AND_TESTING.md](./guides/DEVELOPMENT_AND_TESTING.md) | Windows 工具链、`.git-blame-ignore-revs`、`npm run verify` 门禁详解、Vitest/Sidecar/Cargo 测试矩阵与 12 步桌面端冒烟清单 |
| **新增 `DocBlock`、Tauri 命令、Agent 工具或预置样式** | [EXTENDING_ONEDOC.md](./guides/EXTENDING_ONEDOC.md) | 依托编译期穷举（Rust `match` / TS `assertNever` / `Record<OneDocToolName, ToolExecutor>`）的端到端扩展清单 |
| **查阅历史架构决策、安全防线与范围外基线** | [docs/adr/README.md](./adr/README.md) | `ADR-0001`–`ADR-0010` 一事一文件历史决策库（原文不可篡改，仅追加 Amendment / Status） |

---

## 2. 全仓文档 SSOT 边界矩阵（12 份活文档 + ADR 库）

> **单一真相源原则**：每类结构化契约仅在下表“唯一真相源边界”列出的文档中权威维护，其余文档只做链接不复写；按 OD-5，重构前旧文档 `docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md` 已直接删除（零存根）。

| 文档路径 | 核心受众 | 单一真相源（SSOT）边界 — **仅此处权威维护** | 严禁在此重复的内容 |
| :--- | :--- | :--- | :--- |
| [README.zh-CN.md](../README.zh-CN.md) / [README.md](../README.md) | 外部用户、评估者 | 中文主产品入口（能力概览、快速开始、导航）与英文精简摘要 | 禁止硬编码易变命令数、完整源码树或工具参数 |
| [AGENTS.md](../AGENTS.md) | AI Agent、核心开发者 | 工程宪章、OD-1~5 准绳、无环 DAG、常用门禁命令、**全仓唯一 Code-to-Doc 归属表** | 不展开格式/协议细节，仅链向 `docs/specs/` |
| [docs/INDEX.md](./INDEX.md) | 所有人 | 全仓文档总地图、SSOT 边界矩阵与 `verify-docs.mjs` 说明 | 不含正文技术规范 |
| [docs/architecture/OVERVIEW.md](./architecture/OVERVIEW.md) | 新开发者、架构师 | 全栈分层架构图、Rust 16 模块、Sidecar 布局、三通道预览流、全量磁盘与 8 `localStorage` 键、Known Limitations | 不列完整 IPC 签名或工具参数 |
| [docs/architecture/FRONTEND_AND_STATE.md](./architecture/FRONTEND_AND_STATE.md) | 前端开发者 | Zustand 7 Slices + Domain Services、渲染隔离、UI 目录依赖红线与 `ModalDialog` 模态栈 | 不重复 Rust 架构 |
| [docs/specs/OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | Rust & TS 核心开发者 | `.od` ZIP 容器与限额、13 种 `DocBlock`、ODXML 语法、无 profile 跨端一致性、读宽写严规则、图片白名单、16 组黄金夹具 | 不展开 OOXML 单位换算或 UI 交互 |
| [docs/specs/STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | 排版/样式引擎开发者 | `StyleProfile`/`.ods`/RFC 6901 Overrides、4 预置表、标题多级自动编号状态机（OD-1 B）、`docx_compiler`/`docx_inspector`/`docx_patcher` 红线 | 不重复 ODXML 标签语法 |
| [docs/specs/IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | 全栈 / Sidecar 开发者 | 全量 43 Tauri Commands（`AUTO-GEN` 区间）& 5 Events、OD-3 B / OD-4 B 协议、Sidecar JSONL RPC、三通道鉴权与凭据隔离 | 不重复 Agent 工具业务逻辑 |
| [docs/specs/AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | Agent Harness 开发者 | 15 个 Agent 工具契约（`AUTO-GEN` 索引 + 真实 `isError` + `.od` 五件套乐观锁/MultiEdit 语义）与 `docLinter` 规则集 | 不重复 Sidecar 传输帧格式 |
| [docs/guides/DEVELOPMENT_AND_TESTING.md](./guides/DEVELOPMENT_AND_TESTING.md) | 所有开发者 | Windows 环境搭建、`.git-blame-ignore-revs`、Cargo/Vitest/Sidecar 测试矩阵与 12 步桌面冒烟 | 不写架构决策背景 |
| [docs/guides/EXTENDING_ONEDOC.md](./guides/EXTENDING_ONEDOC.md) | 扩展开发者 | 新增 `DocBlock`、Tauri Command、Agent Tool 与内置预置样式的编译期穷举实操手册 | 不重复完整 Schema 定义 |
| [docs/adr/README.md](./adr/README.md) (`0001`–`0010`) | 架构评审者、维护者 | 一事一文件历史架构决策库（保留原决策正文，仅追加 `Status` 与 `Amendment`） | 不充当实时 API 手册 |

---

## 3. 自动化文档校验与同步（`scripts/verify-docs.mjs`）

[verify-docs.mjs](../scripts/verify-docs.mjs) 是零外部依赖的纯 Node ESM 脚本（兼容 Windows 与 POSIX，典型耗时 <200ms），已通过 `package.json` 的 `npm run check:docs` 接入统一门禁 `npm run verify`。

### 3.1 使用方式

```powershell
# 1. 默认只读校验模式（校验全部 6 项不变量与 AUTO-GEN 区间一致性，违规则 exit 1）
node scripts/verify-docs.mjs

# 2. 自动同步模式（重写文档内 AUTO-GEN 标记区间，随后自动复跑只读校验）
# 支持 <!-- AUTO-GEN:<ID> --> ... <!-- /AUTO-GEN:<ID> --> 与 <!-- AUTO-GEN:<ID>:START/END --> 两种格式
node scripts/verify-docs.mjs --write
```

### 3.2 全部 6 项已启用不变量矩阵

| 编号 | 不变量 | 源码真相源 | 校验目标与 `--write` 行为 | 状态 |
| :---: | :--- | :--- | :--- | :---: |
| **INV-1** | **Tauri 命令索引同步** | `src-tauri/src/{commands/mod.rs,lib.rs}` `generate_handler!` | 校验 [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) 与 Rust 注册表（43 命令）一致；`--write` 刷新 `AUTO-GEN:IPC-COMMANDS` 区间 | **已启用** |
| **INV-2** | **Agent 工具索引同步** | `agent-sidecar/src/protocol/toolSchemas.ts` | 校验 [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) 与 15 工具定义一致；`--write` 刷新 `AUTO-GEN:AGENT-TOOLS` 区间 | **已启用** |
| **INV-3** | **`DocBlock` 13 变体三方一致** | `src/types/document.ts` & `src-tauri/src/models/document.rs` | 断言 TS == Rust == [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) 变体表集合完全一致；`--write` 同步 `DOCBLOCK-INDEX` 标记区间 | **已启用** |
| **INV-4** | **全仓 Markdown 相对链接防断链** | 扫描全仓全部 `.md` 文件（排除构建/依赖目录，跳过代码块） | 断言所有相对文件路径存在、不越界仓库根且在 Windows 下校核精确大小写 | **已启用** |
| **INV-5** | **反腐化黑名单（Stale Fact Guard）** | 扫描 `AGENTS.md`、`docs/INDEX.md` 及 `docs/{architecture,specs,guides}/` 全部活文档 | 拦截已证伪历史计数、已迁出存储路径与已上线功能的过期“规划中”表述（不扫历史 ADR） | **已启用** |
| **INV-6** | **Rust 顶层模块与 `localStorage` 清单同步** | `src-tauri/src/lib.rs` 全部 `pub mod` + `src/` 全部 `onedoc.*.v1` 常量 | 校验 [OVERVIEW.md](./architecture/OVERVIEW.md) 完整覆盖 16 个 Rust 顶层模块与 8 个前端 `localStorage` 键 | **已启用** |

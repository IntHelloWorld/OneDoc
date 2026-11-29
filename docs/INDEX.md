# OneDoc 项目文档总地图

本文件是 OneDoc 全仓文档的**唯一导航入口**与**单一真相源（SSOT）边界索引**。文档建设与代码重构按 Wave D0 → D3 双轨绑定推进，避免在重构前将待拆旧结构写死进文档。

---

## 1. 按场景快速导航（当前已落地文档）

| 你的目标 / 角色 | 推荐首选入口 | 覆盖范围 |
| :--- | :--- | :--- |
| **首次参与开发或作为 AI Agent 接入** | [AGENTS.md](../AGENTS.md) | 工程铁律（纯 Rust、快速失败、零死代码、PR 二分）、依赖 DAG、本地门禁命令与全仓唯一 Code-to-Doc 归属表 |
| **修改 `.od` 容器、ODXML 编解码或 `DocBlock`** | [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | `.od` ZIP 结构与安全限额、13 种 `DocBlock` 契约、无 profile 一致性边界、读宽写严规则、图片白名单与 16 组黄金夹具 |
| **修改 `StyleProfile`、`.ods`、标题编号或 DOCX 引擎** | [STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | `StyleProfile` 全字段 Schema、`<app_data_dir>/styles/*.ods` 与 RFC 6901 Overrides、4 套内置预置、多级编号状态机（含 OD-1 B 原生引擎）与 OOXML/Patcher 红线 |
| **修改 Tauri IPC、崩溃恢复、Sidecar RPC 或三通道鉴权** | [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | 43 个 Tauri Commands（`AUTO-GEN` 同步）与 5 个 Events、OD-3 B 零 `null` 线缆与 `od_path`、OD-4 B 恢复草稿、Sidecar JSONL RPC 与 `proper-lockfile` 凭据锁 |
| **修改 15 个 Agent 工具、`.od` 五件套或排版质检** | [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | 15 个 Agent 工具契约（`AUTO-GEN` 同步）、真实布尔 `isError` 桥接、`.od` 五件套乐观锁/原子 MultiEdit 与 `docLinter` 10 条规则集 |
| **查阅历史架构决策、安全防线与范围外基线** | [docs/adr/README.md](./adr/README.md) | `ADR-0001`–`ADR-0010` 一事一文件决策库、图片白名单安全边界、Known Limitations 与 OD-5 本地 Windows 门禁 |

---

## 2. 全仓文档 SSOT 边界与波次规划表

> **单一真相源原则**：每类结构化契约仅在下表“唯一真相源边界”列出的文档中权威维护，其余文档只做链接不复写。**待落地波次文档暂以行内代码路径标注，落盘后转为相对链接（确保仓库零断链）。**

| 文档路径 | 波次 / 状态 | 核心受众 | 单一真相源（SSOT）边界 — **仅此处权威维护** | 严禁在此重复的内容 |
| :--- | :---: | :--- | :--- | :--- |
| [AGENTS.md](../AGENTS.md) | **Wave D0 已落地** | AI Agent、核心开发者 | 工程宪章、已拍板 OD-1~5 方向、依赖 DAG、常用门禁命令、**全仓唯一 Code-to-Doc 归属表** | 不展开格式/协议细节，仅链向 `docs/specs/` |
| [docs/INDEX.md](./INDEX.md) | **Wave D0 已落地** | 所有人 | 全仓文档总地图、SSOT 边界表、波次状态与 `verify-docs.mjs` 说明 | 不含正文技术规范 |
| [docs/specs/OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | **Wave D0 已落地** | Rust & TS 核心开发者 | `.od` ZIP 容器与限额、13 种 `DocBlock`、ODXML 语法、无 profile 跨端一致性、读宽写严规则、图片白名单、16 组黄金夹具 | 不展开 OOXML 单位换算或 UI 交互 |
| [docs/specs/STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | **Wave D0 已落地** | 排版/样式引擎开发者 | `StyleProfile`/`.ods`/RFC 6901 Overrides、4 预置表、标题多级自动编号状态机（含 OD-1 B）、`docx_compiler`/`docx_inspector`/`docx_patcher` 红线 | 不重复 ODXML 标签语法 |
| [docs/specs/IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | **Wave D1 已落地** | 全栈 / Sidecar 开发者 | 全量 Tauri Commands（`AUTO-GEN` 区间）& Events、OD-3 B / OD-4 B 协议、Sidecar JSONL RPC、三通道鉴权与凭据隔离 | 不重复 Agent 工具业务逻辑 |
| [docs/specs/AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | **Wave D1 已落地** | Agent Harness 开发者 | 15 个 Agent 工具契约（`AUTO-GEN` 索引 + 真实 `isError` + `.od` 五件套乐观锁/MultiEdit 语义）与 `docLinter` 规则集 | 不重复 Sidecar 传输帧格式 |
| [docs/adr/README.md](./adr/README.md) (`0001`–`0010`) | **Wave D1 已落地** | 架构评审者、维护者 | 一事一文件历史架构决策库（保留原决策正文，仅追加 `Status` 与 `Amendment`） | 不充当实时 API 手册 |
| `docs/architecture/OVERVIEW.md` | Wave D2 待落地 | 新开发者、架构师 | 重构后全栈分层架构图、模块地图、三通道预览流、磁盘与 `localStorage` 全景、Known Limitations | 不列完整 IPC 签名或工具参数 |
| `docs/architecture/FRONTEND_AND_STATE.md` | Wave D2 待落地 | 前端开发者 | Zustand Slices、渲染隔离、UI 子目录依赖红线与 `ModalDialog` 模态栈 | 不重复 Rust 架构 |
| `README.zh-CN.md` / `README.md` | Wave D2 原地重写 | 外部用户、评估者 | 中文主产品入口（能力概览、快速开始、导航）与英文精简摘要 | 不硬编码易变命令数、完整源码树或工具参数 |
| `docs/guides/DEVELOPMENT_AND_TESTING.md` | Wave D3 待落地 | 所有开发者 | Windows/跨平台环境搭建、`.git-blame-ignore-revs`、Cargo/Vitest/Sidecar 测试与 12 步桌面冒烟 | 不写架构决策背景 |
| `docs/guides/EXTENDING_ONEDOC.md` | Wave D3 待落地 | 扩展开发者 | 新增 `DocBlock` 全链路触点（配合编译期穷举守卫）、新增预置样式/工具/命令实操指南 | 不重复完整 Schema 定义 |

### 过渡期历史文档说明（OD-5）

当前仓库根目录与 `docs/` 顶层仍暂存重构前旧文档（[README.zh-CN.md](../README.zh-CN.md)、[README.md](../README.md)、[docs/ARCHITECTURE.md](./ARCHITECTURE.md)、[docs/DESIGN_DECISIONS.md](./DESIGN_DECISIONS.md)、[docs/STYLE_AND_OOXML.md](./STYLE_AND_OOXML.md)），它们与现行源码存在已知历史滞后，**仅作迁移前历史对照，不作为新开发契约依据**。按 OD-5 决策：
- Wave D1 已将历史 `ADR-0001`–`ADR-0006` 无损拆分迁入 [docs/adr/README.md](./adr/README.md) 并补充 `ADR-0007`–`ADR-0010`；Wave D2 将原地重写 `README.zh-CN.md` / `README.md` 并**直接删除**旧 `docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`（零存根）。

---

## 3. 自动化文档校验与同步（`scripts/verify-docs.mjs`）

[verify-docs.mjs](../scripts/verify-docs.mjs) 是零外部依赖的纯 Node ESM 脚本（兼容 Windows 与 POSIX，典型耗时 <200ms），已通过 `package.json` 的 `npm run check:docs` 接入统一门禁 `npm run verify`。

### 3.1 使用方式

```powershell
# 1. 默认只读校验模式（校验全部已激活不变量与 AUTO-GEN 区间一致性，违规则 exit 1）
node scripts/verify-docs.mjs

# 2. 自动同步模式（重写文档内 AUTO-GEN 标记区间，随后自动复跑只读校验）
# 支持 <!-- AUTO-GEN:<ID> --> ... <!-- /AUTO-GEN:<ID> --> 与 <!-- AUTO-GEN:<ID>:START/END --> 两种格式
node scripts/verify-docs.mjs --write
```

### 3.2 不变量矩阵与激活波次

| 编号 | 不变量 | 路径弹性源码真相源 | 校验目标与 `--write` 行为 | 状态 |
| :---: | :--- | :--- | :--- | :---: |
| **INV-1** | **Tauri 命令索引同步** | `src-tauri/src/{commands/mod.rs,lib.rs}` `generate_handler!` | 校验 [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) 与 Rust 注册表（当前 43 命令）一致；`--write` 刷新 `AUTO-GEN:IPC-COMMANDS` 区间 | **Wave D1 已启用** |
| **INV-2** | **Agent 工具索引同步** | `agent-sidecar/src/{protocol/toolSchemas.ts,tools.ts}` | 校验 [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) 与 15 工具定义一致；`--write` 刷新 `AUTO-GEN:AGENT-TOOLS` 区间 | **Wave D1 已启用** |
| **INV-3** | **`DocBlock` 13 变体三方一致** | `src/types/document.ts` & `src-tauri/src/{models/document.rs,models.rs}` | 断言 TS == Rust == [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) 变体表集合完全一致；`--write` 同步 `DOCBLOCK-INDEX` 标记区间 | **Wave D0 已启用** |
| **INV-4** | **全仓 Markdown 相对链接防断链** | 扫描全仓全部已存在 `.md` 文件（排除构建/依赖目录，跳过代码块） | 断言所有相对文件路径存在、不越界仓库根且在 Windows 下校核精确大小写 | **Wave D0 已启用** |
| **INV-5** | **反腐化黑名单（Stale Fact Guard）** | 扫描 `AGENTS.md`、`docs/INDEX.md` 及 `docs/{architecture,specs,guides}/` 全部新活文档 | 拦截已证伪历史计数、已迁出存储路径与已上线功能的过期“规划中”表述（不扫历史 ADR 与待删旧文档） | **Wave D0 已启用** |
| **INV-6** | **Rust 顶层模块与 `localStorage` 清单同步** | `src-tauri/src/lib.rs` `pub mod` + `src/` 全部 `onedoc.*.v1` 常量 | 校验 `docs/architecture/OVERVIEW.md` 覆盖全部模块与持久化键 | 已预留挂钩（Wave D2 自动激活） |

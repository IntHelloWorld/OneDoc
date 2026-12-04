# OneDoc

[English](./README.md) | **简体中文**

**面向文档工程的桌面端 Agent Harness（文档领域的 Cursor）** —— 将“内容语义（`.od` / ODXML）”与“Word 版式样式（`StyleProfile` / `.ods`）”彻底解耦，让 AI Agent 专注于高纯度结构化写作，排版版式交由纯 Rust 确定性 OOXML 引擎精准编译。

---

## 核心能力

- **纯源语义文档容器（`.od`）与多格式本地工作区**：在同一桌面工作台内管理 `.od`（ZIP 语义文档包，含 `doc.xml`、样式快照、RFC 6901 文档级覆写与去重内嵌 `assets/*`）、`.docx`、`.pdf`、`.md`、`.txt` / `.json`，内置 `notify` 实时目录监听与跨格式全文检索。
- **声明式样式契约与样式工作室**：
  - 内置 4 套行业与国标预置规范：`modern-report`（现代技术/商业报告）、`gov-gbt9704`（党政机关公文 GB/T 9704）、`academic-thesis`（高校学术论文）、`bid-proposal`（招投标书 / 商务方案）。
  - 本机全局 `.ods` 样式库（`<app_data_dir>/styles/*.ods`）配合文档级 RFC 6901 Overrides 实现模板隔离与无损升级对比；内置前后端原生同构的多级标题自动编号引擎（含免编号标题与交叉引用检测）。
- **三通道实时预览与高保真导出**：
  - **快通道**：AST-to-CSS 毫米比例纸张画布，60fps 实时响应样式调节、块级行内编辑与红/绿 Diff 审阅；
  - **Word 实景通道**：按需在 Rust 内存编译真实 `.docx` 并经 `docx-preview` 双缓冲渲染，所见即 Word 终稿；
  - **多引擎导出**：纯 Rust 确定性 `.docx` 编译、带 Word 原生 `<w:ins>`/`<w:del>` 的修订红线导出，以及四级回退 PDF 导出（LibreOffice → Word COM → Edge/Chrome Headless → 系统打印）。
- **存量 `.docx` 逆向分析与字节保留无损修订**：
  - 导入外部 Word 范文，经主题色/继承链解析与角色聚类映射生成可复用 `StyleProfile` 或转为可编辑 `.od`；
  - 支持对第三方 `.docx` 执行字节切片式外科修订与批注（`patch_docx`），非修改部件（主题、SmartArt、媒体、页眉页脚）逐字节原样保留。
- **Pi Agent Sidecar 后端与三通道鉴权**：
  - 基于 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 运行独立 Node.js JSONL RPC Sidecar，提供严格隔离的 **三通道鉴权**（`oauth` 订阅登录、`apikey` 内置 API 服务商、`custom` 自定义端点/本地 Ollama），通过跨进程文件锁与原生 `pi` CLI 安全共享 `~/.pi/agent/auth.json`；
  - 支持 Thinking 思考流、运行中引导纠偏（`steer` / `follow_up`）、自动会话压缩与持久化、`.od` 语义编辑工具套件（乐观锁 + 原子 MultiEdit）、内置 `docLinter` 排版质检及画布级 Diff 审阅。

---

## 技术栈与架构亮点

| 层次 | 核心技术 | 职责 |
| :--- | :--- | :--- |
| **桌面外壳** | Tauri v2 | 原生本地文件访问、对话框与轻量桌面容器 |
| **纯 Rust 文档内核** | Rust（`zip`, `quick-xml`, `lopdf`, `notify`, `tokio` 等） | **零 C/C++/CMake 原生构建依赖**；5 层严格无环 DAG，承接 OOXML 编译/解析/无损修订、`.od` 容器、原生编号、原生崩溃恢复与进程监管 |
| **Pi Agent Sidecar** | Node.js ESM + `@earendil-works/pi-agent-core` / `pi-ai` | JSONL stdio RPC、三通道模型路由、跨进程 `proper-lockfile` 凭据锁、会话存储与压缩 |
| **前端工作台** | React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand v5 | 6 层严格无环 DAG（0 循环依赖）、7 个状态 Slice + 领域服务、CodeMirror 6、自研 AST 预览与 `docx-preview` |

> 完整分层架构图、模块地图、持久化布局与已知基线（Known Limitations）见 [docs/architecture/OVERVIEW.md](./docs/architecture/OVERVIEW.md)。

---

## 快速开始（Windows 本地桌面端）

### 环境要求

- **Node.js** `>= 20`（建议 22/24 LTS）
- **Rust 工具链**（`rustc` / `cargo`，Windows 需安装 MSVC 生成工具与 Windows SDK；无需任何 C/C++ 第三方库编译）
- **WebView2 Runtime**（Windows 10/11 通常已内置）

### 安装与启动

```powershell
# 1. 安装前端与 Pi Agent Sidecar 依赖，并编译 Sidecar
npm install
npm --prefix agent-sidecar install
npm run build:sidecar

# 2. 启动 Tauri 桌面端开发环境（热重载前端 + 编译 Rust 内核）
npm run tauri dev
```

首次启动后，可在左侧栏点击 **「一键生成示例工作区」** 快速体验 `.od` 语义文档、GB/T 9704 `.docx` 范文与实时预览；点击右上角设置图标即可配置 OAuth 订阅账号、内置 API 服务商或本地 Ollama 端点。

### 统一本地验证门禁

本项目以本地 Windows 实跑统一门禁为权威校验标准（详见 [docs/guides/DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md)）：

```powershell
# 全栈全量门禁：前后端类型检查、Vitest、Sidecar 单元与 RPC 冒烟、无环 DAG 校验、Vite 构建、Cargo 测试/fmt/clippy 与文档防漂移校验
npm run verify

# 仅运行前端与 Sidecar 门禁
npm run verify:fe

# 打包发布桌面安装包
npm run tauri build
```

---

## 文档导航

全仓工程文档（`AGENTS.md` 与 `docs/**`）统一以**英文**作为唯一真相源（SSOT）维护，并由 `npm run check:docs` 自动校验防漂移；本文件为中文版产品概览与快速上手入口：

- **[文档总地图（docs/INDEX.md）](./docs/INDEX.md)**：按角色与场景快速定位全仓文档与自动化校验说明。
- **[工程宪章与 AI Agent 协作指南（AGENTS.md）](./AGENTS.md)**：核心工程铁律、无环依赖规则、门禁命令与全仓唯一 Code-to-Doc 归属表。
- **[全栈架构总览（OVERVIEW.md）](./docs/architecture/OVERVIEW.md)** & **[前端状态与渲染规范（FRONTEND_AND_STATE.md）](./docs/architecture/FRONTEND_AND_STATE.md)**：分层架构、模块边界、持久化全景与 Known Limitations。
- **[开发、测试与冒烟指南（DEVELOPMENT_AND_TESTING.md）](./docs/guides/DEVELOPMENT_AND_TESTING.md)** & **[扩展开发实操手册（EXTENDING_ONEDOC.md）](./docs/guides/EXTENDING_ONEDOC.md)**：本地环境搭建、测试矩阵、12 步桌面冒烟清单与编译期穷举扩展指南。
- **[架构决策库（docs/adr/README.md）](./docs/adr/README.md)**：`ADR-0001`–`ADR-0010` 一事一文件历史取舍与安全边界记录。

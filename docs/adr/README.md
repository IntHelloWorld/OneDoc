# OneDoc 架构决策记录（ADR）索引

本目录按**一事一文件**原则保存 OneDoc 的全部核心架构与安全取舍记录（Architecture Decision Records）。

> **使用与修订规则**：
> 1. **历史不可篡改**：已合入的 ADR 保留原始背景、决策与权衡正文，**不充当实时 API 手册**（实时契约请查阅 [docs/INDEX.md](../INDEX.md) 指向的 `docs/specs/`）。
> 2. **演进与推翻**：后续演进在文末追加 `## 修订记录（Amendment）`；若新决策推翻旧决策，保留原文并仅在顶部元数据追加 `Superseded by ADR-XXXX`。
> 3. **与旧文档关系（OD-5）**：`ADR-0001` ~ `ADR-0006` 拆自重构前的 [docs/DESIGN_DECISIONS.md](../DESIGN_DECISIONS.md) 并完整保留原决策正文；Wave D2 完成后将按 OD-5 直接删除旧 `docs/DESIGN_DECISIONS.md`。

---

## 全量 ADR 目录

| 编号 | 文件 | 决策主题 | 状态 | 关联实时 SSOT 规范 |
| :---: | :--- | :--- | :--- | :--- |
| **ADR-0001** | [0001-ooxml-deterministic-compiler.md](./0001-ooxml-deterministic-compiler.md) | 采用“语义 AST + 确定性样式编译器”替代 LLM 直出 OOXML / Python 脚本 | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0002** | [0002-tauri-v2-pure-rust-zero-c-deps.md](./0002-tauri-v2-pure-rust-zero-c-deps.md) | 桌面端选型 Tauri v2 (Rust)，严守“纯 Rust 零 C/C++ 编译依赖”纪律 | Accepted (Amended) | [AGENTS.md](../../AGENTS.md) |
| **ADR-0003** | [0003-dual-channel-preview-architecture.md](./0003-dual-channel-preview-architecture.md) | 快慢双通道预览架构（自研 AST-to-CSS + `docx-preview`） | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0004** | [0004-isomorphic-deterministic-heading-numbering.md](./0004-isomorphic-deterministic-heading-numbering.md) | 前后端同构的确定性多级标题编号（含 OD-1 B Rust 原生引擎） | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0005** | [0005-block-diff-review-and-workspace-sandbox.md](./0005-block-diff-review-and-workspace-sandbox.md) | 块级 Diff 审阅队列与本地工作区安全边界 | Accepted (Partially Superseded) | [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md) |
| **ADR-0006** | [0006-pi-sidecar-and-three-channel-auth.md](./0006-pi-sidecar-and-three-channel-auth.md) | Agent 后端选型与 Pi Agent Sidecar + 三通道鉴权架构 | Accepted (Amended) | [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) |
| **ADR-0007** | [0007-od-zip-container-and-odxml.md](./0007-od-zip-container-and-odxml.md) | `.od` ZIP 容器、受限 XHTML（ODXML）与 OD-4 B 原生崩溃恢复 | Accepted | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0008** | [0008-global-ods-style-library-overrides.md](./0008-global-ods-style-library-overrides.md) | 全局 `.ods` 样式库与文档级 RFC 6901 Overrides 隔离机制 | Accepted | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0009** | [0009-lossless-docx-patcher-and-redline.md](./0009-lossless-docx-patcher-and-redline.md) | 外部 `.docx` 字节保留式无损修订与 AST 红线导出 | Accepted | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0010** | [0010-security-boundaries-and-image-policy.md](./0010-security-boundaries-and-image-policy.md) | 安全边界、统一图片白名单策略、范围外已知基线与 OD-5 本地门禁 | Accepted | [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) |

# ADR-0001：采用“语义 AST + 确定性样式编译器”替代 LLM 直出 OOXML / Python 脚本

- **Status**: Accepted（Amended — 2026-11）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-001

---

### 背景
常见 AI 写 Word 方案通常有两条路径：
1. 让大模型直接生成或修改 `.docx` 内部的 OOXML 片段；
2. 让模型临时编写 `python-docx` 脚本再执行生成。

在实际办公场景（尤其是中文公文 GB/T 9704、高校论文与招投标书）中，这两种方式均存在结构性缺陷：OOXML 依赖 `styles.xml`、`numbering.xml`、关系 ID（`rId`）之间的强一致性，模型手写极易破坏文件结构；而每次现场写脚本生成会导致同一批文档的字体、行距、缩进与表格风格反复漂移，且必须在桌面端打包完整的 Python 运行时。

### 决策
- 引入 **语义文档模型（`DocDocument` / `DocBlock`）** 作为 Agent、UI 预览与文件持久化的唯一中间表示。
- 引入 **声明式样式契约（`StyleProfile`）** 独立描述版心、字体、行距、缩进、编号模式与表格规范。
- 由纯 Rust 编译器 [docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs) 确定性地将 `DocDocument + StyleProfile` 渲染为 `.docx`。

### 权衡与后果
- **优点**：排版质量 100% 确定且可复现；Agent 不必在提示词中浪费 Token 计算磅值/TWIPS；同一份文稿可 1 秒内切换成报告、公文、论文或标书样式。
- **局限**：Phase 1 聚焦“结构化生成 + 新编导出”，对于外部已包含复杂 SmartArt、VBA 宏或悬浮图形的存量 `.docx`，直接导入 AST 会简化为受支持的语义块集合（存量无损增量 Patch 规划在 Phase 2）。

---

## 修订记录（Amendment）

- **2026-11（Phase 2 / OD-3 B 落地现状）**：
  1. 语义文档模型已扩展为 **13 种 `DocBlock` 变体**，持久化容器演进为 `.od` ZIP 包 + 受限 XHTML（ODXML），详见 [ADR-0007](./0007-od-zip-container-and-odxml.md) 与 [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md)。
  2. 上述“局限”中提到的存量 `.docx` 无损增量修订与 AST 红线导出已通过 `docx_patcher` 完整实现，详见 [ADR-0009](./0009-lossless-docx-patcher-and-redline.md)。
  3. Phase 2 将公共基础层抽入 `src-tauri/src/common/` 与 `src-tauri/src/ooxml/`，彻底解除 `docx_compiler` 对 `od_format` 的耦合；按 **OD-3 B**，`export_docx`、`export_docx_redline` 与 `export_pdf` 均已补齐 `od_path: Option<String>` 以端到端渲染 `.od` 内嵌图片。

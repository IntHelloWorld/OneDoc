# ADR-0003：快慢双通道预览架构（自研 AST-to-CSS + `docx-preview`）

- **Status**: Accepted（Amended — 2026-11）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-003

---

### 背景
重度浏览器端 Office 套件（如 ONLYOFFICE、SuperDoc）或从零手写 Canvas 排版引擎（如 `canvas-editor`）存在两个问题：前者引入数十兆甚至上百兆重资源且受 AGPLv3 协议制约；后者需要重新实现中西文断行、字形度量与复杂表格边框塌陷，在 AI 流式打字或连续调节样式滑块时容易产生重排卡顿。

### 决策
采用 **快慢双通道分离**：
- **快通道（编辑与 AI 流式输出）**：[PagedPreview.tsx](../../src/components/preview/PagedPreview.tsx) + [style/cssMapper.ts](../../src/lib/style/cssMapper.ts) 直接把 `DocBlock[] + StyleProfile` 映射为真实毫米比例（`210mm × 297mm` 等）的轻量 DOM 纸张视图。调节字号/行距或切换样式时零磁盘 IO、60fps 即时响应；源码视图采用虚拟滚动的 CodeMirror 6（[CodeEditor.tsx](../../src/components/CodeEditor.tsx)）。
- **慢通道（终稿导出与外部 `.docx` 查看）**：导出时异步交由 Rust 生成标准 OOXML；浏览工作区内第三方原生 `.docx` 文件时，通过 [DocxPreviewPane.tsx](../../src/components/docx/DocxPreviewPane.tsx) 调用 `docx-preview` 直接还原原文档页面。

### 权衡与后果
- **优点**：开发迭代极快、无传染性开源协议风险、编辑态流畅度极高。
- **局限**：快通道预览采用浏览器 CSS 盒子模型近似分页（单张弹性纸张预览，仅在显式插入 `page_break` 块时标识分页线），精确自动跨页断行与页眉页脚真实分页仍以导出的 `.docx`（在 Word/WPS 或 `docx-preview` 中打开）为准。

---

## 修订记录（Amendment）

- **2026-11（演进现状）**：
  1. 快通道 `PagedPreview.tsx` 已演进为支持真实视觉分页度量、分节方向/页眉页脚预览、缩放与块级 Diff 叠加的高频交互画布，同时与 CodeMirror 6 ODXML 源码视图双向联动。
  2. 慢通道新增按需“Word 实景预览”模式：通过 `compile_od_preview_base64` 将当前 `.od` AST 在 Rust 内存编译为真实 `.docx` Base64 后交由 `docx-preview` 渲染，使终稿分页/域代码核对无需先落盘导出。

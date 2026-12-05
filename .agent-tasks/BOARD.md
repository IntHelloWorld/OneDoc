# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E01` | **真值预览通路与安全基线**：本机默认 Word/WPS/LO 持久渲染服务 + 磁盘缓存 + `pdf_viewer` 真值阅读与 `PdfPreviewPane` 重写 | Epic | `TODO` | - | - | [EPIC.md](./active/E01-truth-preview-foundation/EPIC.md) |
| `E01-T01` | `engines.rs` 优先序、超时、禁宏与 `$word.Quit` 高危数据丢失修复（接入 `winreg`） | `[fix]` | `DONE` | - | `a2802ec [fix] harden pdf_exporter engines safety, timeouts, priority, and winreg` | [T01-fix-engines-safety.md](./active/E01-truth-preview-foundation/T01-fix-engines-safety.md) |
| `E01-T02` | `fontdb` 替换手写扫描与 `reg.exe`，实现精确/别名/缺失三态字体检查报告 | `[feat]` | `DONE` | - | `99ac89b [feat] rewrite font_checker with fontdb and 3-state font reporting` | [T02-feat-fontdb-report.md](./active/E01-truth-preview-foundation/T02-feat-fontdb-report.md) |
| `E01-T03` | 3 天限时验证纯 Rust `windows` crate 自重启 COM Worker（Word/WPS 与 Plan B 决策门） | `[spike]` | `DONE` | - | `spike: GO 纯 Rust windows 0.62.2 (Word 468ms / WPS 232ms)` | [T03-spike-com-worker.md](./active/E01-truth-preview-foundation/T03-spike-com-worker.md) |
| `E01-T04` | 生产化 `onedoc.exe --render-worker` + `render_service` 队列/磁盘缓存 + 3 个 IPC | `[feat]` | `IN_PROGRESS` | `E01-T01`, `E01-T03` | `swarm:inspector-fix / task/e01-t04-feat-render-worker-service` | [T04-feat-render-worker-service.md](./active/E01-truth-preview-foundation/T04-feat-render-worker-service.md) |
| `E01-T05` | 引入 `pdfjs-dist/web/pdf_viewer` 构建 `DocxRenderSurface` 并重写 `PdfPreviewPane` | `[feat]` | `TODO` | `E01-T04` | - | [T05-feat-pdfjs-viewer.md](./active/E01-truth-preview-foundation/T05-feat-pdfjs-viewer.md) |
| `E02` | **编译器 Shell IR 重构与标准 `.dotx` 母版 MVP**：`body_emitter`/`builtin_shell`/`assembler` + `EmissionLedger` + `template_pkg` + `NativeShell` | Epic | `TODO` | - | - | [EPIC.md](./active/E02-compiler-shell-and-dotx/EPIC.md) |
| `E02-T01` | 纯结构拆分 `docx_compiler` 为 `body_emitter` / `builtin_shell` / `assembler`（零行为与输出变化） | `[refactor]` | `DONE` | - | `3269611 [refactor] split docx_compiler into body_emitter, builtin_shell, and assembler` | [T01-refactor-compiler-shell-ir.md](./active/E02-compiler-shell-and-dotx/T01-refactor-compiler-shell-ir.md) |
| `E02-T02` | 引入 `EmissionLedger`，`redline.rs` 改用 Ledger 定位与 `base ∪ proposed` 并集部件并补回归测试 | `[fix]` | `DONE` | `E02-T01` | `55c1e61 [fix] add EmissionLedger and union base/proposed redline parts` | [T02-fix-redline-ledger.md](./active/E02-compiler-shell-and-dotx/T02-fix-redline-ledger.md) |
| `E02-T03` | 修复 `docx_inspector` 三处既有缺陷（空 `.dotx` 漏析、`tblStylePr` 跳过、`atLeast`→`exact` + `w:name`） | `[fix]` | `DONE` | - | `406a882 [fix] fix empty .dotx priors, outline level 1 matching, tblStylePr, and atLeast rule in docx_inspector` | [T03-fix-inspector-style-bugs.md](./active/E02-compiler-shell-and-dotx/T03-fix-inspector-style-bugs.md) |
| `E02-T04` | 补齐基线 OOXML（`compat=15`、`lang zh-CN`、`theme`、`fontTable`、`docGrid`）及 `gov` 奇偶页码 | `[feat]` | `IN_PROGRESS` | `E02-T01` | `swarm:engines-fix / task/e02-t04-feat-baseline-ooxml` | [T04-feat-baseline-ooxml.md](./active/E02-compiler-shell-and-dotx/T04-feat-baseline-ooxml.md) |
| `E02-T05` | 实测 Word 与 WPS 编辑/另存 `.dotx` 时对 `customXml` 的保留行为与 Manifest 校验方案 | `[spike]` | `DONE` | - | `spike: Word 16.0 & WPS 12.1 保留 customXml/docProps` | [T05-spike-dotx-customxml.md](./active/E02-compiler-shell-and-dotx/T05-spike-dotx-customxml.md) |
| `E02-T06` | 新增 L1 `template_pkg`、`.dotx` 模板库、`NativeShell`、`StyleRef` 发射与投影差分补丁 | `[feat]` | `TODO` | `E02-T01`, `E02-T03`, `E02-T04`, `E02-T05` | - | [T06-feat-dotx-native-shell-mvp.md](./active/E02-compiler-shell-and-dotx/T06-feat-dotx-native-shell-mvp.md) |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E04` | **`.dotx` 模板复用闭环（插槽、DOCPROPERTY、骨架、自定义角色）**：`prefix`/`suffix`、字段表单、骨架/片段、`Word` 往返与 `<p role="...">` | Epic | `PLANNING` | `E01-T05`, `E02-T06` | - | [EPIC.md](./active/E04-template-reuse-loop/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式（独立）、高级 UI（独立）与 `check:fidelity` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E15` | **`MVP 后续 · 长文档性能专项`** · `保留原 E14-T22 成果，暂缓实施` | Epic | `TODO` | `E14` | - | [EPIC.md](./active/E15-long-document-performance/EPIC.md) |
| `E15-T01` | `原 E14-T22 · 待两份原稿可安全编辑后复测重排、定位与内存` | `[perf]` | `BLOCKED` | `E14` | `Codex / task/E14-T22-long-documents` | [T01](./active/E15-long-document-performance/T01-perf-long-documents.md) |
| `E05` | **`按需补齐文档表达能力`** · `根据 E13、E14 实测缺口拆分编号、表格、图文等任务，近似预览独立评估` | Epic | `TODO` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E05-T01` | `保留行内格式显式关闭与继承的区别` | `[fix]` | `DONE` | `E04` | `9494076 [fix] Preserve explicit emphasis resets through direct Word authoring and ODXML` | [T01](./active/E05-rich-content-and-fallback/T01-fix-emphasis-resets.md) |
| `E05-T02` | `保留单元格的段落间距和首选宽度` | `[feat]` | `DONE` | `E04` | `cf1be87 [feat] Preserve Word table spacing, physical widths and text contrast during direct authoring` | [T02](./active/E05-rich-content-and-fallback/T02-feat-cell-spacing.md) |
| `E05-T03` | `按节校验原稿中的页眉页脚归属和引用` | `[fix]` | `DONE` | `E08` | `0f51ff4 [fix] Validate direct Word headers and footers within their source sections` | [T03](./active/E05-rich-content-and-fallback/T03-fix-section-stories.md) |
| `E05-T04` | `保留段落底边框及其线宽、间距和颜色` | `[feat]` | `DONE` | `E04` | `6c01b8e [feat] Preserve measured paragraph bottom borders in direct Word templates` | [T04](./active/E05-rich-content-and-fallback/T04-feat-paragraph-borders.md) |
| `E05-T05` | `独立保留各单元格的段落对齐方式` | `[fix]` | `DONE` | `E05-T02` | `7c6164d [fix] Preserve inherited cell alignment and contrast independently of table placement` | [T05](./active/E05-rich-content-and-fallback/T05-fix-cell-alignment.md) |
| `E05-T06` | `从已固定的原稿继承制模默认字体、颜色及排版` | `[fix]` | `DONE` | `E14-T09` | `ef452d9 [fix] Seed direct Studio body typography from the pinned DOCX source` | [T06](./active/E05-rich-content-and-fallback/T06-fix-source-typography.md) |
| `E05-T07` | `保留原稿表格样式继承和直接覆盖` | `[feat]` | `DONE` | `E05-T05` | `a741315 [feat] Resolve native table styles and preserve row placement in direct drafts` | [T07](./active/E05-rich-content-and-fallback/T07-feat-table-style.md) |
| `E05-T08` | `保留高亮显式关闭与继承的区别` | `[feat]` | `DONE` | `E05-T01` | `3e2780b [feat] Preserve explicit highlight resets on text and paragraph marks` | [T08](./active/E05-rich-content-and-fallback/T08-feat-highlight-reset.md) |
| `E05-T09` | `保留按百分之一行设置的段前和段后间距` | `[feat]` | `DONE` | `E05-T04` | `974a4bf [feat] Preserve line-based paragraph spacing through direct Word authoring` | [T09](./active/E05-rich-content-and-fallback/T09-feat-line-spacing.md) |
| `E05-T10` | `完整容纳长文档的独立段落版式` | `[feat]` | `DONE` | `E05-T04` | `3a47215 [feat] Retain up to 512 distinct paragraph layouts in long templates` | [T10](./active/E05-rich-content-and-fallback/T10-feat-paragraph-capacity.md) |
| `E05-T11` | `分别保留普通文字与复杂文字的粗体和斜体` | `[feat]` | `DONE` | `E05-T01` | `8ee3102 [feat] Preserve independent Word script emphasis and reject unintended inherited formatting` | [T11](./active/E05-rich-content-and-fallback/T11-feat-script-emphasis.md) |
| `E05-T12` | `规范化同格式相邻文本并保留空白与标记边界` | `[fix]` | `DONE` | `E05-T07` | `9ba820e [fix] Join adjacent equivalent text runs before direct Word projection` | [T12](./active/E05-rich-content-and-fallback/T12-fix-equivalent-runs.md) |
| `E05-T13` | `保留无边框两种原生语义并核对单元格边线交点` | `[fix]` | `DONE` | `E05-T07`, `E05-T12` | `ed6ec0e [fix] Preserve distinct Word border suppression values on tables and cells` | [T13](./active/E05-rich-content-and-fallback/T13-fix-table-border-none.md) |

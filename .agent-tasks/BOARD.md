# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E16` | **OneDoc Next MVP** · `定义可复用样式，以 AI 或已有内容生成指定格式的 Word 正文` | Epic | `TODO` | - | - | [EPIC.md](./active/E16-onedoc-next-mvp/EPIC.md) |
| `E16-T01` | `独立桌面应用与正文、样式模型` | `[feat]` | `DONE` | - | `c92f03e [feat] Launch OneDoc Next with independent document and style contracts` | [T01](./active/E16-onedoc-next-mvp/T01-feat-independent-desktop.md) |
| `E16-T02` | `同一正文切换两套样式，验证 Word 排版与预览` | `[feat]` | `DONE` | `E16-T01` | `f265477 [feat] Preview one body in Word with interchangeable style presets` | [T02](./active/E16-onedoc-next-mvp/T02-feat-word-rendering.md) |
| `E16-T03` | `八组样式、编号与页面设置，保存和复用模板` | `[feat]` | `DONE` | `E16-T02` | `9534c91 [feat] Edit and reuse eight style groups in a local template library` | [T03](./active/E16-onedoc-next-mvp/T03-feat-style-templates.md) |
| `E16-T04` | `正文编辑、文本与 Markdown 粘贴、切换模板和保存重开` | `[feat]` | `DONE` | `E16-T03` | `2d7eba1 [feat] Edit and reopen local drafts with inline images and reusable styles` | [T04](./active/E16-onedoc-next-mvp/T04-feat-body-editor.md) |
| `E16-T05` | `AI 生成、续写和局部改写，审阅后应用` | `[feat]` | `DONE` | `E16-T04` | `6f0f410 [feat] Review scoped model drafts, continuations and revisions before applying edits` | [T05](./active/E16-onedoc-next-mvp/T05-feat-assisted-writing.md) |
| `E16-T06` | `可编辑 DOCX 导出、带格式复制与完整 MVP 验收` | `[feat]` | `DONE` | `E16-T05` | `e17b17d [feat] Export the reviewed Word document and copy formatted passages in OneDoc Next` | [T06](./active/E16-onedoc-next-mvp/T06-feat-word-delivery.md) |

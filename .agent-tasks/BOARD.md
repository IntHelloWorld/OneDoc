# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E04` | **`.dotx` 模板复用闭环（插槽、DOCPROPERTY、骨架、自定义角色）**：`prefix`/`suffix`、字段表单、骨架/片段、`Word` 往返与 `<p role="...">` | Epic | `PLANNING` | `E01-T05`, `E02-T06` | - | [EPIC.md](./active/E04-template-reuse-loop/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式（独立）、高级 UI（独立）与 `check:fidelity` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

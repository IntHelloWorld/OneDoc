# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06`, `E08` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E09` | **模板工作室 1:1 双真值对比、可视化划区与固定区字段标注**：`TemplateStudioSessionManager`、智能划区与 `E03` 跳页、保存直达新建 `.od` 与 `L1` 结构化划词改写 | Epic | `PLANNING` | `E08`, `E03` | - | [EPIC.md](./active/E09-template-studio-dual-compare-and-fields/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

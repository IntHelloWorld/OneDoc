# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `TODO` | `E01-T05`, `E02-T02`, `E02-T06`, `E08` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E03-T01` | 预览书签注入、`One DOCX` 契约、外部 `.docx` 副本 `odp<n>` 与 `pdf.js` `LayoutMap` | `[feat]` | `DONE` | `E01-T05`, `E02-T02` | `12c1083 feat(e03-t01): converge PdfJsSurface LayoutMap extraction across standby swaps` | [T01-feat-bookmarks-one-docx-and-layout-map.md](./active/E03-layout-map-and-sync/T01-feat-bookmarks-one-docx-and-layout-map.md) |
| `E03-T02` | 升级 `split` 双栏双向同步、画布分页虚线、块级过期提示与「最终状态 / 全部标记」切换 | `[feat]` | `DONE` | `E03-T01` | `b6e635e feat(e03-t02): upgrade split view bidirectional sync, dashed page lines, stale indicator, and markup toggle` | [T02-feat-split-sync-page-lines-and-markup.md](./active/E03-layout-map-and-sync/T02-feat-split-sync-page-lines-and-markup.md) |
| `E03-T03` | `FieldCacheHints` 2 轮收敛、`TOC 1..4` 样式、真实目录页码回填与去更新域弹窗 | `[feat]` | `DONE` | `E03-T01`, `E02-T06` | `3e57575 [feat] E03-T03: add FieldCacheHints, TOC1..TOC4 styles, and 2-round TOC page convergence` | [T03-feat-field-cache-hints-toc-convergence.md](./active/E03-layout-map-and-sync/T03-feat-field-cache-hints-toc-convergence.md) |
| `E09` | **模板工作室 1:1 双真值对比、可视化划区与固定区字段标注**：`TemplateStudioSessionManager`、智能划区与 `E03` 跳页、保存直达新建 `.od` 与 `L1` 结构化划词改写 | Epic | `PLANNING` | `E08`, `E03` | - | [EPIC.md](./active/E09-template-studio-dual-compare-and-fields/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

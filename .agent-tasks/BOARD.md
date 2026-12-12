# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E11` | **样式工作室重构 Phase 2 — 单正文无损剪辑台与路线 A 净版落盘**：彻底不存源基座（8 MiB / 64 文件预警）、内置脱敏范文、单正文会话拆合/TOC/分节符/`StyleOnly`、`[挂接参考范文]`、Word 副本字段 Diff 与 A 栏点选/页眉页脚标定 | Epic | `TODO` | `E10` | - | [EPIC.md](./active/E11-studio-nle-zoning-and-route-a-persistence/EPIC.md) |
| `E11-T01` | **路线 A 净版落盘与内置脱敏范文**：保存/导出物理裁剪正文样本与剔除区、`8 MiB / 64 文件` 导入与划区提前预警、4 套内置只读官方脱敏标准范文统一剪辑台体验 | `[feat]` | `DONE` | `E10` | `96b6fb8 fix(E11-T01): address review findings on suffix sectPr, builtin leak audit, and stale session reset` | [T01-feat-route-a-net-trim-limits-and-builtin-exemplars.md](./active/E11-studio-nle-zoning-and-route-a-persistence/T01-feat-route-a-net-trim-limits-and-builtin-exemplars.md) |
| `E11-T02` | **单正文无损剪辑、TOC 与分节符语义**：选中与改态分离、段间 `✂` 拆合、TOC 动态转换提醒、`<w:sectPr>` 节界磁吸与保留语义、自然语言不可拆原因、异步重编与 `StyleOnly`（严格单正文槽） | `[feat]` | `DONE` | `E11-T01` | `d90da9f [fix]: enforce interior body exclusion parity, clamp drag bounds, and fix protected sectPr/StyleOnly reset` | [T02-feat-single-body-nle-zoning-toc-and-sections.md](./active/E11-studio-nle-zoning-and-route-a-persistence/T02-feat-single-body-nle-zoning-toc-and-sections.md) |
| `E11-T03` | **`[挂接参考范文]` 重划流与 Word 副本 Diff**：净版重开临时挂接原 Word 保留手调与字段重划边界（保存仍不落盘原稿）；Word/WPS 编辑固定区副本重载三分类字段 Diff 确认 | `[feat]` | `TODO` | `E11-T02` | - | [T03-feat-attach-exemplar-and-word-roundtrip-field-diff.md](./active/E11-studio-nle-zoning-and-route-a-persistence/T03-feat-attach-exemplar-and-word-roundtrip-field-diff.md) |
| `E11-T04` | **A 栏禁选区点位、结构化三态与页眉页脚标定**：A 栏禁用文本选区通过 `odp<n>` 按可确信粒度高亮右侧原文、三态候选/套话流、分节页眉页脚范围明示与 `headerFooterLock`、全局字段清单聚合跳转 | `[feat]` | `TODO` | `E11-T02` | - | [T04-feat-readonly-pdf-targeting-structured-fields-and-hf.md](./active/E11-studio-nle-zoning-and-route-a-persistence/T04-feat-readonly-pdf-targeting-structured-fields-and-hf.md) |
| `E12` | **样式工作室重构 Phase 3 — 多正文区全栈升级**：先立独立 ADR，再升级 ODXML / 13 Agent 工具 / Rust 编译与 Redline 契约，最后开放多正文区划定与主编辑器连续写作/折叠多页固定区体验 | Epic | `PLANNING` | `E11` | - | [EPIC.md](./active/E12-multi-body-regions-fullstack/EPIC.md) |

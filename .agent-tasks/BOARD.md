# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E08` | **`.odtpl` 统一模板模型与全屏模板工作室底座**：退役 `.ods`（56→50）、双 ZIP 预算与严校验、整包 CAS 锁、净化补强、`L4→L2→L1` OOXML 回写与全屏单栏工作台 | Epic | `TODO` | `E04` | - | [EPIC.md](./active/E08-odtpl-and-template-studio-core/EPIC.md) |
| `E08-T01` | 新增 `ADR-0011` 锁定 `.odtpl` 统一模型与工作室边界，补充修订 `ADR-0008` 状态 | `[docs]` | `DONE` | `E04` | `b2722ba docs(adr): add ADR-0011 for unified .odtpl template model and studio` | [T01-docs-adr-0011-odtpl-and-studio.md](./active/E08-odtpl-and-template-studio-core/T01-docs-adr-0011-odtpl-and-studio.md) |
| `E08-T02` | 退役 `.ods` 编解码/迁移与 6 条旧命令（56→50），落地 `.odtpl` 受管校验与源稿/成品双 ZIP 预算 | `[feat]` | `DONE` | `E08-T01` | `38b4797 feat(template): unify frontend template library on .odtpl and sync 50-command SSOT docs` | [T02-feat-odtpl-format-and-retire-ods.md](./active/E08-odtpl-and-template-studio-core/T02-feat-odtpl-format-and-retire-ods.md) |
| `E08-T03` | 按 ID 串行整包 CAS 乐观锁、pin fail-fast、元数据升级嵌入修复、`w:docVars`/`w:vanish` 净化与标题纲要白名单 | `[fix]` | `DONE` | `E08-T02` | `dea3ccd fix(template): add per-id CAS lock, vanish/docVars sanitizer, and heading-only skeleton` | [T03-fix-template-cas-lock-and-sanitizer.md](./active/E08-odtpl-and-template-studio-core/T03-fix-template-cas-lock-and-sanitizer.md) |
| `E08-T04` | `L4→L2→L1` Mode A/B 样式/版心 OOXML 手术回写、原生结构保护与泄露审查/拆分确认 IPC | `[feat]` | `DONE` | `E08-T03` | `4b12d2e feat(template): add L4-L2-L1 OOXML style bake, guards, and leak audit IPC` | [T04-feat-ooxml-style-bake-and-leak-audit.md](./active/E08-odtpl-and-template-studio-core/T04-feat-ooxml-style-bake-and-leak-audit.md) |
| `E08-T05` | 全屏 `TemplateStudioOverlay`（`z-40`）、入口收口、已有模板单栏真值预览、泄露审查 UI 与 Mode B 拆分确认 | `[feat]` | `DONE` | `E08-T04` | `be6b87a [fix] Clear stale truthPdfRef on preview switch to show loading spinner` | [T05-feat-fullscreen-studio-and-single-preview.md](./active/E08-odtpl-and-template-studio-core/T05-feat-fullscreen-studio-and-single-preview.md) |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06`, `E08` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E09` | **模板工作室 1:1 双真值对比、可视化划区与固定区字段标注**：`TemplateStudioSessionManager`、智能划区与 `E03` 跳页、保存直达新建 `.od` 与 `L1` 结构化划词改写 | Epic | `PLANNING` | `E08`, `E03` | - | [EPIC.md](./active/E09-template-studio-dual-compare-and-fields/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

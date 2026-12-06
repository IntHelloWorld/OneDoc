# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E04` | **`.dotx` 模板复用闭环（原生固定区、文档字段、受控升级与 `.doc` 兼容）**：Word 原生固定区、`DOCPROPERTY`、`od-fields`、快照钉死与 `.doc` 隔离转换 | Epic | `TODO` | `E01-T05`, `E02-T06` | - | [EPIC.md](./active/E04-template-reuse-loop/EPIC.md) |
| `E04-T01` | **Word 16.0 & WPS 12.1 重型模板双宿主闭环实测裁决**：字段 A/B、重型样本节/插槽、单 item `customXml`、副本重读与 `.doc` 转换 | `[spike]` | `DONE` | `E01-T05`, `E02-T06` | spike (Word 16.0 & WPS 12.1 实测完成) | [T01-spike-word-wps-template-loop.md](./active/E04-template-reuse-loop/T01-spike-word-wps-template-loop.md) |
| `E04-T02` | **L1 固定区保留净化、单插槽与 `shellHash` v2**：保留 `prefix`/`suffix`、单 `od:body` 插槽、SmartArt/旧域检查、全容器字段扫描与确定性 itemID | `[feat]` | `DONE` | `E04-T01` | `709f937` [feat] preserve L1 fixed zones, single od:body slot, field scan and shellHash v2 | [T02-feat-l1-fixed-zones-and-shell-hash-v2.md](./active/E04-template-reuse-loop/T02-feat-l1-fixed-zones-and-shell-hash-v2.md) |
| `E04-T03` | **单插槽节装配、part 级重映射与 Redline 区域隔离**：节计划、`scan_shell_max_ids` 扩展、交付 `docProps/custom.xml`、字段输出与 `EmissionLedger` 区域归属 | `[feat]` | `DONE` | `E04-T02` | `cd19967` [feat]: slot compiler, field/custom.xml emitter, and Redline 4-zone isolation (E04-T03) | [T03-feat-slot-compiler-and-redline-zones.md](./active/E04-template-reuse-loop/T03-feat-slot-compiler-and-redline-zones.md) |
| `E04-T04` | **`.od` 文档级 `<od-fields>` 闭环与 MVP 前端预览**：`<od-fields>` 双端编解码、撤销/AI/Diff 保护、`DocumentFieldsForm` 与固定区整页/摘要预览 | `[feat]` | `DONE` | `E04-T03` | `12943d1` [feat]: add .od document-level <od-fields> codec, anti-loss lifecycle, and fixed-zone MVP UI | [T04-feat-od-document-fields-and-mvp-ui.md](./active/E04-template-reuse-loop/T04-feat-od-document-fields-and-mvp-ui.md) |
| `E04-T05` | **快照钉死、显式重读升级与单 item 骨架/纯文表片段**：`resolve_native_shell_bytes` 钉死、编辑副本重读差异确认、单 item 骨架/片段、按模板新建/安全另存 | `[feat]` | `TODO` | `E04-T04` | - | [T05-feat-pinned-upgrade-skeleton-and-snippets.md](./active/E04-template-reuse-loop/T05-feat-pinned-upgrade-skeleton-and-snippets.md) |
| `E04-T06` | **历史 `.doc`/`.dot` 魔数分流与隔离转 `.docx` 兼容**：ZIP 头直通、剥除 `Zone.Identifier`、复用 `render_service` 转 `.docx` 并过全量净化 | `[feat]` | `DONE` | `E04-T01` | `c750354` [feat] support legacy .doc/.dot magic routing and isolated conversion | [T06-feat-legacy-doc-import-compat.md](./active/E04-template-reuse-loop/T06-feat-legacy-doc-import-compat.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

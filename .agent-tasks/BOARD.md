# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E09` | **模板工作室 1:1 双真值对比、可视化划区与固定区字段标注**：`TemplateStudioSessionManager`、智能划区与 `E03` 跳页、保存直达新建 `.od` 与 `L1` 结构化划词改写 | Epic | `TODO` | `E08`, `E03` | - | [EPIC.md](./active/E09-template-studio-dual-compare-and-fields/EPIC.md) |
| `E09-T01` | Draft 真值对比引擎、`TemplateStudioSessionManager`（Coalesce-Only）、1:1 双栏画布与慢文档/损耗诊断 | `[feat]` | `DONE` | `E08`, `E03` | `98eeb77 [feat]: add Template Studio draft-truth session manager and 1:1 dual-compare UI (E09-T01)` | [T01-feat-draft-truth-session-and-dual-compare.md](./active/E09-template-studio-dual-compare-and-fields/T01-feat-draft-truth-session-and-dual-compare.md) |
| `E09-T02` | 智能划区、`_GoBack`/`_Hlk*` 一致书签裁剪、`StaleToc` 提示、`E03` 跳页与保存直达新建 `.od` 闭环 | `[feat]` | `DONE` | `E09-T01` | `11d9b52 [fix]: cap StudioZonePickerPanel height and collapse large disabled cut lists (E09-T02)` | [T02-feat-smart-zoning-bookmark-prune-and-create-od.md](./active/E09-template-studio-dual-compare-and-fields/T02-feat-smart-zoning-bookmark-prune-and-create-od.md) |
| `E09-T03` | 纯 XML run 边界与序列解析原语从 `L2 docx_compiler` 下沉至 `L0 common::xml`（零行为变化） | `[refactor]` | `DONE` | `E08`, `E03` | `1e58d4e [refactor]: lower pure XML run primitives to L0 common::xml (E09-T03)` | [T03-refactor-lower-xml-run-primitives-to-common.md](./active/E09-template-studio-dual-compare-and-fields/T03-refactor-lower-xml-run-primitives-to-common.md) |
| `E09-T04` | `L1` 坐标级固定区字段改写器、`mc:AlternateContent` 成对同步与结构化文本划词补标 UI | `[feat]` | `DONE` | `E09-T02`, `E09-T03` | `7471299 [feat] E09-T04: add L1 fixed-zone field rewriter, AlternateContent sync, and structured field UI` | [T04-feat-fixed-zone-field-rewriter-and-structured-ui.md](./active/E09-template-studio-dual-compare-and-fields/T04-feat-fixed-zone-field-rewriter-and-structured-ui.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

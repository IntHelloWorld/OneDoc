# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式、高级 UI、`check:fidelity` 与模板段落样式（按需） | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E12` | **样式工作室重构 Phase 3 — 多正文区全栈升级**：先立独立 ADR，再升级 ODXML / 13 Agent 工具 / Rust 编译与 Redline 契约，最后开放多正文区划定与主编辑器连续写作/折叠多页固定区体验 | Epic | `PLANNING` | `E11` | - | [EPIC.md](./active/E12-multi-body-regions-fullstack/EPIC.md) |
| `E13` | **`样式工作室 08 重做`** · `手动划区与填写项、Word PDF 对照、手动排版、净版模板复用` | Epic | `TODO` | `E11` | - | [EPIC.md](./active/E13-manual-style-studio/EPIC.md) |
| `E13-T01` | `手动起稿，关闭自动识别与认领` | `[feat]` | `TODO` | `E11` | - | [T01](./active/E13-manual-style-studio/T01-feat-manual-intake.md) |
| `E13-T02` | `四区工作台、草稿撤销与切换保护` | `[feat]` | `TODO` | `E13-T01` | - | [T02](./active/E13-manual-style-studio/T02-feat-workbench.md) |
| `E13-T03` | `文档结构与单一连续正文区划分（可跨页）` | `[feat]` | `TODO` | `E13-T02` | - | [T03](./active/E13-manual-style-studio/T03-feat-structure.md) |
| `E13-T04` | `只读范文定位、边界拖动与独立缩放` | `[feat]` | `TODO` | `E13-T03` | - | [T04](./active/E13-manual-style-studio/T04-feat-pdf-selection.md) |
| `E13-T05` | `新建效果、排版样张与手动刷新` | `[feat]` | `TODO` | `E13-T03` | - | [T05](./active/E13-manual-style-studio/T05-feat-pdf-preview.md) |
| `E13-T06` | `填写项草稿、重划与撤销一致性` | `[feat]` | `TODO` | `E13-T03` | - | [T06](./active/E13-manual-style-studio/T06-feat-field-draft.md) |
| `E13-T07` | `右侧划词、表格与页眉页脚填写项` | `[feat]` | `TODO` | `E13-T04`, `E13-T06` | - | [T07](./active/E13-manual-style-studio/T07-feat-field-editor.md) |
| `E13-T08` | `手动全局样式与三种工作方式` | `[feat]` | `TODO` | `E13-T05` | - | [T08](./active/E13-manual-style-studio/T08-feat-style-editor.md) |
| `E13-T09` | `净版保存、重开、创建文档与导出` | `[feat]` | `TODO` | `E13-T07`, `E13-T08` | - | [T09](./active/E13-manual-style-studio/T09-feat-template-delivery.md) |
| `E13-T10` | `手动制模跨层回归` | `[test]` | `TODO` | `E13-T09` | - | [T10](./active/E13-manual-style-studio/T10-test-workflow-regression.md) |

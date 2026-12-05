# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E04` | **`.dotx` 模板复用闭环（插槽、DOCPROPERTY、骨架、自定义角色）**：`prefix`/`suffix`、字段表单、骨架/片段、`Word` 往返与 `<p role="...">` | Epic | `PLANNING` | `E01-T05`, `E02-T06` | - | [EPIC.md](./active/E04-template-reuse-loop/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式（独立）、高级 UI（独立）与 `check:fidelity` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E06` | **Porcelain Azure v2 桌面端 UI 全面焕新**：CSS Token 与品牌 SVG + `44px` 极简顶栏 + 纸面内联 AI Diff Lens + 开放式 `AgentPanel` + 两大弹窗焕新 | Epic | `TODO` | - | - | [EPIC.md](./active/E06-porcelain-azure-ui/EPIC.md) |
| `E06-T01` | 落地 Porcelain Azure v2 CSS Token、纯 SVG 品牌图标（`BrandIcons.tsx`）与 `common/` 通用基础组件 | `[feat]` | `DONE` | - | `ebea5be [feat] add Porcelain Azure v2 design tokens, brand icons, and common primitives` | [T01-feat-design-tokens-and-common.md](./active/E06-porcelain-azure-ui/T01-feat-design-tokens-and-common.md) |
| `E06-T02` | 重构 `44px` 六簇 `TitleBar`、去框化三页签左侧栏（含`重新编号`与柔色格式微标）及画布右下角浮动状态胶囊 | `[feat]` | `DONE` | `E06-T01` | `1e0e30b [feat] refactor 44px TitleBar, borderless sidebar, and floating canvas pill` | [T02-feat-titlebar-sidebar-canvas-chrome.md](./active/E06-porcelain-azure-ui/T02-feat-titlebar-sidebar-canvas-chrome.md) |
| `E06-T03` | 实现纸面悬浮内联 AI Diff Lens 浮窗、开放式无边框 `AgentPanel` 与浮动 `FindReplaceBar` | `[feat]` | `DONE` | `E06-T01`, `E06-T02` | `b6be9fa [feat] add inline AI diff lens, borderless AgentPanel, and floating find bar` | [T03-feat-inline-diff-lens-and-agent-panel.md](./active/E06-porcelain-azure-ui/T03-feat-inline-diff-lens-and-agent-panel.md) |
| `E06-T04` | 焕新 `StyleStudioModal`、`SettingsModal` 及外部 `.docx` / `.pdf` 预览工具栏与对话框 | `[feat]` | `DONE` | `E06-T01`, `E06-T02` | `3de441e [fix] enforce SettingsModal and DocxConvertModal width overrides` | [T04-feat-style-studio-settings-and-docx-chrome.md](./active/E06-porcelain-azure-ui/T04-feat-style-studio-settings-and-docx-chrome.md) |

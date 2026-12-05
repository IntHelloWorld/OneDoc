# E06：Porcelain Azure v2 桌面端 UI 全面焕新（UI Overhaul Track）

- **主任务 ID**：`E06`
- **所属里程碑**：UI Overhaul（Porcelain Azure v2）
- **前置依赖**：无（与 `E01` / `E02` / `E03` / `E04` / `E05` 功能管线正交，动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **设计真源（本地参考）**：Google Stitch Design System `OneDoc Porcelain Azure`（`assets/16192853646275872815`，项目 `17500700662783156022` / 迁移副本 `16738328955673310851`），本地规格落盘于 `.stitch/DESIGN.md`、`.stitch/metadata.json` 与 `.stitch/designs/01..04.html`

---

## 1. 目标与用户价值

以已定稿的 **Porcelain Azure v2（晴空精工）** 设计系统全面替换当前冷灰 Tailwind `zinc` + 靛紫渐变 `<Sparkles>` 的传统模板外观，在严格保留三栏实用骨架与全部业务/渲染契约的前提下，赋予 OneDoc 极净通透、克制专业的 AI 原生桌面排版体验：

1. **去框减负与三层光感秩序**：主面板以纯实色 `#F2F4F7`（瓷灰画布）/ `#FAFBFC`（平贴面板）/ `#FFFFFF`（A4 纸面与浮层）按 `2%–4%` 明度差分区，仅在主分栏边界保留 `rgba(15, 23, 42, 0.06)` 极细分割线，彻底消除聊天气泡与导航条目的生硬线框。
2. **电光钴蓝主 CTA 与专一 AI 光色信号**：彻底淘汰纯黑按钮块（`#0F172A` 仅严格用于文字墨色），主动作按钮统一采用电光钴蓝渐变（`#3B82F6 → #2563EB`）；将 `#2563EB → #38BDF8` 晴空蓝微光边界专一留给 AI 聚焦段落、推理胶囊与输入框。
3. **定制品牌图标与 `1.5px` 线性工艺**：引入折叠文档页蓝天渐变 `OneDoc` 应用徽章与四芒光学棱镜 `OneDoc AI` 徽标，全站统一 `1.5px` 线性图标、柔色文件格式微标与圆形标题取色板。
4. **44px 六簇极简顶栏 + 右下角浮动状态胶囊**：顶栏收拢为 6 组清爽控件（`.docx` / `.pdf` / 条件 `修订红线 .docx` 收拢进 `导出 ▾` 拆分菜单；`重新编号` 移入 `大纲` 头部），以画布右下角 `28px` 浮动状态胶囊替代厚重底部状态条。
5. **纸面内联 AI Diff 浮窗 + 无边框 AI 协作者**：AI 修订在纸面段落右上角悬浮 `接受 ⏎ / 拒绝 Esc / 对比 ↗` 透明白底 Lens 浮窗（配翠绿 `#0E7A5F / #E3F6EF` 插入与绯红 `#C2253A / #FDECEE` 删除），右侧面板采用开放式无边框对话与单行淡蓝推理胶囊。

---

## 2. 子任务依赖图与拆解表

```text
T01 [feat] Design Tokens + Brand SVGs + common/
  └──► T02 [feat] 44px TitleBar + Sidebar + Canvas Corner Pill
         ├──► T03 [feat] Inline AI Diff Lens + AgentPanel + FindReplaceBar
         └──► T04 [feat] Style Studio + Settings + External Docx/Pdf Chrome
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E06-T01` | `[feat]` | 无 | 落地 Porcelain Azure v2 CSS Token、纯 SVG 品牌图标（`BrandIcons.tsx`）与 `common/` 通用基础组件 | [T01-feat-design-tokens-and-common.md](./T01-feat-design-tokens-and-common.md) |
| `E06-T02` | `[feat]` | `E06-T01` | 重构 `44px` 六簇 `TitleBar`、去框化三页签左侧栏（含`重新编号`与柔色格式微标）及画布右下角浮动状态胶囊 | [T02-feat-titlebar-sidebar-canvas-chrome.md](./T02-feat-titlebar-sidebar-canvas-chrome.md) |
| `E06-T03` | `[feat]` | `E06-T01`, `E06-T02` | 实现纸面悬浮内联 AI Diff Lens 浮窗、开放式无边框 `AgentPanel` 与浮动 `FindReplaceBar` | [T03-feat-inline-diff-lens-and-agent-panel.md](./T03-feat-inline-diff-lens-and-agent-panel.md) |
| `E06-T04` | `[feat]` | `E06-T01`, `E06-T02` | 焕新 `StyleStudioModal`、`SettingsModal` 及外部 `.docx` / `.pdf` 预览工具栏与对话框 | [T04-feat-style-studio-settings-and-docx-chrome.md](./T04-feat-style-studio-settings-and-docx-chrome.md) |

---

## 3. 跨边界红线与归档标准

- **零状态与零契约破坏**：本 Epic 严格限定为视觉系统、布局结构与交互表达重构，**禁止修改** Zustand 7-Slice 存储字段与语义、50 个 Tauri IPC 命令契约、Sidecar JSONL RPC、13 个 Agent 工具协议、ODXML / StyleProfile 哈希及 `localStorage` 键名。
- **前端 6 层 DAG 与组件隔离（`npm run check:cycles`）**：
  - `src/components/common/`（含新增 `BrandIcons.tsx`）必须保持 **0 Store 导入、0 业务组件导入**。
  - 严格保留 `SettingsModal`、`StyleStudioModal`、`FindReplaceBar` 的 **Mount-Gated** 门控挂载，`FileTreeRow`、`AgentMessageItem`、`BlockCard`、`BlockContent` 的 `React.memo` 边界，以及 `AgentComposer` / `BlockInlineEditor` 的局部草稿态。
  - 严格遵守 `ModalDialog` 全局嵌套模态栈（`base` / `stacked` / `confirm`），禁止子弹窗私挂 `window.addEventListener("keydown", ...)` 拦截 `Escape`。
- **打印契约保护**：`src/index.css` 中的 `@media print`、`.no-print`、`.onedoc-print-desk`、`.onedoc-print-scale-box`、`.onedoc-print-zoom-wrap`、`.onedoc-print-sheet` DOM 结构与规则严禁破坏。
- **动效克制与无障碍边界**：悬停过渡 `150ms`、浮窗弹出 `200ms`、`2.4s` 微光仅在 AI 流式输出时启用且尊重 `prefers-reduced-motion`；禁止在功能按钮中使用纯黑背景或紫红渐变星星装饰。
- **文档同步**：遵循 `AGENTS.md` Code-to-Doc 表，若新增通用组件（如 `BrandIcons.tsx`）或调整组件拓扑边界，同步更新 `docs/architecture/FRONTEND_AND_STATE.md`。
- **归档退出条件**：`T01`–`T04` 全部经各自 Tier 1 定向桌面验收并合入 `main`（在 `BOARD.md` 标 `DONE`），全仓 `npm run verify` 绿灯，且完成 **Tier 2** 完整 `npm run tauri dev` 全链路录屏 + 4 屏关键无损截图 + 12 步冒烟验收（产物存本地 `.agent-acceptance/<YYYY-MM-DD>-E06/`）后，整目录 `git mv` 归档至 `.agent-tasks/archive/<YYYY-MM>-E06-porcelain-azure-ui/`。

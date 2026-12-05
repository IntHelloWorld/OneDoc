# E06-T03：纸面内联 AI Diff 浮窗、开放式 `AgentPanel` 与浮动查找替换条

- **子任务 ID**：`E06-T03`
- **所属主任务**：[E06-porcelain-azure-ui](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E06-T01`, `E06-T02`
- **预估体量**：~350–480 行 TSX / 测试

---

## 1. 目标与背景

将 AI 交互从传统的“右侧带框日志面板 + 页内硬边框卡片”升级为 **Porcelain Azure v2** 的核心 AI 原生体验（本地参考 `.stitch/designs/01-main-workbench.html` 与 `.stitch/designs/02-split-files-workbench.html`）：在纸面正在修订的段落右上角提供直观悬浮的决策浮窗（Lens），同时将右侧 `AgentPanel` 重塑为去紫、去星星、无边框的开放式流式协作者。

---

## 2. 涉及文件与符号

- `src/components/preview/`（`DiffReviewBlock.tsx`、`BlockCard.tsx`、`PagedPreview.tsx`、`SectionChrome.tsx`）：
  - AI 待审阅段落使用 `1px` 晴空蓝微光边界（`#2563EB → #38BDF8`）+ 克制 `3px` 外晕；
  - 段落右上角悬浮不透明白底 **Inline AI Action Lens**（`接受 ⏎` 钴蓝按钮 + `拒绝 Esc` 轻按钮 + `对比 ↗` 切换），并在文中以翠绿 `#0E7A5F / #E3F6EF` 标示新增、绯红 `#C2253A / #FDECEE` 删除线标示移除；
  - 严格维持 `BlockCard` / `BlockContent` 的 `React.memo` 隔离与 `BlockInlineEditor` 局部草稿态，以及 `.onedoc-print-sheet` 结构。
- `src/components/FindReplaceBar.tsx`：
  - 改造成 Screen 2 右上角轻巧悬浮气泡条（`查找 / 命中计数 / 大小写 / 替换 / 全部替换`），保留 Mount-Gated 门控订阅与无边框克制质感。
- `src/components/agent/`（`AgentPanel.tsx`、`AgentHeader.tsx`、`AgentMessageList.tsx`、`AgentMessageItem.tsx`、`PendingDiffStrip.tsx`、`AgentComposer.tsx`、`SessionHistoryPopover.tsx`）：
  - 全面移除 `<Sparkles>` 与旧靛紫渐变，使用 `OneDocAiPrismIcon`；
  - 历史与流式消息区改为**无边框开放排版**（用户消息用柔和 `#EEF1F5` 无边框圆角气泡，AI 回复以干净纯排版文本紧随棱镜徽标，工具调用/思考过程折叠为 `24px` 高淡蓝单行推理胶囊）；
  - `PendingDiffStrip` 收拢为清晰的修订摘要列表（含 `§` 定位跳转、`全部拒绝` 与钴蓝 `全部接受`）；
  - `AgentComposer` 升级为带晴空蓝聚焦细边（流式期间带克制 `2.4s` 微光流转）的抬升白底输入卡片，保留 `@` 引用标签与局部 `input` 状态，发送按钮改为钴蓝 `↑`。
- `src/components/**/__tests__/`：
  - 更新或新增针对 `DiffReviewBlock` / `AgentPanel` / `FindReplaceBar` 交互与无回归行为的 Vitest 单测。

---

## 3. 详细技术规格

1. **流式渲染零卡顿**：确保 `AgentMessageList` / `AgentMessageItem` 的 `memo` 化与 `AgentComposer` 局部状态完全保留，流式 token 输出时仅重绘尾部活动消息。
2. **快捷键不冲突**：纸面 Lens 展示的 `⏎` / `Esc` 提示在绑定快捷键时需避开文本编辑态与 `ModalDialog` 模态栈（仅在非编辑且无上层弹窗时响应，或以明确聚焦范围触发）。

---

## 4. 红线与同步要求

- 不得破坏 `PagedPreview` 的印刷类层级（`.onedoc-print-*`）与 `SectionSheetChrome` 纸张测量逻辑。
- `AgentPanel` 仅通过既有 `lib/agent` 与 store actions 交互，不引入反向 DAG 违规。

---

## 5. 验收标准与验证命令

- [x] 纸面 AI 修订段落呈现晴空蓝细边 + 悬浮 Lens + 翠绿/绯红 Diff；`AgentPanel` 与 `FindReplaceBar` 全面去框去紫。
- [x] 运行 `npm run verify` 全绿。
- [x] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 定向验收（覆盖 Diff 接受/拒绝/对比切换、流式回复折叠工具胶囊、分屏态查找替换条交互），截图存 `.agent-acceptance/<YYYY-MM-DD>-E06-T03/`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (b6be9fa)`
- **Claimed At**：`2026-12-06T01:59:45+08:00`
- **Branch / Base SHA / Worktree**：`main` (`b6be9fa` from `e158486`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）+ Tier 1 WebView2 CDP（PASS，证据存 `.agent-acceptance/2026-12-06-E06-T03/`）
- **Blocker**：无
- **Next First Action**：`E06-T03` 已落地 `main`；待同波次 `E06-T04` 修复重审并合入 `main` 后启动 `E06` Tier 2 全链路验收与归档。
- **Decisions**：纸面直接托管内联审阅浮窗与翠绿/绯红 Diff，右侧 AI 面板保持轻量修订摘要与开放式对话流。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E06-porcelain-azure-ui` 展开）。
- `2026-12-06`：完成纸面内联 AI Diff Lens（晴空蓝发光细边、右上角白底悬浮 `接受 ⏎ / 拒绝 Esc / 对比 ↗` 浮窗、翠绿/绯红行内标记及编辑态/模态栈安全按键门控）、开放式无边框 `AgentPanel`（`OneDocAiPrismIcon`、`#EEF1F5` 气泡、`24px` 淡蓝推理胶囊、精简 `PendingDiffStrip` 与 `AgentComposer` 流光输入卡）及浮动右上角 `FindReplaceBar` 并落地 `main`（`b6be9fa [feat] add inline AI diff lens, borderless AgentPanel, and floating find bar`）。`npm run verify` 全绿（34 Vitest 文件 / 236 测试、33 Sidecar + RPC smoke、53 集成测试、179 模块 `check:cycles` 0 环/0 违规、144 Rust 单元 + 16 契约套件、clippy 0 警告、`check:docs` `INV-1`–`INV-8` 全通）；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（`1440x900`）全部通过、0 JS/React/IPC 错误，证据存 `.agent-acceptance/2026-12-06-E06-T03/`。

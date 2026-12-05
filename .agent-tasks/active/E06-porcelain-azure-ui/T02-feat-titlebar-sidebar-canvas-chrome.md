# E06-T02：44px 六簇 `TitleBar`、去框化左侧栏与画布右下角浮动状态胶囊

- **子任务 ID**：`E06-T02`
- **所属主任务**：[E06-porcelain-azure-ui](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E06-T01`
- **预估体量**：~350–480 行 TSX / 测试

---

## 1. 目标与背景

按 Stitch 定稿 Screen 1 / Screen 2（本地参考 `.stitch/designs/01-main-workbench.html` 与 `.stitch/designs/02-split-files-workbench.html`）重构 OneDoc 主工作台外壳：大幅瘦身顶栏、去掉侧栏硬线框、将`重新编号`归位至`大纲`面板头部，并用画布右下角 `28px` 浮动状态胶囊取代厚重的底部状态条。

---

## 2. 涉及文件与符号

- `src/App.tsx`：
  - 将根容器背景切换为 Porcelain Canvas（`#F2F4F7` / `var(--surface-canvas)`）与 `#0F172A` 文本墨色，保持瘦外壳定位与现有挂载点不变。
- `src/components/titlebar/TitleBar.tsx`（及按需抽离纯展示子菜单如 `ExportMenuPopover` 保持单文件 `150–480L`）：
  - **44px 单行 6 簇结构**：
    1. 左侧：`OneDocBrandLogo` + `工作区 › 当前文件名`（带极简未保存状态点，点击可切换工作区）；
    2. 紧邻：`撤销 ↶` / `重做 ↷` 轻量化 `1.5px` ghost 图标按钮；
    3. 居中：4 态分段视图切换器（`编辑 | 页面 | 分屏 | 源码`，外部只读文档自动收敛）；
    4. 搜索触发胶囊（`搜索 Ctrl+F`）；
    5. 统一样式徽章（`模板名 · N 项微调`，替代原本分开的 `<select>` + 独立微调丸 + `样式工作室`按钮，点击直开 Style Studio）；
    6. 右侧：静默保存态提示（未改淡文字 / 脏态显描边`保存`）+ 唯一电光钴蓝拆分主 CTA **`导出 ▾`**（主点击默认导出 `.docx`，下拉收拢 `导出 .docx` / `导出 PDF` / 条件出现的 `导出修订红线 (.docx)`）+ AI 面板开关与 `⋯`（含设置与自动保存开关）。
- `src/components/sidebar/`（`FileTreeSidebar.tsx`、`FileTreeRow.tsx`、`CollapsedSidebarRail.tsx`、`OutlinePanel.tsx`、`LintPanel.tsx`）：
  - `文件 / 大纲 / 合规` 页签去边框并带上精致 `1.5px` 线性图标及合规计数微标；
  - 将条件显示的`重新编号`按钮（`isRichSemanticDoc && !activeStyle.numbering.enabled`）优雅移入 `OutlinePanel` 头部；
  - 统一工作区工具图标与柔色格式微标（`.od` 浅蓝、`.docx` 石板、`.pdf` 柔粉、`.md` 中性），保持 `FileTreeRow` 的 `React.memo` 纯 props 边界不退化。
- `src/components/canvas/DocumentCanvas.tsx` & `CanvasBanners.tsx`：
  - 移除占屏底部整行状态栏，在居中画布右下角新增 `28px` 半透明浮窗胶囊（例如 `A4 · 100% · 3/12页 · 已保存`，不遮挡打印流 `.no-print`）。
  - 统一 `CanvasBanners` 提示条视觉语言；严禁改动 `.onedoc-print-*` DOM 层级。
- `src/components/**/__tests__/`：
  - 更新或新增覆盖 `TitleBar`（含 `导出 ▾` 拆分菜单与条件红线导出）、`OutlinePanel`（含`重新编号`）、`FileTreeSidebar` 与画布状态胶囊的 Vitest 组件测试。

---

## 3. 详细技术规格

1. **全功能零删减**：现有 `TitleBar.tsx` 中的所有功能（切换工作区、快速/精细样式切换、4 视图切换、撤销/重做、查找、重排编号、合规定检、自动保存开关/暂停异常提示、手动保存、导出 `.docx`/`.pdf`/红线 `.docx`、打开设置、折叠侧栏与切换 AI 面板）**必须全部保留清晰可发现的鼠标入口**。
2. **响应式兼容**：在 `1280px` / `1440px` 等常见 Windows 笔记本宽度下，44px 顶栏保持单行不折行、不重叠截断。
3. **模块尺寸**：若 `TitleBar.tsx` 拆出拆分菜单弹窗控件，控制在 `150–480` 行合理区间，避免 <80 行过度碎片化。

---

## 4. 红线与同步要求

- 严禁修改任何 Store Slice 接口或 `useGlobalShortcuts` 快捷键绑定。
- 不得让 `FileTreeRow` 新增直接 Store 订阅（维持父传 props + `memo`）。

---

## 5. 验收标准与验证命令

- [x] `TitleBar` 收敛为 44px 单行 6 簇结构，钴蓝 `导出 ▾` 拆分菜单与旧功能 100% 可用。
- [x] `OutlinePanel` 头部显示`重新编号`，画布右下角显示浮动状态胶囊且打印视图中自动隐藏（`.no-print`）。
- [x] 运行 `npm run verify` 全绿。
- [x] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 定向验收（核查 `1440px` 与 `1280px` 窄屏顶栏、大纲切换、文件树 `@引用` 与导出菜单交互），截图存 `.agent-acceptance/<YYYY-MM-DD>-E06-T02/`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (1e0e30b)`
- **Claimed At**：`2026-12-06T01:32:25+08:00`
- **Branch / Base SHA / Worktree**：`main` (`1e0e30b` from `c587ce3`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）+ Tier 1 WebView2 CDP（PASS，证据存 `.agent-acceptance/2026-12-06-E06-T02/`）
- **Blocker**：无
- **Next First Action**：`E06-T02` 已落地 `main`，下游并行任务 `E06-T03` 与 `E06-T04` 依赖已全部解除。
- **Decisions**：`重新编号`归入 `OutlinePanel` 头部；`导出 .docx` / `导出 PDF` / `修订红线 .docx` 合并进顶部钴蓝拆分菜单 `导出 ▾`。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E06-porcelain-azure-ui` 展开）。
- `2026-12-06`：完成 44px 六簇 `TitleBar` + `TitleBarPopovers`、去框化左侧栏（`重新编号`移入 `OutlinePanel` 头部、柔色格式微标）与 `DocumentCanvas` 右下角 28px 浮动状态胶囊（`.no-print`）改造并落地 `main`（`1e0e30b [feat] refactor 44px TitleBar, borderless sidebar, and floating canvas pill`）。`npm run verify` 全绿（32 Vitest 文件 / 229 测试、33 Sidecar + RPC smoke、53 集成测试、179 模块 `check:cycles` 0 环/0 违规、144 Rust 单元 + 16 契约套件、clippy 0 警告、`check:docs` `INV-1`–`INV-8` 全通）；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（`1440x900` 与 `1280x800` 窄屏单行顶栏、拆分导出菜单、大纲重新编号、AI 面板折叠与 0 JS 异常）全部通过，证据存 `.agent-acceptance/2026-12-06-E06-T02/`。

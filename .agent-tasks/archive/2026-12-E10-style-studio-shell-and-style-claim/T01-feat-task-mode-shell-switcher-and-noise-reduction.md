# E10-T01：`[feat]` 任务分态工作台、顶栏模板切换器、零开关 A|B 与做法 1 纯净 B 画布

- **子任务 ID**：`E10-T01`
- **所属主任务**：[E10-style-studio-shell-and-style-claim](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E09`

---

## 1. 目标与背景

将样式工作室从「常驻左栏 + 顶部同步/配页噪音控件 + 6 Tab 弹窗壳」重构为以任务意图驱动的极简工作台底座：清晰区分编辑对象（`当前文档` vs `模板库 / <模板名>`）、撤除常驻左侧模板栏与工作室「初始与常用内容」Tab、移除所有显式同步/配页/锚点/快速预览下拉控件，并落位 **做法 1（100% 纯净 B 画布 + 画布外静态按需剔除提示）** 与零中圆点（`·`）的清爽 UI 文案规范。

---

## 2. 涉及文件与符号

- `src/components/style-studio/TemplateStudioOverlay.tsx` & `TemplateStudioTopBar.tsx`：按 `from_exemplar` / `attach_exemplar` / `browse_builtin` / `edit_saved_template` / `tune_active_doc` 分态驱动默认画布与主 CTA；`< 1280px` 自动降级 `A / B` 单栏切换
- `src/components/style-studio/TemplateSwitcherPopover.tsx` & `TemplateLibraryManagerModal.tsx`（新建）：顶栏可搜索模板切换器（带当前对象标识与未保存草稿保护）、模板重命名/删除/复制/升级 diff 收口进「模板库管理」弹窗，移除 `StyleTemplateSidebar.tsx`
- `src/components/style-studio/TemplateContentTab.tsx`（移除或拆清残留）：撤掉工作室内的「初始与常用内容」Tab，保留主编辑器现有「插入」入口（无片段时静默隐藏）与旧 `.odtpl` 读取兼容；将新建可选 `H1–H4` 标题骨架（Heading-only）收敛至极简轻量配置并严禁混入纯预览样板
- `src/components/style-studio/StudioDualComparePane.tsx`、`useStudioDualCompare.ts`、`src/lib/pdf/dualCompareSync.ts`：删除 `正文解绑` / `手动配页` / `锚点联动` / `局部快速预览` 下拉及同步滚动开关；落地独立自由滚动 + 一次定位 + 右下角 `[对齐到当前片段]` + 视口邻近页优先渲染与 `正在更新` 轻量态；实现 B 画布**做法 1**（纸面/页缝零 DOM 叠加层，仅当点选已剔除片段时在 B 画布外顶部静态显示剔除提示）
- `src/components/style-studio/useStyleStudioDraft.ts` & `studioDraftInit.ts`：`tune_active_doc` 支持当前 `.od` 阅读位置真值单栏预览（绝不展示内置范文）、`[对比修改前]` 双栏快照对照及 `[转入编辑模板母版]` 跳转，主操作为 `仅应用到本文档`
- `src/components/style-studio/__tests__/{styleStudioUi.test.tsx,studioDualCompare.test.tsx}`
- `docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **三种进入意图默认状态与顶栏契约**：
   - `from_exemplar` / `attach_exemplar` / `browse_builtin`：默认 `A | B` 常驻双栏（`< 1280px` 降级 `A / B` 切换），主按钮为 `保存为新模板` / `另存为我的模板`。
   - `edit_saved_template`（再次打开已保存净版模板且未挂接范文）：默认单栏展示 B 栏实时预览，顶栏提供 `[挂接参考范文]` 触发按钮（真实挂接逻辑在 `E11-T03` 完善，此处预留清晰状态契约），主按钮为 `保存模板`。
   - `tune_active_doc`：单栏渲染**当前 `.od` 当前阅读位置真值预览**（绝不展示内置范文），顶栏/工具条提供 `[对比修改前]`（展开同一 `.od` 快照双栏对比）与 `[转入编辑模板母版]`，主按钮为 `仅应用到本文档`。
   - 顶栏对象标识统一采用 `模板库 / <模板名>` 或 `当前文档` 形式；工作室新增/重构文案严格禁用 `·` 中圆点及「所见即所得」「净版输出」等冗余词。
2. **零开关联动与视口邻近页渲染调度**：
   - 废除所有同步滚动开关及 `正文解绑 / 手动配页 / 锚点联动 / 局部快速预览` 显式控件；A/B 各自独立自由滚动，点击 B 栏对应片段触发一次定位并可在滚开后点 `[对齐到当前片段]` 找回。
   - 局部快速预览下拉改为引擎自动按视口邻近页优先调度，异步重编期间 B 栏保留上一帧并显示轻量 `正在更新` 提示。
3. **纯净 B 画布（做法 1）**：
   - B 栏 PDF 页面与页缝之间禁止插入任何 DOM 徽章或警示条；日常滚动 B 栏顶部保持完全安静。
   - 仅当用户在结构区或 A 栏主动点击已剔除片段时，B 栏不跳页，仅在画布外顶部静态显示：`「<片段名>（原第 X–Y 页）」已剔除，不会进入模板`。
4. **语义正交拆分与减噪清理**：
   - 彻底移除常驻左侧模板栏 `StyleTemplateSidebar.tsx` 与工作室 Tab `TemplateContentTab.tsx`，确保全仓无死引用（`npm run check:cycles` 与 `check:file-size` 零违规）。

---

## 4. 验收标准与验证命令

- [ ] 前端测试通过：覆盖 3 种进入意图默认态、`tune_active_doc` 不展示内置范文与 `[对比修改前]` 快照切换、顶栏模板切换器草稿守卫、移除 4 项冗余控件与零同步开关、做法 1 静态剔除提示仅在点击剔除段时出现且不向 B 栏 PDF 注入 DOM。
- [ ] `npm run verify`（含 `typecheck`、`test:fe`、`check:cycles`、`check:file-size <= 800L`、`vite build`、`cargo test`、`check:docs`）全绿。
- [ ] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验三种进入意图视图、`< 1280px` 自动降级切换、顶栏模板切换与管理弹窗、做法 1 静态剔除提示、零 console/IPC 错误），产物存于 `.agent-acceptance/<YYYY-MM-DD>-E10-T01/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `4b876de` (+ Tier 1 follow-up fix `0bd00ed`) / `e:/Projects/OneDoc`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` + Tier 1 live WebView2 CDP acceptance (`2026-12-11`)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E10` Wave 2 (`E10-T02` + `E10-T05`).
- **Decisions**：工作室内一律禁用 `·` 中圆点，严格执行做法 1（画布外顶部静态按需剔除提示）；在 `E12` 前不暴露任何伪第二正文区入口。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E10-T01` 规格。
- `2026-12-11`：完成 `E10-T01` 开发、独立 `reviewer` 审校与问题修复，以 `--ff-only` 落地 `main`（`4b876de` + Tier 1 发现的零中圆点残留修复 `0bd00ed`）。全栈 `npm run verify` 全绿；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（5 大场景覆盖 `tune_active_doc` 单栏与 `[对比修改前]`、顶栏切换器与管理弹窗、`from_exemplar` 零开关双栏、`1180x860` 单栏降级、做法 1 画布外静态剔除提示、`edit_saved_template` 单栏 B 与零 UI chrome `·` 校验，console/page/network `0/0/0`，完整截图与 `results.json` 报告见 `.agent-acceptance/2026-12-11-E10-T01/report.md`）全部通过。

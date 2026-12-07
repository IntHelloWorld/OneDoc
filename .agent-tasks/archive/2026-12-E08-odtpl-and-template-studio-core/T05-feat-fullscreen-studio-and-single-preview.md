# E08-T05：`[feat]` 全屏 `TemplateStudioOverlay`、入口收口与单栏真值预览

- **子任务 ID**：`E08-T05`
- **所属主任务**：[E08-odtpl-and-template-studio-core](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E08-T04`

---

## 1. 目标与背景

将原受限于 `max-w-6xl / 88vh` 弹窗与假 HTML 样张的 `StyleStudioModal` 升级为 100% 全屏模板工作室工作台（`TemplateStudioOverlay`），收口分散在顶栏/侧边栏/外部预览栏的模板入口（同时严格保持正文转 `.od` 独立），用单栏真值 PDF 预览（带三档引擎降级）取代旧 `StyleSpecimenPreview`，并接入保存前泄露审查与 Mode B 拆分确认流，为下一阶段 `E03` 与 `E09` 双栏对比奠定前端基座。

---

## 2. 涉及文件与符号

- `src/store/slices/{uiSlice.ts,styleSlice.ts}` & `src/store/services/{styleLibraryService.ts,templateEditService.ts}`（新增独立工作室会话状态与打开上下文 `create_from_word` / `edit_library` / `tune_active_doc`）
- `src/hooks/useGlobalShortcuts.ts` & `src/components/canvas/useLiveOdTruthRender.ts` & `src/components/common/ModalDialog.tsx`（快捷键短路、后台渲染挂起、层级协同）
- `src/components/style-studio/`（新增全屏 `TemplateStudioOverlay` 及其模块化子组件、单栏真值预览视图、保存前泄露审查弹窗/抽屉、Mode B 拆分确认弹窗；退场旧 `StyleStudioModal` / `StyleSpecimenPreview` HTML 假样张）
- `src/components/titlebar/TitleBar.tsx`、`src/components/sidebar/FileTreeSidebar.tsx`、`src/components/docx/{DocxPreviewPane.tsx,DocxPreviewChrome.tsx,DocxConvertModal.tsx,StyleRoleMappingModal.tsx}`（入口统一至「制作模板」与工作台内建角色映射；`DocxConvertModal` + `StyleRoleMappingModal(mode="convert")` 保持独立转换职责）
- `docs/architecture/FRONTEND_AND_STATE.md`（更新视口级工作室与状态规范）

---

## 3. 详细技术规格

1. **视口级 `TemplateStudioOverlay` 与资源隔离**：
   - 按需挂载于视口级 `z-40`（**不进入 `ModalDialog` 全局栈**，始终低于内部弹出的 `ModalDialog` `z-50/55/60` 子弹窗如 `TemplateUpgradeDiffModal`、`DotxDoubleNumberingDialog`、`UnsavedChangesModal`、泄露审查确认）；
   - 打开期间短路 `useGlobalShortcuts`（杜绝 `Ctrl+S` 穿透保存底层主文档），同时挂起底层工作区 `useLiveOdTruthRender` 并取消孤立后台渲染任务；
   - **禁止 `Esc` 直接退出工作室**（栈非空时 `Esc` 仅关闭顶层子弹窗或右栏抽屉）；退出唯一入口为左上角「返回工作区」，存在未保存草稿时走 `UnsavedChangesModal` 确认；
   - 工作台采用独立草稿会话状态，绝不污染当前主文档、历史撤销栈与自动保存定时器；
   - **1280–1440px 响应式布局**：支持左栏模板库折叠（窄屏默认收起）与右栏配置检查器收窄/抽屉化，保证中间真值画布充足阅读宽度；单文件严格 `<= 800` 物理行，通过 `npm run check:cycles` 零违规。
2. **入口统一与转换边界保护**：
   - 顶栏模板管理、侧边栏导入入口与外部 `.doc`/`.docx` 预览栏原「提取样式」按钮全部统一收口为「制作模板」，直接打开全屏工作室；
   - 保留 `DocxConvertModal` + `StyleRoleMappingModal(mode="convert")` 独立承担「保留完整正文转为 `.od`」（复用公共角色映射表单子组件，但绝不共享提交动作，且无 `.ods` 选项）。
3. **单栏真值预览与多上下文保存闭环**：
   - 使用 `render_service` + `PdfJsSurface` 渲染库模板（含内置虚拟合成壳与已有 `.odtpl`）的单栏真值 PDF，支持 Word/WPS 真值 → LibreOffice（明标非 Word 真值/近似）→ HTML 近似三档降级提示；
   - 提供「固定区 + 真实初始大纲 ↔ 带水印合成样张（绝不写入模板）」一键切换（`U1` 默认选项 A：有固定区或大纲时优先展示真实内容，纯样式空大纲时自动切样张；可随用户指令调整默认布尔值）；
   - 接入 `T04` 泄露审查 UI（支持点击编辑/删改或泛化章节标题，逐项确认固定区字面文本/图片/自定义属性）与分场景 CTA（编辑已有库模板主 CTA「保存模板」；从当前 `.od` 打开 Mode B 主 CTA「应用到当前文档」，结构性修改禁用「仅应用到当前文档」并引导到拆分确认页独立勾选「更新模板库」与「同时升级当前文档」）。

---

## 4. 验收标准与验证命令

- [x] 新增/更新 Vitest 组件与 store 测试覆盖：
  - 工作室激活时 `Ctrl+S` 不触发底层文档保存、`Esc` 在无子弹窗时不退出工作室、脏草稿点「返回工作区」弹确认；
  - `TitleBar` / 侧边栏 / `DocxPreviewChrome` 入口正确打开全屏工作室且 `DocxConvertModal` 转换链路保持独立可用；
  - Mode B 拆分确认页与单栏真值预览三档降级状态切换渲染正确；
  - 全仓 `npm run verify`（含 `check:cycles`、`check:file-size`、`INV-1`–`INV-8`）全绿。
- [x] **Tier 1 + `E08` Tier 2 桌面实机验收**（证据存于 `.agent-acceptance/2026-12-07-E08/report.md`）：
  - 1280×720 与 1440×900 视口布局无重叠挤压、零 console/IPC 错误；
  - Mode A 修改样式/版心保存后重新打开及导出 Word 编辑副本在 Word/WPS 中排版一致；
  - 历史 `.od` 文档（含无壳与内嵌 `template.dotx`）打开编辑导出无回归；生成完整录屏与关键 PNG 截图后方可准备归档 `E08`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`antigravity / DONE (landed on main: b1283ab, be6b87a)`
- **Claimed At**：`2026-12-07T14:09:59+08:00` (Completed `2026-12-07T15:34:00+08:00`)
- **Branch / Base SHA / Worktree**：`main` @ `be6b87a` (landed from `task/E08-T05-fullscreen-studio-ui` `b1283ab` + spinner fix `be6b87a`)
- **Modified / Uncommitted**：None (clean after `chore(tasks)` commit)
- **Last Green Command**：`npm run verify` (`be6b87a`, 319 FE + 33 Sidecar + 53 Integration + 204 Rust + `INV-1`–`INV-8` all PASS) + Tier 2 CDP (`TIER2_CDP_PASS`, 0 errors) + Word `16.0` / WPS `12.0` COM audit
- **Blocker**：None
- **Next First Action**：Archive Epic `E08` (`E08-T01`..`E08-T05` all `DONE`).
- **Decisions**：本阶段聚焦单栏已有模板预览与全屏骨架/入口收口；双栏草稿对照、智能划区与保存直达新建 `.od` 延后至 `E03` 完成后的 `E09`。

## 6. 进度日志（追加写）

- `2026-12-07`：根据多模型架构评审终稿拆建任务规格。
- `2026-12-07`：Swarm（`@t05-author` / `@t05-reviewer`）完成全屏 `TemplateStudioOverlay`、入口统一、单栏真值预览与 U1 样张切换、泄露审查弹窗与 Mode B 拆分确认，合入 `main`（`b1283ab`）；实机走查发现 U1 切换未同步重置 `truthPdfRef.current` 导致加载态不显，补丁回归提交为 `be6b87a`；完成 `npm run verify` 全绿、WebView2 CDP Tier 2 实机走查（1280×720/1440×900 布局、热键与脏退出隔离、Mode A/B 回写防丢、历史 `.od` 回归、9 张无损截图及 `walkthrough.webm` 录屏、0 控制台错误）与 Microsoft Word `16.0` / WPS `12.0` COM 真值核验（证据见本地 `.agent-acceptance/2026-12-07-E08/report.md`）。

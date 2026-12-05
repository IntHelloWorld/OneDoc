# E06-T04：`Style Studio`、`Settings` 两大重型弹窗与外部 `.docx`/`.pdf` 工具栏焕新

- **子任务 ID**：`E06-T04`
- **所属主任务**：[E06-porcelain-azure-ui](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E06-T01`, `E06-T02`
- **预估体量**：~350–480 行 TSX / 测试

---

## 1. 目标与背景

完成全应用最后一环视觉收口：按 Stitch 定稿 Screen 3 与 Screen 4（本地参考 `.stitch/designs/03-style-studio-modal.html` 与 `.stitch/designs/04-settings-modal.html`）全面重构样式工作室（`StyleStudioModal`）、AI 设置中心（`SettingsModal`）以及外部只读预览/转换对话框的视觉层级、圆形取色板、厂商微图标与电光钴蓝主按钮。

---

## 2. 涉及文件与符号

- `src/components/style-studio/`（`StyleStudioModal.tsx`、`StyleStudioHeader.tsx`、`StyleTemplateSidebar.tsx`、`TypographyTab.tsx`、`PageAndHeaderTab.tsx`、`NumberingAndTableTab.tsx`、`StyleSpecimenPreview.tsx`、`HeadingMigrationDialog.tsx`、`DotxDoubleNumberingDialog.tsx`）：
  - 弹窗头部图标改为柔蓝 `#EFF6FF` 圆角徽章内嵌 `1.5px` 线性层级图标；
  - 左侧模板库去边框分组呈现（`内置模板` / `自定义模板 (.ods)` / `Word 原生母版 (.dotx)` 含线性锁图标）；
  - 中间检查器统一 `8px` 控件圆角与充足下拉箭头留白（如字号展示），`H1 / H2 / H3` 取色按钮升级为带白色内环的**圆形色板**，底栏主操作 `应用到当前文档` 改用钴蓝 CTA。
- `src/components/settings/`（`SettingsModal.tsx`、`SettingsNavRail.tsx`、`OAuthProvidersTab.tsx`、`ApiKeyProvidersTab.tsx`、`CustomEndpointTab.tsx`、`AuthFlowBanner.tsx`、`InferenceControls.tsx`）：
  - 左侧导航栏头部使用 `OneDocAiPrismIcon` 柔蓝徽章、三选一接入方式统一 `1.5px` 线性图标、底部固定当前激活配置与`测试当前连接`卡片；
  - 右侧厂商选择卡片（OAuth 与 API Key）配备精致极简几何厂商微图标与选中态晴空蓝聚焦框；推理思考深度采用清晰 4 档分段控制器；底部安全提示采用符合 OneDoc 真实本地配置的准确措辞；主按钮 `保存并启用此通道` 改为钴蓝 CTA。
- `src/components/docx/`（`DocxPreviewChrome.tsx`、`DocxConvertModal.tsx`、`StyleRoleMappingModal.tsx`、`RenderEngineSelector.tsx`、`OpenInExternalAppMenu.tsx`）、`src/components/canvas/LiveOdDocxChrome.tsx` 及 `src/components/UnsavedChangesModal.tsx`：
  - 对齐 Porcelain Azure v2 工具条按钮、下拉菜单、警示色阶与钴蓝主确认按钮。
- `src/components/**/__tests__/`：
  - 更新或新增覆盖 `StyleStudioModal`、`SettingsModal` 及嵌套 `ModalDialog` 交互的 Vitest 单测。

---

## 3. 详细技术规格

1. **Mount-Gated 与嵌套栈零破坏**：`StyleStudioModal` 与 `SettingsModal` 外层继续仅订阅单一开关布尔值；`StyleRoleMappingModal`（`stacked`）、`HeadingMigrationDialog`（`confirm`）、`DotxDoubleNumberingDialog`（`confirm`）、`UnsavedChangesModal`（`confirm`）严格使用 `ModalDialog` 的 `layer` 机制。
2. **文案真实性**：`SettingsModal` 底部安全说明须准确反映 OneDoc 本机存储机制，不得虚构未实现的加密算法名词。

---

## 4. 红线与同步要求

- 严禁改动三通道鉴权逻辑、OAuth 流程状态机、`StyleProfile` 草稿合并与 RFC 6901 覆盖算法。
- 若因新增或调整通用子组件/弹窗边界影响组件列表，同步核对 `docs/architecture/FRONTEND_AND_STATE.md`。

---

## 5. 验收标准与验证命令

- [ ] `StyleStudioModal`、`SettingsModal` 及外部 `.docx`/`.pdf` Chrome 全面对齐 Porcelain Azure v2（无纯黑主按钮、无 `<Sparkles>`、无旧紫蓝渐变）。
- [ ] 运行 `npm run verify` 全绿。
- [ ] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 定向验收（验证样式工作室预览与保存、设置弹窗三通道切换与测试连接、嵌套 `StyleRoleMappingModal` 与 `Escape` 逐层关闭行为），截图存 `.agent-acceptance/<YYYY-MM-DD>-E06-T04/`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`swarm:t04-modals`（Coordinator `bffaf1d3`）
- **Claimed At**：`2026-12-06T01:35:00+08:00`
- **Branch / Base SHA / Worktree**：`task/e06-t04-modals-and-docx-chrome` / `e158486` / `swarm share`
- **Modified / Uncommitted**：主仓库仅挂起看板认领状态；业务代码在 `t04-modals` share worktree 并行实施中
- **Last Green Command**：`npm run verify` on `main` (`e158486`)
- **Blocker**：-
- **Next First Action**：`t04-modals` 完成 `StyleStudioModal`、`SettingsModal` 与外部 `.docx`/`.pdf` 工具栏/弹窗焕新及测试后，交 `verifier` 执行全量 `npm run verify` 与 Tier 1 CDP 验收。
- **Decisions**：`T04` 可与 `T03` 在各自独立 worktree 并行推进，互不修改同一文件；合并 `T04` 后即可安排 `E06` 的 Tier 2 全链路视觉验收与归档。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E06-porcelain-azure-ui` 展开）。

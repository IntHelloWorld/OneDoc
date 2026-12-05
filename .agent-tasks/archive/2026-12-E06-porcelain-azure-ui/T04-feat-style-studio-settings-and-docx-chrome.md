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

- [x] `StyleStudioModal`、`SettingsModal` 及外部 `.docx`/`.pdf` Chrome 全面对齐 Porcelain Azure v2（无纯黑主按钮、无 `<Sparkles>`、无旧紫蓝渐变）。
- [x] 运行 `npm run verify` 全绿。
- [x] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 定向验收（验证样式工作室预览与保存、设置弹窗三通道切换与测试连接、嵌套 `StyleRoleMappingModal` 与 `Escape` 逐层关闭行为），截图存 `.agent-acceptance/<YYYY-MM-DD>-E06-T04/`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (3de441e)`
- **Claimed At**：`2026-12-06T02:09:20+08:00`
- **Branch / Base SHA / Worktree**：`main` (`3de441e` from `2c1487e`, `0992ca2` + `3de441e`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）+ Tier 1 CDP（PASS，`.agent-acceptance/2026-12-06-E06-T04/`）+ Tier 2 CDP（PASS，`.agent-acceptance/2026-12-06-E06/`）
- **Blocker**：无
- **Next First Action**：`E06` 已完成 Tier 2 验收并归档至 `.agent-tasks/archive/2026-12-E06-porcelain-azure-ui/`。
- **Decisions**：`T04` 可与 `T03` 在各自独立 worktree 并行推进，互不修改同一文件；合并 `T04` 后即可安排 `E06` 的 Tier 2 全链路视觉验收与归档。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E06-porcelain-azure-ui` 展开）。
- `2026-12-06`：完成 `StyleStudioModal`、`SettingsModal`（含 `ProviderMicroIcon` 几何厂商微标、4 档思考深度控制器与真实本地配置说明）、外部 `.docx`/`.pdf` Chrome、`LiveOdDocxChrome` 与 `UnsavedChangesModal` 焕新及宽度覆写修复（`0992ca2` + `3de441e [fix] enforce SettingsModal and DocxConvertModal width overrides`）并落地 `main`（同时于 `51f950d` 同步登记 `ProviderMicroIcon.tsx` 至 `FRONTEND_AND_STATE.md`）。`npm run verify` 全绿（36 Vitest 文件 / 242 测试、33 Sidecar + RPC smoke、53 集成测试、180 模块 `check:cycles` 0 环/0 违规、144 Rust 单元 + 16 契约套件、clippy 0 警告、`check:docs` `INV-1`–`INV-8` 全通）；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（`1440x900`）验证 `StyleStudioModal` + 嵌套 `StyleRoleMappingModal` `Escape` 逐层关闭、`940px` `SettingsModal` 及外部 `.docx`/`.pdf` Chrome 全部通过、0 JS/React/IPC 错误，证据存 `.agent-acceptance/2026-12-06-E06-T04/`。
- `2026-12-06`：`E06` **Tier 2** 全链路桌面验收通过（`abedfc7` 全量 `npm run verify` 全绿；`npm run tauri dev` WebView2 CDP 录制 43 帧连续 `walkthrough.webm`（291,932 B）及 1440x900 四屏对标无损截图、`1280x800` 单行顶栏、4 视图切换（Word 16 真值 PDF）、`StyleRoleMappingModal` `Escape` 栈、`940px` `SettingsModal`、只读 `.docx`/`.pdf` 搜索、`.docx`/修订红线/Word `.pdf` 导出与外部文件系统创建/保存重开/删除 `UnsavedChangesModal` 全流程 0 JS/IPC 错误，完整报告与产物存 `.agent-acceptance/2026-12-06-E06/`）。

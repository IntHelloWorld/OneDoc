# E09-T01：`[feat]` Draft 真值对比引擎与双栏画布（`P2-A`）

- **子任务 ID**：`E09-T01`
- **所属主任务**：[E09-template-studio-dual-compare-and-fields](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E08`, `E03`

---

## 1. 目标与背景

在全屏 `TemplateStudioOverlay`（`E08-T05`）与 `LayoutMap`（`E03-T01`）基础上，构建受控可清理的后端草稿渲染会话 `TemplateStudioSessionManager` 与前端 1:1 双栏真值实时对比画布，落实诚实产品契约（同引擎固定区像素保真、正文核对角色映射与实际转换输出）、Coalesce-Only 调度（微调不抢杀热驻 COM）、慢文档自动降档与三档引擎/OLE2 `.doc/.dot` 降级提示。

---

## 2. 涉及文件与符号

- `src-tauri/src/models/{mod.rs,template_studio.rs}`（或新增 `studio_compare.rs`）：Zero-`null` DTOs（`OpenStudioDraftSessionRequest`, `StudioDraftSessionInfo`, `StudioConversionDiagnostic`, `StudioAnchorMapping`, `StudioZoneSelection`, `RenderStudioDraftPdfRequest`, `RenderStudioDraftPdfResult`, `StudioPreviewScope`）
- `src-tauri/src/docx_inspector/{mod.rs,conversion_diag.rs}`（新建）：`inspect_docx_conversion_losses` 结构化提取正文转换损耗与 `odp<n>` 初始锚点对应hints
- `src-tauri/src/render_service/{mod.rs,transport.rs,pipeline.rs,manager.rs,studio_session.rs,studio_session_compile.rs}`（新建会话管理器与预构建字节渲染路由 `RenderSourceInput::PrebuiltDocxBytes`）
- `src-tauri/src/commands/template_studio.rs` & `src-tauri/src/lib.rs`：注册 `.manage(TemplateStudioSessionManager::default())`、`RunEvent::Exit` `stop_sync()` 与 3 条命令（`open_studio_draft_session`、`render_studio_draft_pdf`、`close_studio_draft_session`，53 → 56）
- `src/types/style.ts`（或 `studioCompare.ts`）、`src/lib/tauri/{studioApi.ts,index.ts,runtime.ts}`、`tests/contracts/ipcContract.golden.test.ts`
- `src/components/pdf/{pdfSurfaceHelpers.ts,PdfJsSurface.tsx}`：`PdfJsSurfaceHandle::{scrollToPageRatio, getViewportPagePosition}`
- `src/lib/pdf/dualCompareSync.ts`（新建 `PureLib`）：等页 1:1 比例锁定、不等页差、独立分页固定区锁定、正文默认解绑/手动配页/锚点联动（`isApproximate` 标记）、慢文档启发式阈值与局部预览范围辅助
- `src/components/style-studio/{useStudioDualCompare.ts,StudioDualComparePane.tsx,StudioConversionDiagBar.tsx,TemplateStudioPreviewPane.tsx,TemplateStudioOverlay.tsx}`
- `src-tauri/src/render_service/tests/studio_session_tests.rs`、`src/lib/pdf/__tests__/dualCompareSync.test.ts`、`src/components/style-studio/__tests__/studioDualCompare.test.tsx`
- `docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/architecture/FRONTEND_AND_STATE.md`、`AGENTS.md`

---

## 3. 详细技术规格

1. **`TemplateStudioSessionManager` 与预构建字节路由**：
   - 在 `render_service` 新增 `TemplateStudioSessionManager`，按 `session_id` 维护受控草稿会话与 `<app_data_dir>/studio-sessions/<session_id>/` 临时目录（启动清理孤儿目录、`close_session` 与 `RunEvent::Exit` `stop_sync()` 清理），不向 `templates_dir` 入库也不预先创建 `.od`。
   - 源 `.docx` 传入时支持 `open_session` 解析（`.doc/.dot` 走 `ensure_docx_from_word_file`，无引擎无缓存时显式报错引导另存 `.docx`）；源 `.dotx` 渲染前在内存将 `[Content_Types].xml` `template.main+xml` 规范为 `document.main+xml`（`<= 32 MiB`），绝不修改用户原文件。
   - 右栏草稿编译与渲染走 `RenderSourceInput::PrebuiltDocxBytes` 复用 `RenderServiceManager` 排队与 `RenderCache`（`docKey = "studio-draft:<sessionId>"`）；左栏源文档走 `ExternalDocx`（`docKey = "studio-src:<sessionId>"`, `fields=None`, `odp<n>`）共享 `RenderCache`。
   - `800ms` 停手防抖采用 **Coalesce-Only**：普通微调绝不调用 `cancel_render` 抢杀热驻 COM 进程，仅靠 `pending_by_key` 槽位替换与单调 `revision` 拒收旧结果（仅关闭会话或显式切换引擎时取消）。
2. **双栏 1:1 对比、慢文档降档与损耗诊断 UI**：
   - 顶部明确诚实产品契约提示并展示结构化正文转换损耗诊断清单（合并表格、EMF/WMF/SVG/超大图片回退、低置信样式映射等）。
   - 页数相等时页号与页内比例 1:1 锁定；页数不等时显示页数差徽标、独立分页前置固定区锁定、正文区默认解绑并支持手动配页 / 复用 `LayoutMap` 锚点联动，任何比例同步均显式标明「近似」。
   - 非缓存耗时 `>= 4000ms` 或页数 `>= 25` 时自动降档为手动「刷新全篇真值」，可选开启明标范围且隐藏页差结论的「局部快速预览」。
   - 适配 `1280px`（支持双栏与单画布 A/B 切换），完整呈现 Word/WPS 真值、LibreOffice 非 Word 提示、HTML 近似与 `.doc/.dot` 无引擎提示。

---

## 4. 验收标准与验证命令

- [x] Rust 测试 `studio_session_tests.rs` 通过：Coalesce-Only 不杀热驻 COM、旧 revision 拒收、零写 `templates_dir`、退出/关闭清理、`.dotx` 规范化、OLE2 `.doc` 无引擎提示、Zero-`null` DTO。
- [x] 前端测试 `dualCompareSync.test.ts` 与 `studioDualCompare.test.tsx` 通过：等页锁定、不等页差/解绑/手动配页/`isApproximate` 标记、慢文档自动降档与局部预览隐去页差、损耗诊断与 A/B 切换。
- [x] `npm run verify`（含 `56 == 56` IPC 契约、`INV-1`–`INV-8`、`check:cycles`、`check:file-size <= 800L`）全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（1280×720 与 1440×900 布局、双真值渲染、A/B 切换、零 console/IPC 错误），产物存于 `.agent-acceptance/2026-12-07-E09-T01/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`t01-author` / `6374fafd` (reviewed by `e09-reviewer` `20fda2c9`, Tier 1 CDP & landed by `coordinator`)
- **Claimed At**：`2026-12-07`
- **Branch / Base SHA / Worktree**：`DONE` (`98eeb77`, landed `--ff-only` onto `main`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0 on merged `main` @ `98eeb77`, 56 == 56 IPC) + Tier 1 WebView2 CDP PASS (`.agent-acceptance/2026-12-07-E09-T01/`)
- **Blocker**：`-`
- **Next First Action**：`DONE` (ready for `E09-T02`).
- **Decisions**：Left source `.docx` keeps untouched `ExternalDocx` + `RenderCache` path; draft rendering uses `RenderSourceInput::PrebuiltDocxBytes` + Coalesce-Only + monotonic revision rejection.

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E09` 创建任务规格。
- `2026-12-07`：`E09-T01` 通过 `e09-reviewer` 审查（修复跨会话竞态与作用域预览双渲染问题并补回归测试）、主线 `npm run verify`（`56 == 56` IPC）与 Tier 1 桌面 WebView2 CDP 验收（`01-gov-redhead-template.docx` `1:1 同页锁定`、`10-academic-thesis-report.docx` 页差 `-1` 与局部预览隐去页差、1280px A/B 切换、0 控制台/网络错误），合入 `main`（`98eeb77`）。

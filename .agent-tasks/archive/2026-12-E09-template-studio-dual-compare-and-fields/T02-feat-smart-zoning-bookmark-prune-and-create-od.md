# E09-T02：`[feat]` 智能划区、一致书签裁剪、`E03` 跳页与保存直达新建 `.od`（`P2-B`）

- **子任务 ID**：`E09-T02`
- **所属主任务**：[E09-template-studio-dual-compare-and-fields](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E09-T01`

---

## 1. 目标与背景

打通导入 Word 文档后的可视化正文槽划区与导出新建 `.od` 闭环：提供只读 `inspect_docx_body_structure`（按节/分页/标题分组、合法切点与禁选原因、真实 `TOC` 提示、`odp<n>` 页锚跳页与已有字段巡检），保证 `validate_zone_boundaries` 与固定区净化器共用同一可裁剪 `_GoBack`/`_Hlk*` 书签 ID 集，并实现「保存模板并新建文档」全守卫直达 AI 编辑链路。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/{mod.rs,bookmark_prune.rs,body_structure.rs,body_flow.rs,body_regions.rs,body_sanitize.rs,sanitizer.rs}`（新建 `bookmark_prune.rs`、`body_structure.rs`，注意 `body_sanitize.rs` 786L 与 `sanitizer.rs` 782L 严守 `<= 800L` 且零 forbidden L1 identifiers）
- `src-tauri/src/models/template_studio.rs` & `src-tauri/src/commands/{template_studio.rs,template_studio_helpers.rs}` & `src-tauri/src/lib.rs`：新增 `inspect_docx_body_structure`（56 → 57），扩展 `StudioTemplateSaveRequest`、`TemplateLeakAuditRequest` 与草稿渲染支持 `source_file_path` + `zone_selection`
- `src/lib/tauri/{studioApi.ts,index.ts}` & `tests/contracts/ipcContract.golden.test.ts`（56 → 57）
- `src/components/style-studio/{StudioZonePickerPanel.tsx,useStudioZoning.ts,TemplateStudioTopBar.tsx,StudioModeBConfirmModal.tsx,TemplateContentTab.tsx,TemplateLeakAuditModal.tsx,TemplateStudioOverlay.tsx}`
- `src/store/slices/{uiSlice.ts,workspaceSlice.ts}`（提升 `agentPanelOpen`/`setAgentPanelOpen`、扩展未保存切换守卫）、`src/components/UnsavedChangesModal.tsx`、`src/App.tsx`
- `src/store/services/{fileCreationService.ts,studioDocCreateService.ts}`（移除硬编码 `"引言"`、传递 `nativeTemplateRevision`、处理 `[ALREADY_EXISTS]` 自动递增、全守卫激活后开 AI 面板）
- `src/components/style-studio/__tests__/studioZoningAndCreateOd.test.tsx`、`docs/specs/{IPC_AND_SIDECAR_RPC.md,STYLE_AND_OOXML.md}`、`docs/architecture/FRONTEND_AND_STATE.md`、`AGENTS.md`

---

## 3. 详细技术规格

1. **只读结构检查与一致 `_GoBack`/`_Hlk*` 裁剪**：
   - `inspect_docx_body_structure`（使用 `source_docx_zip_limits()` `32 MiB / 512 entries`）解析顶层 `<w:body>` 子节点并按 `ExternalParagraphs` 规则计算精确 `odp<n>`，按节/分页/标题分组，评估切点合法性与禁选原因；识别真实 `TOC` 域指令（`StaleToc`）并建议归入正文槽重建 `<od-toc/>`；只读汇总已有 `{{...}}`/`DOCPROPERTY` 字段。
   - `bookmark_prune.rs` 统一扫描全部保留 story（`prefix`、`suffix`、`word/header*.xml`、`word/footer*.xml`）的 `REF`、`PAGEREF`、`HYPERLINK \l` 与 `w:hyperlink/@w:anchor`（大小写不敏感），仅将确无引用的 `_GoBack`/`_Hlk*` 书签 ID 放入共享 `prunable_bookmark_ids` 集；`validate_zone_boundaries` 与 `sanitize_story_xml` 共用该集合成对剥离 `<w:bookmarkStart>`/`<w:bookmarkEnd>`（有引用或不确定时继续拒绝跨界）。
2. **可视化划区与 `E03` 跳页联动**：
   - 支持单连续顶层正文槽（`UserTopLevelRange`）与「仅保留样式与页眉页脚」（`StyleOnly`）实时切换并触发右侧草稿真值刷新；点击结构分组通过 `E03` `LayoutMap` 精准跳转左侧原 `.docx` PDF 对应位置。
3. **保存模板直达新建 `.od` 全守卫闭环**：
   - `create_from_word` / `edit_library` 场景主 CTA 为「保存模板并新建文档」，次要 CTA 为「仅保存模板」；`tune_active_doc` 保持 Mode B 拆分确认契约。
   - 消除 `fileCreationService.ts` 空大纲硬编码注入 `"引言"`（仅生成干净标题+空白正文段落）；传入刚保存版本的 `nativeTemplateId`、`nativeShellHash`、`nativeTemplateRevision`。
   - 前置校验当前文档 `isDirty || odCorruptError` 走 `UnsavedChangesModal` 守卫（取消或保存失败保留已保存模板但不强切且不开 AI 面板）；无工作区时弹窗选目录或受控降级；文件名冲突按 `[ALREADY_EXISTS]` 自动递增（`name (2).od` ...）；仅在新 `.od` 激活成功后关闭工作室并打开右侧 AI 面板，绝不自动附加或发送源稿。

---

## 4. 验收标准与验证命令

- [x] Rust 测试通过：无引用 `_GoBack`/`_Hlk*` 前后端一致成对剥离、有引用（`REF`/`PAGEREF`/`w:hyperlink/@w:anchor`）继续拒绝、无孤立 `bookmarkStart`/`bookmarkEnd`、`odp<n>` 与 `bookmarks.rs` 一致、`StaleToc` 识别、`save_studio_template` 带 `sourceFilePath` + `zoneSelection` 保存真实固定区。
- [x] 前端测试通过：空大纲新建无 `"引言"`、`[ALREADY_EXISTS]` 自动递增、`nativeTemplateRevision` 传递、`isDirty` 取消不切文档不开 AI 面板、无工作区目录选择、激活成功后才开 AI 面板且不自动发源稿。
- [x] `npm run verify`（`57 == 57` IPC、`INV-1`–`INV-8`、`check:cycles`、`check:file-size <= 800L`）全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（划区 + `StyleOnly`、点击分组跳左 PDF、TOC/受限切点折叠、保存直达新建 `.od` 全守卫、零 console/IPC 错误），产物存于 `.agent-acceptance/2026-12-07-E09-T02/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`t02-author` / `48cb1902` (reviewed by `e09-reviewer` `20fda2c9`, Tier 1 CDP fix & landed by `coordinator`)
- **Claimed At**：`2026-12-07`
- **Branch / Base SHA / Worktree**：`DONE` (`27507a2` + `11d9b52`, landed `--ff-only` onto `main`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0 on `main` @ `11d9b52`, 57 == 57 IPC) + Tier 1 WebView2 CDP PASS (`.agent-acceptance/2026-12-07-E09-T02/`)
- **Blocker**：`-`
- **Next First Action**：`DONE` (ready for `E09-T04`).
- **Decisions**：`bookmark_prune.rs` is the sole SSOT for prunable `_GoBack`/`_Hlk*` IDs across `validate_zone_boundaries` and `sanitize_story_xml`; `agentPanelOpen` is lifted to `uiSlice.ts`; `StudioZonePickerPanel` caps expanded body height (`max-h-[210px]`) and collapses `> 3` disabled cut boundaries cleanly.

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E09` 创建任务规格。
- `2026-12-07`：`E09-T02` 通过 `e09-reviewer` 审查（修复 Mode A 原位重划区持久化、提取与视觉对照源隔离、动态切点 `odp<n>` 与 `StaleToc` 对齐），并在 Tier 1 WebView2 CDP 验证 `official-01-hangzhou-bid-tender.docx`（1,191 顶层块 / 642 受限切点）时定位并修复 `StudioZonePickerPanel` 高度溢出漏洞（`11d9b52`），通过主线 `npm run verify`（`57 == 57` IPC）与 Tier 1 CDP 全流程验收（`E03` 跳页至第 2 页目录、`StyleOnly` 切换、保存并新建无 `"引言"` 洁净 `.od` 并开启 AI 面板、脏改 `UnsavedChangesModal` 取消守卫、0 错误），合入 `main`。

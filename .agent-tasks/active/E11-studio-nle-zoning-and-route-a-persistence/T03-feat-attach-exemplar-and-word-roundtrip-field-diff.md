# E11-T03：`[feat]` `[挂接参考范文]` 临时重划流与 Word/WPS 固定区副本字段 Diff 重载

- **子任务 ID**：`E11-T03`
- **所属主任务**：[E11-studio-nle-zoning-and-route-a-persistence](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E11-T02`

---

## 1. 目标与背景

由于路线 A 持久化方案彻底不保存原 Word 范文正文与剔除区，用户在模板落盘后仍需两类关键闭环来覆盖后续全部迭代需求：
1. **参照原 Word 重划边界 / 补回误剔除页 / 重新认领样式**：在已打开的净版模板中点击顶栏 **`[挂接参考范文]`**，临时选入本地原 Word 进入本次剪辑会话，尽力保留已有样式微调与字段标定，保存后依然不落盘原稿；
2. **改固定区复杂版式**：从 OneDoc 内部发起「在 Word/WPS 中编辑固定区副本」，外部编辑完毕重载时对字段做分类变更对比（`仍匹配 / 需重定位 / 已失效`），确认后才更新模板，取消则原样保留。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/{edit_copy.rs,dotx_diff.rs/field_markers.rs}` & `src-tauri/src/commands/{template_ops.rs,template_studio.rs}`：
  - 实现 `[挂接参考范文]` 会话挂载对齐器：比对已有净版固定区壳指纹、字段键列表及已有样式微调，映射保留到新挂接源范文的剪辑会话草稿（并清晰标注哪些手调/字段已保留、哪些因源文档差异待复核）；
  - 完善固定区副本 Word/WPS 往返重载 Diff 引擎：对比编辑前后的 `{{key}}` 字段坐标与锚点上下文，严格归类输出 `matched`（仍匹配）、`needsRelocation`（需重定位/上下文位移）与 `invalidated`（已失效/被删除）三类结果（Zero-`null` DTO）。
- `src/types/style.ts`、`src/lib/tauri/{studioApi.ts,styleApi.ts}`
- `src/components/style-studio/{TemplateStudioTopBar.tsx,useStyleStudioDraft.ts,useStudioDualCompare.ts,FixedZoneReloadDiffModal.tsx}`（新建重载 Diff 弹窗）：
  - 打开已保存净版模板时默认处于 B 栏视图，顶栏高亮提供 `[挂接参考范文]` 一键展开 A|B 双栏剪辑；
  - 发起「在 Word/WPS 中编辑固定区副本」并在外部修改后触发分类字段 Diff 确认弹窗，取消保留原模板不受损。
- `src/components/style-studio/__tests__/templateLoopUi.test.tsx`、`src-tauri/src/template_pkg/tests.rs`
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`、`docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **`[挂接参考范文]` 临时剪辑重划闭环**：
   - 在 `edit_saved_template`（仅净版 B 栏）状态下，点击顶栏 `[挂接参考范文]` 选择本地 `.docx`；
   - 若选入文件与原模板固定区语义匹配，自动展开 `A | B` 双栏、恢复本地本次会话的完整范文结构与可恢复区视图，并尽量保留既有手工样式微调与已标定字段；若源文档结构明显不同，明确提示匹配保留情况供确认；
   - 会话内可重划边界、补回误剔除页或再次打开批量样式认领；点击保存模板时仍执行路线 A 物理裁剪落盘，不存入任何原稿副本。
2. **Word/WPS 固定区副本往返与字段 Diff 重载**：
   - 从工作室触发「在 Word/WPS 中编辑固定区副本」导出临时固定区 `.docx` 供外部版式精修；
   - 用户完成外部保存返回重载时，前端不直接静默覆盖，而是弹出 `FixedZoneReloadDiffModal` 分类列出三组字段变更：
     - **仍匹配**：键名与周围文本锚点完好保留；
     - **需重定位**：结构微调但文本线索变化，可一键定位复核；
     - **已失效**：字段标记被外部编辑删除或破坏，提示补标或确认移除。
   - 用户点击「确认重载」后刷新固定区壳与字段清单；点击「取消」则彻底放弃临时副本并保持原有模板状态丝毫不损。

---

## 4. 验收标准与验证命令

- [x] Rust 测试通过：`[挂接参考范文]` 对齐逻辑尽量保留既有字段与样式手调；固定区副本往返 Diff 准确分类 `matched` / `needsRelocation` / `invalidated` 且取消时零副作用。
- [x] 前端测试 `templateLoopUi.test.tsx` 通过：净版默认 B 栏态 → 点击 `[挂接参考范文]` 展开 A|B 双栏 → 保留手调与字段 → 保存依然仅落净版；Word/WPS 副本重载弹出三分类字段 Diff 弹窗且支持取消回滚。
- [x] `npm run verify` 全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验净版重开 `[挂接参考范文]` 展开重划，以及固定区副本重载三分类 Diff 弹窗交互与取消保留原状，零 console/IPC 错误），产物存于 `.agent-acceptance/2026-12-12-E11-T03/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`- (DONE)`
- **Claimed At**：`2026-12-13T01:02:00+08:00`
- **Branch / Base SHA / Worktree**：`main (landed 52b9782 from task/E11-T03-attach-exemplar-and-word-diff) / e7eab74 -> 52b9782`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify (52b9782) + Tier 1 WebView2 CDP (.agent-acceptance/2026-12-12-E11-T03/) + npm run check:docs`
- **Blocker**：`-`
- **Next First Action**：`Landed on main; ready for E11-T04 rebase and Epic-wide Tier 2 acceptance.`
- **Decisions**：`[挂接参考范文]` 只驻留单次会话内存/临时态，保存后一律不持久化 `sourceBaseline` 与范文正文；Word 固定区副本重载经 `FixedZoneReloadDiffModal` 严格三分类 `matched`/`needsRelocation`/`invalidated`，支持非破坏性「定位核对」最小化及「取消」零改动保留。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E11-T03` 规格。
- `2026-12-13`：由 `t03-attach-diff` 完成后端对齐/锚点 Diff（`attach_align.rs`、`attach_anchors.rs`、`field_anchors.rs`、`template_studio_attach.rs`，IPC 64==64 契约对齐）与前端临时挂接横幅/三分类弹窗及非破坏性定位核对（`FixedZoneReloadDiffModal.tsx`、`ReloadFieldClassificationList.tsx`、`StudioAttachAlignmentBanner.tsx`、`useStudioAttachExemplar.ts`、`StudioOverlayModals.tsx`），`@reviewer` 复审 `52b9782` PASS，主工作区 `npm run verify` 与 **Tier 1** 实时 WebView2 CDP 验收（`.agent-acceptance/2026-12-12-E11-T03/`）全绿，快进合并落入 `main`（`52b9782`）。

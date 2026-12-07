# E09-T04：`[feat]` `L1` 固定区坐标改写器、`mc:AlternateContent` 成对同步与结构化划词补标（`P3-B`）

- **子任务 ID**：`E09-T04`
- **所属主任务**：[E09-template-studio-dual-compare-and-fields](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E09-T02`, `E09-T03`

---

## 1. 目标与背景

基于 `E09-T03` 下沉至 `L0 common::xml` 的 run 边界原语与 `E09-T02` 的划区会话，在 `L1 template_pkg` 实现可安全跨 `<w:r>` 保留首 `rPr`、消除重复 `____` 歧义、成对同步改写 `mc:AlternateContent` 并强制重扫校验 `has_fallback_coverage` 的坐标级固定区字段改写器；在前端右侧工作台提供**固定区结构化文本视图**划词补标与默认未勾选的启发式候选扫描，严守红线「绝不在 PDF Canvas 上划词反写 OOXML」。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/{mod.rs,fixed_zone_view.rs,field_rewriter.rs,field_rewriter_tests.rs}`（新建，L1 仅消费 `L0 crate::common::xml` 与 `models`；严禁出现任何 L2/L1 禁止标识符或注释词）
- `src-tauri/src/models/{mod.rs,template_studio.rs}`（或新增 `fixed_zone_fields.rs`）：Zero-`null` DTOs（`FixedZoneTextView`, `FixedZoneParaItem`, `FixedZoneFieldCandidate`, `FixedZoneFieldRewriteOp`, `FixedZoneFieldRewriteReport`）
- `src-tauri/src/commands/template_studio.rs` & `src-tauri/src/lib.rs`：新增 `inspect_fixed_zone_text_view` 与 `apply_fixed_zone_field_rewrites`（57 → 59）
- `src/types/style.ts`、`src/lib/tauri/{studioApi.ts,index.ts}`、`tests/contracts/ipcContract.golden.test.ts`（57 → 59）
- `src/components/style-studio/{StudioFixedZoneFieldsPanel.tsx,FixedZoneTextSelector.tsx,TemplateStudioOverlay.tsx}`（新增右栏「固定区字段」标签页；PDF 画布保持纯只读）
- `src/components/style-studio/__tests__/studioFixedZoneFields.test.tsx`
- `docs/specs/{IPC_AND_SIDECAR_RPC.md,STYLE_AND_OOXML.md}`、`docs/architecture/FRONTEND_AND_STATE.md`、`AGENTS.md`

---

## 3. 详细技术规格

1. **固定区结构化文本视图与启发式候选扫描（`fixed_zone_view.rs`）**：
   - 基于 `L0 common::xml` 序列原语遍历 `prefix_xml`、`suffix_xml`、`headers`、`footers`，输出可寻址段落与不可改写锁定区间（复杂域、`fldSimple`、`hyperlink`），以及 `mc:AlternateContent` 分支归属与配对状态。
   - 启发式扫描下划线空位（`____`）、括号占位（`【...】`/`[...]`/`（ ）`）、日期空位等候选，所有候选项**默认不勾选**（`defaultSelected: false`），附带唯一实例坐标（`part`, `paraIndex`, `charStart`, `charEnd`, `occurrenceIndex`）及 `canAutoRewrite` / `blockedReason`。
2. **`L1` 坐标级固定区字段改写器（`field_rewriter.rs`）**：
   - 事务化工作副本执行：校验 ASCII `fieldKey`，精准匹配 `(part, paraIndex, charStart, charEnd, expectedSelectedText, occurrenceIndex)` 实现重复 `____` 单实例精确改写；支持跨 `<w:r>` 切片合并为单 `<w:r>{first_rpr}<w:t xml:space="preserve">{{key}}</w:t></w:r>` 并保留首 `rPr` 与周围书签/文本。
   - 严格拒绝跨越复杂域、`fldSimple`、`<w:hyperlink>`、`<w:tc>`、`<w:p>` 或非文本障碍的选区。
   - **`mc:AlternateContent` 成对同步与提交前重扫强校验**：命中 `Choice` 或 `Fallback` 时必须定位唯一成对同语义目标并同步改写双分支；无法配对时返回 `[ALT_CONTENT_UNPAIRED]` 拒绝自动改写并回滚，引导「在 Word 中微调固定区」。写入前强制重扫 `field_markers::scan_template_fields`，断言改写后的 `AlternateContent` 字段 `has_fallback_coverage == Some(true)` 且无新增 `unsupported_alt_branch` 诊断，同步刷新 `shell.fields`、`diagnostics` 与 `shell_hash`。
3. **前端结构化划词 UI 与 `U3` 偏好**：
   - 按已记录偏好 `U3 = 选项 A`（不新增无库归属的文档私有分叉壳）：在模板工作室右栏「固定区字段」标签页挂载启发式候选（默认未勾选）与结构化文本划词改写器，应用后实时更新草稿并刷新双真值对比与泄露审查。

---

## 4. 验收标准与验证命令

- [x] Rust 测试 `field_rewriter_tests.rs` 通过：跨 `<w:r>` 保留首 `rPr`、重复 `____` 单实例消歧、跨超链接/域/单元格拒绝、对称 `mc:AlternateContent` 双分支同步改写与 `has_fallback_coverage == Some(true)` 断言、非对称分支 `[ALT_CONTENT_UNPAIRED]` 拒绝且事务零污染、L1 DAG 测试零违规。
- [x] 前端测试 `studioFixedZoneFields.test.tsx` 通过：候选默认未勾选、结构化文本划词补标、非对称文本框引导「在 Word 中微调固定区」、PDF 画布无反写链路。
- [x] `npm run verify`（`59 == 59` IPC、`INV-1`–`INV-8`、`check:cycles`、`check:file-size <= 800L`）全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（结构化划词改写、候选默认未勾选、双真值同步刷新、非对称文本框提示、零 console/IPC 错误），产物存于 `.agent-acceptance/2026-12-07-E09-T04/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`t04-author` / `3998328b` (reviewed by `e09-reviewer` `20fda2c9`, Tier 1 CDP & landed by `coordinator`)
- **Claimed At**：`2026-12-07`
- **Branch / Base SHA / Worktree**：`DONE` (`7471299`, landed `--ff-only` onto `main`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0 on merged `main` @ `7471299`, 59 == 59 IPC) + Tier 1 WebView2 CDP PASS (`.agent-acceptance/2026-12-07-E09-T04/`)
- **Blocker**：`-`
- **Next First Action**：`DONE` (all subtasks `T01`–`T04` complete; running `E09` Tier 2 acceptance & archive).
- **Decisions**：`U3` locked to Option A (no unowned doc-private fork shell); fixed-zone tagging only happens in structured text view (never on PDF Canvas).

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E09` 创建任务规格。
- `2026-12-07`：`E09-T04` 一次通过 `e09-reviewer` 审查、主线 `npm run verify`（`59 == 59` IPC）与 Tier 1 桌面 WebView2 CDP 验收（`3` 候选项默认未勾选、重复 `____` 单实例消歧 `party_b`、跨 `<w:r>` 保留首 `rPr` 划词 `party_a`、对称 `mc:AlternateContent` 同步 `alt_doc_no`、非对称分支安全拦截并引导「在 Word 中微调固定区」、右栏真值 PDF 同步刷新、0 控制台/网络错误），合入 `main`（`7471299`）。
- `2026-12-07`：在 Tier 2 全链路实机验收暴露 `template_bake_parts` 生成的 `word/odHeader1.xml` / `word/odFooter1.xml` 在 `sanitize_dotx_bytes` 与 `docx_compiler::bookmarks_package` 中被误漏导致的 Word COM `0x800A16A0` 损坏缺陷，合入 `[fix]`（`db39fa9`）并通过完整 `npm run verify` 后重跑 Tier 2 全链路 CDP（`.agent-acceptance/2026-12-07-E09/report.md`，`0` 控制台/网络错误，`.od` 「页面」Word 16 真值画布渲染 `770x1088` 与 `#B91C1C` 加粗 `星海实验室` 实机生效）及独立 Word 16.0 COM read-only `Open` + PDF 导出实测通过（`e09-tier2-export.docx` → `e09-tier2-word-truth.pdf`，`188,160` 字节），满足 `E09` 归档条件。

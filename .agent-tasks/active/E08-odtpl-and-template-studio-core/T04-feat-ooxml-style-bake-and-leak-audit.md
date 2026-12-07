# E08-T04：`[feat]` `L4→L2→L1` OOXML 样式回写、原生保护与泄露审查后端

- **子任务 ID**：`E08-T04`
- **所属主任务**：[E08-odtpl-and-template-studio-core](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E08-T03`

---

## 1. 目标与背景

目前修改模板样式或调用 `save_document_as_dotx_template_inner` 时，仅更新 `DotxMetadata.profile` 而未把实际排版参数回写进 `.odtpl` 内部的 `word/styles.xml` 与槽位 `sectPr`，导致 `docx_compiler` 按 `effective - snapshot` 编译差值为 0 或导出副本样式失效。本任务在不违背 Rust 5 层 DAG 的前提下落地 OOXML 手术回写、原生结构保护，以及分享前泄露审查与 Mode B 拆分确认的后端契约。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_compiler/`（`styles_patch.rs`、`ooxml_patch.rs`、`mod.rs` 新增 `pub(crate)` 手术式 `bake_*` 接口）
- `src-tauri/src/template_pkg/`（固定区文本/媒体/属性只读泄露扫描汇总器，严守 L1 零 `L2`/`tauri` 依赖）
- `src-tauri/src/commands/template_ops.rs`（L4 编排 `L2` 手术回写 → `L1` 重扫打包 + CAS 落盘；修复 `save_document_as_dotx_template_inner`；新增保存/Mode A/Mode B 确认与泄露审查 IPC 命令）
- `src-tauri/src/models/` & `src/types/style.ts` & `src/lib/tauri/styleApi.ts`（Zero-`null` DTO 与 TS 绑定）
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}` & `AGENTS.md`（同步 IPC 命令数）

---

## 3. 详细技术规格

1. **DAG 合规的 `L4 → L2 → L1` OOXML 手术式回写**：
   - 在 **L2 `docx_compiler`** 开放 `pub(crate)` 手术回写函数（复用 `styles_patch.rs` / `ooxml_patch.rs` 严守 `CT_PPrBase`/`CT_RPr`/`CT_SectPr` 元素顺序），将修改后的 `StyleProfile`（11 个语义角色字体/字号/间距/缩进/颜色/边框）与正文槽位版心写回 `word/styles.xml` 及 `slot_sect_pr_xml`（**不修改封面等前置节的版心**）；
   - 由 **L4 `commands/template_ops.rs`** 编排执行：`L2` 手术补丁 → `L1 template_pkg` 重新清洗/计算 `shellHash` 与整包 revision → CAS 原子落盘与 pin；严禁在 `L1 template_pkg` 内引用 `docx_compiler` 或 `ooxml`；
   - 同步修复 `save_document_as_dotx_template_inner`，使从现有 `.od` 另存新模板时把当前文档有效样式覆盖真实烘焙进新 `.odtpl` 壳。
2. **原生结构安全守卫**：
   - **禁止破坏性改写原生 `word/numbering.xml`**：编号仅支持既有的 `native`/`suppress`/`none` 策略切换，不将交付态 `merge_numbering_xml` 写回母版；
   - **共享样式冲突检测**：若多个语义角色指向同一原生 `styleId` 且用户在工作室配置了互相冲突的参数，显式提示并按需拆分独立派生样式或拒绝静默覆盖；
   - **复杂页眉页脚锁定保护**：含图形、表格或域的原生页眉页脚默认标记为锁定保护（不强行覆盖文本），提示复杂改版走「在 Word 中微调」高阶逃生舱；
   - **4 套内置预设保护**：`BUILTIN_STYLE_PRESETS` 仅允许「另存为新模板」，禁止就地更新覆盖。
3. **保存前泄露审查与 Mode B 拆分确认后端契约**：
   - 新增只读泄露审查 DTO 与命令：结构化返回固定区非字段字面文本摘要、内嵌图片列表（路径/尺寸）、当前章节纲要清单、保留的 `docProps/custom.xml` 属性与 `docVars`/`vanish` 净化提示；
   - 新增 Mode A / Mode B 提交命令（带 `expected_revision` CAS），在契约层显式区分 `apply_to_library`（更新模板库或另存）与 `upgrade_current_document`（升级当前 `.od` 内嵌壳 + 合并 `docOverrides`），拒绝把一次库保存隐式默认为自动升级当前文档。

---

## 4. 验收标准与验证命令

- [x] 构造覆盖以下闭环的 Rust 往返与契约测试并通过：
  - **往返一致性**：对已映射角色与正文槽位版心，`bake(effective_profile)` 后调用 `docx_inspector` 反推，所得 `profile` 与 `effective_profile` 在支持字段上完全一致；
  - 前置封面节 `sectPr` 与原生 `word/numbering.xml` 在 Mode A 回写前后保持字节级不变；
  - `save_document_as_dotx_template_inner` 另存后重开，样式修改真实留存于 `.dotx`/`styles.xml` 中；
  - 泄露审查能准确列出固定区字面文本、嵌入图片与第三方自定义属性；
  - Zero-`null` IPC 序列化检查与 Rust 5 层 DAG（零 `L1→L2`）检查通过。
- [x] 运行以下验证全绿（Tier 0）：
  - `npm run verify`（含 `INV-1`–`INV-8`）

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `4b12d2e` (landed `--ff-only`) / `-`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (at `4b12d2e`, Tier 0)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E08-T05`.
- **Decisions**：Implemented `L4 -> L2 -> L1` surgical OOXML typography/table/slot-`sectPr` bake (`template_bake*.rs`), shared-style `Reject`/`SplitDerived`, `basedOn` cascade delta preservation, complex header/footer lock protection, byte-identical cover `sectPr` and `word/numbering.xml` preservation, L1 pure read-only `leak_audit.rs`, Mode B split confirmation (`save_studio_template`), `.odtpl` export (`export_odtpl_template`, Option A built-in preset lookup without editing `presets.rs`), and fixed `save_document_as_dotx_template_inner` (`50 -> 53` IPC parity).

## 6. 进度日志（追加写）

- `2026-12-07`：根据多模型架构评审终稿拆建任务规格。
- `2026-12-07`：完成 `E08-T04` 实施并经 `@t04-reviewer` 两轮审查 `APPROVE` 后合入 `main`（`4b12d2e`）；全量 `npm run verify`（`53 == 53` IPC、`test:rust` 186+18、`check:rust` 0 warnings、`INV-1`–`INV-8`）全部通过。

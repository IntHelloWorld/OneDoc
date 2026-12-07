# E09-T03：`[refactor]` 纯 XML run 边界原语下沉至 `L0 common::xml`（`P3-A`）

- **子任务 ID**：`E09-T03`
- **所属主任务**：[E09-template-studio-dual-compare-and-fields](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E08`, `E03`

---

## 1. 目标与背景

`L1 template_pkg` 需要进行跨 `<w:r>` 的坐标级字段改写，同时严格遵守 Rust 5 层 DAG（禁止 `L1 → L2 docx_compiler` 及 `L1 → L1` 横向依赖）。本任务以纯 `[refactor]` PR 将 `L2 docx_compiler/field_xml.rs` 与 `field_emitter.rs` 中零业务依赖的纯 OOXML run 边界、文本切片与容器递归解析原语下沉至 `L0 common::xml`，为 `E09-T04` 提供稳固底座。

---

## 2. 涉及文件与符号

- `src-tauri/src/common/xml_runs.rs`（新建，L0）、`src-tauri/src/common/xml_runs_tests.rs`（新建单元测试）、`src-tauri/src/common/{mod.rs,xml.rs}`（从 `common::xml` 公开重导出原语）
- `src-tauri/src/docx_compiler/{field_xml.rs,field_emitter.rs}`（改用 `crate::common::xml::*` 复用 L0 原语，保留 `FieldOutputMode`、`FieldEmitCtx`、`NativeFieldKind`、`flush_text_slice`、`process_seq_items`、`apply_fixed_zone_fields` 等领域逻辑）

---

## 3. 详细技术规格

1. **严格零业务耦合下沉至 `L0 common::xml`**：
   - 将纯 XML 解析与序列原语移入 `src-tauri/src/common/xml_runs.rs` 并由 `common::xml` 重导出：
     - `advance_to_matching_end`、`extract_single_attr`、`extract_first_rpr_and_text`、`split_text_el`、`has_direct_block_child`
     - `XmlRunSeqItem`（完整覆盖 `TextAtom` / `FldBegin` / `FldSeparate` / `FldEnd` / `InstrText` / `ProofErr` / `Marker` / `FldSimple` / `Barrier`）与 `emit_raw_seq_item`
     - `TextAtomSpan`、`flatten_text_atoms`、`emit_unmatched_text_segment`（支持纯文本切片区间映射与 `<w:rPr>`/`<w:t xml:space="preserve">` 保留）
     - 回调参数化的 `parse_run_into_items_with`、`parse_seq_container_with`、`transform_paragraph_or_inline_branch_with`、`transform_xml_fragment_with`。
   - `L0 common::xml` 严禁引用任何 `docx_compiler`、`template_pkg` 或 `ooxml` 类型，保持依赖单向向下。
2. **纯 `[refactor]` 纪律**：
   - 不改变 `docx_compiler` 对外导出接口与任何生成字节结果；不修改既有 `field_emitter_tests.rs` 与 `slot_assembly_tests.rs` 中的断言或 Golden 夹具。

---

## 4. 验收标准与验证命令

- [x] 新增 `common/xml_runs_tests.rs` 覆盖 run 解析、属性提取、块/内联分支判定与文本切片映射，全部通过。
- [x] `field_emitter_tests.rs` 与 `slot_assembly_tests.rs` 零修改全部通过，Rust 5 层 DAG 检查无违规。
- [x] `npm run verify`（Tier 0，53 == 53 IPC，`check:rust` 零告警，`check:file-size <= 800L`，`INV-1`–`INV-8`）全绿。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`t03-author` / `643cd20c` (reviewed by `e09-reviewer` `20fda2c9`, landed by `coordinator`)
- **Claimed At**：`2026-12-07`
- **Branch / Base SHA / Worktree**：`DONE` (`1e58d4e`, landed `--ff-only` onto `main`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0 on merged `main` @ `1e58d4e`)
- **Blocker**：`-`
- **Next First Action**：`DONE` (ready for `E09-T04` once `E09-T02` completes).
- **Decisions**：Primitives live in `L0 crate::common::xml` (re-exported from `xml_runs.rs`), not `L1 ooxml`, so `L1 template_pkg` stays compliant with automated L1 DAG scans.

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E09` 创建任务规格。
- `2026-12-07`：`E09-T03` 完成并通过 `e09-reviewer` 审查与主线全栈 `npm run verify`（Tier 0），合入 `main`（`1e58d4e`）。

# E02-T02：引入 `EmissionLedger` 并修复 `redline.rs` 映射与部件并集

- **子任务 ID**：`E02-T02`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **PR 类型**：`[fix]`
- **前置依赖**：`E02-T01`
- **预估体量**：~280 行 Rust 改动 + 回归测试

---

## 1. 目标与背景

经代码审计，当前 `src-tauri/src/docx_patcher/redline.rs` 存在两个隐患：
1. **脆弱的启发式切片**：`map_blocks_to_body_slices`（第 18–137 行）从下标 0 顺序猜每个块对应的 `w:body` 元素，并硬编码检查 `style_id == Some("OneDocCaption")`。一旦引入母版 `NativeShell` prefix/suffix、自定义角色或非标准题注样式名，启发式映射必然错位。
2. **既有 Bug（`SectionBreak` 页眉/页脚孤立 `rId`）**：`export_docx_redline` 第 430–447 行所有非 `document.xml` 部件全部直接拷贝自 `base_entries`（注：新增图片目前在 redline 输出占位文本，不产生孤立图片 `rId`）。但若 `proposed_doc` 新增了带独立 `headerText`/`footerText` 的 `SectionBreak`，`body_out` 里的 `<w:sectPr>` 会引用仅存在于 `proposed` 包中的 `rId`/页眉页脚部件，导致导出的红线 `.docx` 在 Word 中报损毁！

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_compiler/`（与消费方同 PR 引入 `EmissionLedger`，避免提前产生死代码）：
  - `body_emitter.rs` & `mod.rs`：引入 `EmissionLedger` / `BlockEmissionSpan { block_id: String, kind: String, elem_range: Range<usize>, anchor_elem: Option<usize> }` 与 `pub(crate) fn compile_docx_with_ledger(...)`，记录每个 `block_id` 对应的 `w:body` 顶层元素区间 `[start, end)` 与首个非复杂域锚点索引。
  - `tests.rs`：新增 `EmissionLedger` 单测，覆盖全部 13 种 `DocBlock` 组合（含首块 `SectionBreak` 融合、`Table` 前置 caption + 后置 spacer、`Image` + caption、`Toc` 多段域、`List` 多项）。
- `src-tauri/src/docx_patcher/redline.rs`：
  - `export_docx_redline`：改为调用 `docx_compiler::compile_docx_with_ledger` 获取 `base` 与 `proposed` 的精确 `EmissionLedger`；移除脆弱的 `map_blocks_to_body_slices` 启发式（及硬编码 `"OneDocCaption"` 判断）。
  - 部件合并器：合并 `base` 与 `proposed` 的非 `document.xml` 部件（`header*`/`footer*`/`media/*`、`word/_rels/document.xml.rels`、`[Content_Types].xml`）并重映射碰撞的 `rId`，确保 `proposed` 新增的页眉/页脚/图片资源完整进入最终红线包。
- `src-tauri/src/docx_patcher/tests.rs`（或 G4 测试）：
  - 新增回归测试：**首先复现证明** `proposed_doc` 新增含自定义 `header_text`/`footer_text` 的 `SectionBreak` 时的孤立 `rId` 缺陷，验证修复后所有 `w:headerReference` / `w:footerReference` 的 `r:id` 均在 `word/_rels/document.xml.rels` 中有对应目标且 ZIP 部件真实存在。

---

## 3. 详细技术规格

1. **利用已允许的同层依赖边**：`AGENTS.md` L2 明确允许 `docx_patcher::redline -> docx_compiler`（唯一允许的跨 L2 生产依赖边），不破坏任何 DAG 规则。
2. **Shell 前缀/后缀天然跳过**：`EmissionLedger` 仅记录正文块（`BodyFragment`）元素区间，后续接入 `NativeShell` 时，母版自带封面（prefix）与版记（suffix）天然位于区间外，无需参与块对齐与修订标红。
3. **`rId` 与媒体合并安全**：对仅在 `proposed` 新增而 `base` 不存在的 `rId`（或 `rId` 值冲突但 target 不同的情况），在重写 `prop_elements` 的 XML 片段属性后分配新 `rId` 并注册到 `document.xml.rels` 与 `[Content_Types].xml`。

---

## 4. 红线与同步要求

- 既有 G4 红线 Golden 测试必须全数通过。
- 本 PR 仅修复 `redline.rs` 的映射与部件并集 Bug，不顺带做 `.dotx` 导入逻辑。

---

## 5. 验收标准与验证命令

- [x] `EmissionLedger` 精准覆盖全部 13 类 `DocBlock` 发射片段，并被 `redline.rs` 直接消费。
- [x] 移除 `map_blocks_to_body_slices` 硬编码 `"OneDocCaption"` 启发式，完全基于 `EmissionLedger` 对齐。
- [x] 新增回归测试：`proposed_doc` 含新增带页眉/页脚的 `SectionBreak` 时，导出红线 `.docx` 关系表与部件引用 100% 完整闭环。
- [x] 运行以下命令全绿：
  - `npm run test:rust`
  - `npm run check:rust`
  - `npm run check:docs`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:compiler-ir`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:56:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e02-t02-fix-redline-ledger`, landed `55c1e61`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `55c1e61` (`typecheck`, `test:fe` 25/192, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles`, `vite build`, `test:rust` 115+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E02-T02` DONE)
- **Decisions**：`EmissionLedger` 从 `T01` 移入本任务引入，保证生产者与消费者同 PR 落地；`redline_pkg.rs` 以确定性并集与单遍 `remap_rids_in_xml` 消除孤立 `rId` 与双重写风险；待 `E02-T04` 同步 `docs/specs/STYLE_AND_OOXML.md` 行 140（`#46`）。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建，待 `E02-T01` 完成后解锁。
- `2026-12-05`：完成 `E02-T02` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`55c1e61 [fix] add EmissionLedger and union base/proposed redline parts`。

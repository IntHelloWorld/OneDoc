# E02-T04：补齐基线 OOXML 规范与公文 `gov-gbt9704` 国标页码

- **子任务 ID**：`E02-T04`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E02-T01`
- **预估体量**：~350 行 Rust + ~120 行 TS 模型与 Golden 同步

---

## 1. 目标与背景

目前 `docx_compiler` 编译出的 `.docx` 即使直接用 Microsoft Word 打开，也与现代规范 Word 文档存在明显基线差距：
1. `numbering_xml.rs::build_settings_xml` 仅在含目录或奇偶页眉时才生成，**完全缺少 `w:compat/w:compatibilityMode="15"`**，导致 Word 按历史兼容模式排版。
2. 缺少 **`word/theme/theme1.xml`**、**`word/fontTable.xml`** 与 **`w:lang w:eastAsia="zh-CN"`**，导致中文标点与字体回退容易错落到西文字体。
3. `sections.rs` 完全不写 **`w:docGrid`**（导致公文“每页 22 行 × 28 字”无法实现），且写死 `w:pgMar header="851" footer="992" gutter="0"`。
4. `gov-gbt9704` 内置预设当前仅默认 `dash + center` 页码，不符合 GB/T 9704 党政机关公文规范（奇数页居右、偶数页居左、四号仿宋 `— 1 —`），且 `src-tauri/src/docx_compiler/sections.rs#L182` 目前将偶数页页脚硬克隆为默认页脚。

---

## 2. 涉及文件与符号

- `src/types/style.ts` & `src-tauri/src/models/style.rs` & `src-tauri/src/style_store/validation.rs`：
  - `PageSetup` 校验与可选指针白名单扩展（全部为可选字段，保持向后兼容与零 `null`）：
    - `docGridType?: "none" | "lines" | "linesAndChars"`、`docGridLinePitchPt?: number`、`docGridCharSpacePt?: number`
    - `headerDistanceMm?: number`、`footerDistanceMm?: number`、`gutterMm?: number`
  - `HeaderFooterConfig` 新增可选字段：`evenFooterAlign?: string`、`evenPageNumberAlign?: string`（支持奇偶页页码分别对齐）、`pageNumberSizePt?: number`、`pageNumberFont?: string`。
  - 同步 `is_known_optional_style_pointer`（Rust & TS 对齐）与 `validate_style_profile` 几何边界检查。
- `src-tauri/src/docx_compiler/builtin_shell.rs` & `sections.rs` & `style_builder.rs`：
  - 始终发射 `word/settings.xml` 并写入 `w:compat/w:compatibilityMode="15"`（保留 `evenAndOddHeaders` 与可选 `updateFields`）。
  - 发射基础合法的 `word/theme/theme1.xml` 与 `word/fontTable.xml`（覆盖当前 `StyleProfile` 使用到的中/英字体）。
  - `write_rpr_from_spec` 与 `DocDefaults` 发射 `<w:lang w:val="en-US" w:eastAsia="zh-CN"/>`。
  - 支持在 `w:sectPr` 末尾按 `CT_SectPr` schema 顺序输出 `<w:docGrid .../>`，以及可配置的 `pgMar` `header`/`footer`/`gutter`。
  - 页脚支持独立的偶数页对齐与字号（`gov-gbt9704` 默认启用 `differentOddEven: true`，奇数页右对齐、偶数页左对齐、四号 `14pt` `— 1 —`，在 `presets.rs` 与 `stylePresets.ts` 对齐 GB/T 9704）。
- `src/presets/stylePresets.ts` & `src-tauri/src/style_store/presets.rs`：同步 4 个预设（保持 Rust/TS 预设参数完全对称）。
- `src-tauri/tests/`（G2/G1 夹具与测试）& `docs/specs/STYLE_AND_OOXML.md`：同步更新受控扩展字段与最新 Golden 期望。

---

## 3. 详细技术规格

1. **`CT_SectPr` 子元素顺序严格合规**：`<w:headerReference>` → `<w:footerReference>` → `<w:type>` → `<w:pgSz>` → `<w:pgMar>` → `<w:pgNumType>` → `<w:titlePg>` → `<w:docGrid>`，防止 Word 报 XML schema 错。
2. **可选字段零破坏**：所有新增字段在 Rust 使用 `#[serde(default, skip_serializing_if = "Option::is_none")]`，已存盘的旧 `.od` 和 `.ods` 文件在无新增字段时反序列化 100% 兼容且 `compute_style_hash` 对未设置可选字段时保持一致（同步检查 `tests/contracts/` 中指纹测试）。
3. **预设同步**：Rust `presets.rs` 与 TS `stylePresets.ts` 对 `gov-gbt9704` 的更新必须双端严格一致。

---

## 4. 红线与同步要求

- 更新 `docs/specs/STYLE_AND_OOXML.md` 记录 `compatibilityMode="15"`、`theme1.xml`、`fontTable.xml`、`w:docGrid` 与新增可选白名单指针。
- 必须确保 `compute_style_hash` / `computeStyleFingerprint` 在 Rust 与 TS 之间依然保持 Canonical JSON + SHA-256 精确一致。

---

## 5. 验收标准与验证命令

- [x] 导出的 `.docx` 必定包含 `word/settings.xml`（`compatibilityMode="15"`）、`word/theme/theme1.xml`、`word/fontTable.xml` 与 `w:lang eastAsia="zh-CN"`。
- [x] 配置 `docGrid` 后 Word 中“页面设置 -> 文档网格”正确显示行跨度与字符跨度，公文版式每页行数精确对齐。
- [x] `gov-gbt9704` 导出后在 Word 中单页页码居右、双页页码居左。
- [x] 运行以下命令全绿：
  - `npm run verify`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:engines-fix`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:56:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e02-t04-feat-baseline-ooxml`, landed `e160d20`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `e160d20` (`typecheck`, `test:fe` 25/193, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles`, `vite build`, `test:rust` 121+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E02-T04` DONE; unblocks `E02-T06`)
- **Decisions**：由原 `E02-T03` 重编号为 `E02-T04`；结合 `E02-T03` 审查备注（board `#26`）与 `#46` 文档备注，同步修正 `style_builder.rs` 与 `html_renderer.rs` `"atLeast"` 行距、53 个可选指针白名单、`docGrid` + 可配置 `pgMar`、`gov-gbt9704` 奇偶页码及 `STYLE_AND_OOXML.md`。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建，待 `E02-T01` 完成后解锁。
- `2026-12-05`：完成 `E02-T04` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`e160d20 [feat] baseline OOXML parts, docGrid, configurable pgMar, atLeast spacing, and gov-gbt9704 odd/even footers`。

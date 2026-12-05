# E02-T03：`[fix]` 修复 `docx_inspector` 样式分析三处既有缺陷

- **子任务 ID**：`E02-T03`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **PR 类型**：`[fix]`
- **前置依赖**：无
- **预估体量**：~200 行 Rust 改动 + 回归测试

---

## 1. 目标与背景

经源码审查，当前 `src-tauri/src/docx_inspector/` 存在三处独立且可在接入 `.dotx` 模板前直接根治的既有 Bug：
1. **空白模板 / 未使用样式漏提取**：`style_analysis.rs` 按正文段落采样到的 `used_style_ids` 过滤标准样式，导致几乎无正文段落的 `.dotx` 空白模板或预设了但暂未使用的标题/引用/题注样式直接丢失先验信息，且按本地化 `styleId`（如 WPS/Word 中的 `a3`、`1`、`Heading1`）猜角色容易失准。
2. **`outline.rs` 宽容匹配误判正文**：对大纲级别 `"1"` 等宽松匹配逻辑可能将非标题段落或带特定样式属性的正文误识别为 H1 标题。
3. **`styles_xml.rs` 解析丢失表格条件样式与行距语义错误**：当前解析器跳过 `<w:tblStylePr>` 导致三线表/公文表格条件样式缺失；同时将行距规则 `atLeast` 错误折叠为 `exact`（固定值），导致行高投影失真。

将此 3 项既有解析 Bug 从新功能 PR（`E02-T06`）中剥离为纯 `[fix]` PR，确保先复现、再修复，回归风险最小化。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_inspector/style_analysis.rs`：
  - 对空 `.dotx` 或 `used_style_ids` 未命中的标准角色样式，直接从 `styles.xml` 读取先验样式定义。
  - 增加按规范化 **`w:name`**（如 `Title`、`Subtitle`、`heading 1..4`、`Quote`、`Caption`、`Normal`、`Table Normal`）解析角色，不再轻信本地化 `styleId`。
- `src-tauri/src/docx_inspector/outline.rs`：
  - 收紧大纲级别 `"1"` 等级匹配规则，避免非标题段落误判为标题。
- `src-tauri/src/docx_inspector/styles_xml.rs`：
  - 补齐 `<w:tblStylePr>`（如 `firstRow`、`band1Horz` 等表格条件样式）解析。
  - 修复行距规则 `atLeast` 被折成 `exact` 的语义映射缺陷，准确区分 `exact` 与 `atLeast`（及默认 `auto`）。
- `src-tauri/src/docx_inspector/tests.rs`：
  - 先编写复现测试覆盖空壳 `.dotx` 提取、规范化 `w:name` + `"1"` 大纲边界、`tblStylePr` 解析以及 `atLeast` vs `exact` 区分。
- 若触及 `StyleProfile` 可选行距规则字段且跨前后端共享，核查并同步 `src-tauri/src/models/style.rs`、`src/types/style.ts` 与 `docs/specs/STYLE_AND_OOXML.md`。

---

## 3. 详细技术规格

1. **只修既有解析，不混入模板库新功能**：本 PR 不创建 `template_pkg/`，不改 `docx_compiler` 或 `.od` ZIP 容器（均留待 `E02-T06`）。
2. **向后兼容**：既有 13 份 G1 零-`null` IPC 夹具与现有样本分析断言必须全数保持绿色。

---

## 4. 红线与同步要求

- 遵守 `AGENTS.md` PR 类型纯度要求（纯 `[fix]` 必含针对性复现/回归测试）。
- `docx_inspector` 保持 L2 位置，禁止产生跨 `docx_compiler` 生产依赖（仅 `#[cfg(test)]` 允许同层测试引用）。

---

## 5. 验收标准与验证命令

- [x] 空正文 `.dotx` 样本可稳定解析出标准角色样式投影。
- [x] 规范化 `w:name` 优先匹配工作正常，`outline` 误判 `"1"` 用例修复通过。
- [x] `tblStylePr` 与 `atLeast` vs `exact` 回归单测全部通过。
- [x] 运行以下命令全绿：
  - `npm run test:rust`
  - `npm run check:rust`
  - `npm run verify`（若改动跨边界类型或文档）

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:inspector-fix`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e02-t03-fix-inspector-style-bugs`, landed `406a882`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `406a882` (`typecheck`, `test:fe` 24/189, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles`, `vite build`, `test:rust` 110+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E02-T03` DONE; unblocks `E02-T06` once `E02-T01` and `E02-T04` complete; follow-up `"atLeast"` compiler/HTML handling noted for `E02-T04`)
- **Decisions**：独立拆分自原 `NativeShell MVP`，保证 `[fix]` PR 粒度小且可独立回归验证；已落地 `styles.xml` 先验回退、规范化 `w:name` 优先级、收紧 `"1"` 大纲匹配、`<w:tblStylePr>` 条件表格样式与 `"atLeast"` 行距保留（`docx_compiler/style_builder.rs` 与 `pdf_exporter/html_renderer.rs` 的 `"atLeast"` 映射随 `E02-T04` 补齐）。

## 7. 进度日志（追加写）

- `2026-12-05`：从原 `NativeShell MVP` 中拆分为独立 `[fix]` 任务。
- `2026-12-05`：完成 `E02-T03` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`406a882 [fix] fix empty .dotx priors, outline level 1 matching, tblStylePr, and atLeast rule in docx_inspector`。

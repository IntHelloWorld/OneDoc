# E05：高阶文档表达力与近似兜底收敛（M3 Content Depth & Fallback Track）

For E13 and E14, expand only a capability tied to a reproducible authoring or Word export gap. Distinguish native fixed content that needs preservation from structures an author must edit. Keep P6 focused on approximate preview quality. E13 owns exact Word comparisons of final DOCX files.

- **主任务 ID**：`E05`
- **所属里程碑**：M3
- **前置依赖**：`E02-T01`（表格合并单元格等纯 AST/编译能力可提前独立启动）、`E02-T06`、`E03`、`E04`、`E08`（动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **展开条件**：按真实用户样本痛点与 M2 反馈**逐项门控拆解**，严禁无需求前置空转；展开单 PR 子任务 `T0Y-*.md` 时同步登记至 [BOARD.md](../../BOARD.md) 并将本主任务改为 `TODO`

## Confirmed gaps

The E14-T22 preflight reproduced expression gaps across the retained inputs. [T01](./T01-fix-emphasis-resets.md) preserves explicit inline resets. [T02](./T02-feat-cell-spacing.md) carries typed paragraph spacing and preferred widths in table cells. [T03](./T03-fix-section-stories.md) scopes source header and footer validation to each section. [T04](./T04-feat-paragraph-borders.md) covers missing paragraph rules in the first detached output. [T05](./T05-fix-cell-alignment.md) preserves inherited cell alignment independently of adjacent cells. [T06](./T06-fix-source-typography.md) fixes inherited body typography on the desktop path using the pinned original. [T07](./T07-feat-table-style.md) resolves inherited native table styles. [T08](./T08-feat-highlight-reset.md) retains explicit highlight resets. [T09](./T09-feat-line-spacing.md) preserves line-based paragraph spacing. [T10](./T10-feat-paragraph-capacity.md) sizes the ordinary paragraph dictionary for long documents. [T11](./T11-feat-script-emphasis.md) preserves independent complex-script emphasis. [T12](./T12-fix-equivalent-runs.md) joins equivalent adjacent text without losing formatting or blank space. [T13](./T13-fix-table-border-none.md) keeps Word table and cell border values `none` and `nil` distinct. The other candidates below remain conditional. These changes do not authorize dropping unsupported content or accepting a partial document as proof.

---

## 1. 目标与用户价值

按 M2 真实业务文档反馈，按需补齐高复杂度文档结构（学术论文、大型标书、规范技术报告），并将无 Office 环境的近似兜底体验收敛至可量化水位：
1. **`exportMode: "native"` Word 原生多级标题编号**：标题样式链接多级列表 + 纯 Rust `lvlText` 求值器同构锁定。
2. **高阶行内/列表/学术结构**：上下标、删除线、超链接、多级嵌套列表、脚注 `<fn>` 与 `SEQ` 自动题注。
3. **表格合并单元格（`colspan`/`rowspan`）**：全链路解析、编译、校准与渲染。
4. **LaTeX → OMML 原生公式**：前端 `temml` + 未修改 `mathml2omml` 生成缓存 `.omml`，Rust 零 JS/GPL 依赖白名单嵌入。
5. **Style Studio 高级版式控制面板**：将后端已支持的 `docGrid`、水印、`STYLEREF` 与完整 `TableStyleSpec` 控件暴露到 UI（**与 OMML 公式分拆为互不耦合的独立 PR**）。
6. **本地 `check:fidelity` 保真度回归与 `docx-preview` 定向收口**：按语料实测定量管控，严格不重写排版引擎。

---

## 2. 按需门控清单（展开时须按独立纯 PR 拆建）

> 以下 7 项高度解耦；启动任一项时从本清单拉出独立 `T0Y-*.md` 并写入 `BOARD.md`：

1. **`P1 [feat]` Word 原生多级标题编号（前置依赖：`E02-T06`）**：
   - 补齐 `docs/specs/STYLE_AND_OOXML.md` §4.2 `HeadingNumbering` 规范中未实现的 `HeadingNumbering.exportMode: "native"`：按 Word/Pandoc 标准生成链接 `Heading1..4` 的 `multilevel` `abstractNum`（`decimal`/`chineseCounting`/`isLgl`）、不编号项写 `<w:numId w:val="0"/>` 抑制、对超出 OOXML `w:lvlText` 表达力的规则显式报错拒绝静默降级；在 `docx_compiler` 复用 `NativeShell` 多级编号时不重复注入标题文本前缀。
   - **纯 Rust `lvlText` 求值器**：独立解析编译后的 `numbering.xml` + `styles.xml` + `document.xml`，断言对 5 个 `ADR-0004` 共享 numbering 夹具的输出与 `compute_heading_display` 100% 一致；严格维持 `One DOCX`（预览/导出同源）。
2. **`P2 [feat]` ODXML 富文本行内扩展、嵌套列表、脚注与 SEQ 题注（建议拆为 2 个小 PR；前置依赖：`E04` `<od-fields>`/slots）**：
   - 行内/列表：`TextRun` 可选扩展 `superscript`/`subscript`（互斥）/`strike`/`href`（仅放行 `http://`/`https://`/`mailto:`/`#anchor`，剥除 `javascript:`/`file:`/UNC），以及多级 `List` `level 0..3`；**动手前必先核查 Golden Fixture 05 与 `docs/specs/OD_FORMAT_AND_ODXML.md` 中关于剥除历史表现型行内标签的规范**（确认是否改用专有 `<od-strike>` 以零破坏 `01`–`18` 夹具）。
   - 学术/专业：`word/footnotes.xml` 脚注 `<fn>` 与 `SEQ` 域自动题注（配合 `E03` `fieldCacheHints` 收敛真实序号）；新增 Fixture `19` / `20`，保持 `DocBlock` 13 变体锁定（或走完整 `INV-3` 变更流程）。
3. **`P3 [feat]` 表格合并单元格 `colspan` / `rowspan` 全链路（松弛前置依赖：仅需 `E02-T01`）**：
   - ODXML 采用 `<td colspan rowspan>`/`<th ...>`，内部 AST 维持矩形网格 + 稀疏 `cellSpans`（无合并时零 diff，严格兼容 Fixture 09 与 16 不齐行补齐）；`docx_compiler/table_renderer.rs` 生成 `<w:gridSpan>` / `<w:vMerge>` + `<w:cantSplit/>`；`docx_inspector` 保留合并及顺带修复 `src-tauri/src/docx_inspector/ast_import.rs` 中将 `colWidths`/`colAligns`/`headerRuns`/`rowRuns` 全置 `None` 的降维缺陷；更新 `BlockContent`/`BlockInlineEditor`/`docLinter` 并新增 Fixture `21-table-merged-cells.xml`。
4. **`P4 [feat]` LaTeX → OMML 原生数学公式嵌入（独立 PR，与 Style Studio UI 分离；前置依赖：`E02-T01`）**：
   - 前端引入 `temml`（MIT，Chromium 原生 MathML 画布渲染）+ 未修改的独立包 `mathml2omml`（LGPL-3，严禁魔改并保留开源归因）计算并缓存 `.od` 内 `assets/math/<sha256_16>.omml`；Rust 侧 `quick-xml` 仅白名单放行 `m:*` 与安全 `w:rPr`（严禁 `<!DOCTYPE>`/`<!ENTITY>`）并在 `word/document.xml` 声明 `xmlns:m` 原生嵌入 `<m:oMath>` / `<m:oMathPara>`，保持纯 Rust 零 C/JS 依赖。
5. **`P5 [feat]` 模板工作室高级版式面板（独立 PR，与 OMML 分离；前置依赖：`E02-T04`, `E02-T06`, `E08`）**：
   - 在 `E08` 全屏模板工作室右侧检查器的 `PageAndHeaderTab.tsx` 补齐 `w:docGrid`（含国标 `22×28` 一键预设）、页眉页脚边缘距、`gutter` 装订线、`STYLEREF 1` 动态章眉与斜向水印控件；在 `NumberingAndTableTab.tsx` 补齐 `TableStyleSpec` 其余 4 个字段（`borderColor`/`headerTextColor`/`zebraBg`/`cellPaddingPt`）。
6. **`P6 [feat]` 本地 `check:fidelity` 语料与 `docx-preview` 4 项定向收口（前置依赖：`E03` LayoutMap）**：
   - 新增开发者脚本 `scripts/check-fidelity.mjs`（`npm run check:fidelity`，不捆绑进无头基础 CI）：统计 8–10 份语料对比本机 Word `LayoutMap` 的总页数一致率与块页码命中率。
   - **严格限额 4 项 `docx-preview` 小补丁**：`parseFont` `eastAsiaTheme`/`hAnsi`、修复 `atLeast` 行距 `min-height`、外部只读 `.docx` `ignoreLastRenderedPageBreak: false`、透传 `experimental` / `renderChanges` / `renderComments`；**`src/lib/paginator/` 保持冻结**；设置页提供可选便携 LibreOffice/WPS 路径探测（绝不打入安装包）。
7. **`P7 [feat]` 从 `E04` 延后的模板高阶表达项（独立按需拆立；前置依赖：`E04` MVP 及真实多模板痛点样本）**：
   - **模板段落样式（精简版 `<p role="...">`）**：仅在至少 2 份真实业务模板证实需在自由正文内反复新增专属用途段落（如主送机关、落款、附件说明）时立项；UI 统一叫“段落样式”（不暴露 `role` 术语），采用封闭语义词表经 `DotxRoleMap` 映射至模板原生 `w:name`（支持重名歧义提示与重绑，不改动 `StyleProfile` 与 `compute_style_hash`，不预占 18 号块级夹具）。
   - **正文内联动态字段 `<od-field/>`、带图片段（`snippets` 内嵌 `assets/*` 资产随行）与多插槽中间固定原生页**：正文中间插入原生固定页须另立多插槽/逻辑锚点 ADR，不绑死物理页码。

---

## 3. 跨边界红线与归档标准

- **Golden 保护红线**：扩展特性一律新增 Fixture `19+`，严禁修改 `01`–`18` 号夹具；`P4`（OMML）与 `P5`（Style Studio UI）**必须各自拆为纯独立 PR**。
- **许可与包体积边界**：`mathml2omml`（LGPL-3）必须保持独立未修改外部依赖并仅由前端调用，Rust 后端不得引入 JS/GPL 依赖；安装包严禁默认捆绑 LibreOffice。
- **归档退出条件**：按痛点筛选实施的所有展开子任务在 `BOARD.md` 达 `DONE`，`npm run verify` 全绿；归档时整目录移至 `archive/<YYYY-MM>-E05-rich-content-and-fallback/`。

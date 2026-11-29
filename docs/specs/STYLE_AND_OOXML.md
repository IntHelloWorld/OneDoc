# OneDoc 样式契约、多级编号与 OOXML 编译/修订规范

> 本文档是 OneDoc 样式契约（`StyleProfile` / `.ods` / RFC 6901 Overrides）、4 套内置预置、标题多级自动编号状态机以及 Rust OOXML 编译/逆向分析/无损修订引擎红线的**唯一真相源（SSOT）**，核验基线为 [style.ts](../../src/types/style.ts)、[models/style.rs](../../src-tauri/src/models/style.rs)、[style_store/mod.rs](../../src-tauri/src/style_store/mod.rs)、[style/overrides.ts](../../src/lib/style/overrides.ts)、[stylePresets.ts](../../src/presets/stylePresets.ts)、[numbering/index.ts](../../src/lib/numbering/index.ts)、[numbering/mod.rs](../../src-tauri/src/numbering/mod.rs)、[docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs)、[docx_inspector/mod.rs](../../src-tauri/src/docx_inspector/mod.rs) 与 [docx_patcher/mod.rs](../../src-tauri/src/docx_patcher/mod.rs)。`.od` 容器与 ODXML 语法请见 [OD_FORMAT_AND_ODXML.md](./OD_FORMAT_AND_ODXML.md)。

---

## 1. `StyleProfile` 全字段 Schema 与几何校验不变量

### 1.1 顶层结构与 `.ods` 包装格式

- **`StyleProfile`** 顶层字段：`id`（模板唯一标识）、`name`、`description`、`category`（`"report" | "gov" | "academic" | "bid" | "custom" | string`）、`schemaVersion?`（可选正整数，当前版本为 `1`），以及 6 大配置段：`page`、`headerFooter`、`colors`、`typography`、`numbering`、`table`。
- **`OdStyleFile`（`.ods` 文件外壳）**：`{ "format": "onedoc-style", "schemaVersion": 1, "profile": StyleProfile }`。

### 1.2 六大配置段全字段定义

| 配置段 / 类型 | 字段清单（`*` 表示可选字段） | 取值约束与不变量 |
| :--- | :--- | :--- |
| **`page`** (`PageSetup`) | `size`, `widthMm`, `heightMm`, `marginTopMm`, `marginBottomMm`, `marginLeftMm`, `marginRightMm` | `size` 支持 `A4`/`B5`/`Letter` 等；要求 `widthMm > 0`、`heightMm > 0`、四边距 `≥ 0`，且 **`marginLeftMm + marginRightMm < widthMm`**、**`marginTopMm + marginBottomMm < heightMm`** |
| **`headerFooter`** (`HeaderFooterConfig`) | `showHeader`, `headerText`, `headerBorderBottom`, `showFooter`, `footerText`, `showPageNumber`, `pageNumberFormat`, `pageNumberAlign`, `differentFirstPage*`, `differentOddEven*`, `evenHeaderText*`, `firstPageHeaderText*`, `firstPageFooterText*` | `pageNumberFormat`: `"plain" \| "dash" \| "of_total"`；`pageNumberAlign`: `"left" \| "center" \| "right"`；后 5 个可选字段支持首页不同与奇偶页不同页眉页脚 |
| **`colors`** (`ColorPalette`) | `primary`, `accent`, `text`, `muted`, `border`, `tableHeaderBg`, `tableZebraBg`, `calloutBg` | 支持 `#RRGGBB` / `#RGB` / `"transparent"` / `"none"` |
| **`typography`** (`TypographySet`) | **11 个语义角色**：`title`, `subtitle`, `h1`, `h2`, `h3`, `h4`, `body`, `quote`, `caption`, `tableHeader`, `tableCell` | 每个角色均由下方 `TextStyleSpec` 描述 |
| **`TextStyleSpec`**（单角色规格） | `fontZh`, `fontEn`, `sizePt`, `bold`, `italic`, `color`, `align`, `lineSpacingRule`, `lineSpacingValue`, `spaceBeforePt`, `spaceAfterPt`, `firstLineIndentChars`, `keepWithNext*`, `borderBottom*`, `backgroundColor*` | `align`: `"left" \| "center" \| "right" \| "justify"`；`lineSpacingRule`: `"multiple" \| "exact"`；要求 `sizePt > 0`、`lineSpacingValue > 0`、`spaceBeforePt/spaceAfterPt/firstLineIndentChars ≥ 0` |
| **`numbering`** (`HeadingNumbering`) | `enabled`, `h1Pattern`, `h2Pattern`, `h3Pattern`, `h4Pattern`, `schemeId*`, `suffix*`, `unnumberedTitles*`, `exportMode*` | `schemeId`: `"none" \| "gov" \| "academic" \| "chapter" \| "custom"`；`suffix`: `"none" \| "space"`；`exportMode`: `"text" \| "native"`（默认 `"text"`）；占位符支持 `{n1}..{n4}` 与 `{zh1}..{zh4}` |
| **`table`** (`TableStyleSpec`) | `style`, `borderColor`, `headerBg`, `headerTextColor`, `zebraBg`, `repeatHeader`, `cellPaddingPt` | `style`: `"three_line" \| "zebra" \| "grid"`；要求 `cellPaddingPt ≥ 0` |

---

## 2. `<app_data_dir>/styles/*.ods` 全局样式库与 RFC 6901 Overrides 隔离机制

### 2.1 本机全局样式库（`.ods`）

- **存储路径**：`<app_data_dir>/styles/<styleId>.ods`（由 `style_store::app_styles_dir` 解析，UTF-8 缩进 JSON + 尾换行，单文件上限 `MAX_ODS_FILE_BYTES = 5 MiB`）。历史旧版工作区 JSON 与旧 `localStorage` 样式仅在 `migrate_legacy_styles` 执行一次性只读导入迁移（绝不覆盖已安装的同名 `.ods`）。
- **防误导入 LibreOffice `.ods` 校验**：`parse_ods_file` 强制拒绝 ZIP 魔数头（`PK\x03\x04`、`PK\x05\x06`、`PK\x07\x08`）、任意 NUL 字节、非 UTF-8、非 `{` 开头 JSON、`format != "onedoc-style"` 或 `schemaVersion < 1`。
- **模板 ID 合法性（`validate_style_id`）**：长度 **1–128** 字符，仅允许 ASCII `[A-Za-z0-9_-]`，拒绝 `..`/`/`/`\`/`\0` 及 Windows 保留文件名（`CON`/`PRN`/`AUX`/`NUL`/`COM1–9`/`LPT1–9`）。导入外部 `.ods` 时若与 4 个内置预置 ID 冲突，自动重命名为 `custom-<id>-<6位hex>` 并设 `category = "custom"`，防止遮蔽内置预置。（注：Phase 1 `PR-1a` 修复 TS `sanitizeStyleId` 截断 96 字符且漏 Windows 保留名的 B10 漂移。）
- **原子落盘**：`save_installed_style` 与 `export_style_ods` 均经 `atomic_write`（同目录 UUID 临时文件 + `sync_all()` + `fs::rename`）写入。

### 2.2 模板快照 + RFC 6901 Overrides 文档级隔离

每份 `.od` 文档将“全局模板快照（`style.json`）”与“当前文档微调（`overrides.json`）”彻底分离，编辑单篇文档微调参数不会污染本机全局 `.ods` 模板库：

1. **扁平指针格式**：`overrides.json` 为 `Record<string, unknown>`（Rust `BTreeMap<String, serde_json::Value>`），键为 RFC 6901 JSON Pointer（如 `"/headerFooter/headerText"`、`"/typography/body/sizePt"`、`"/numbering/unnumberedTitles"`）。
2. **RFC 6901 转义与安全守卫**：编码时 `~` → `~0`、`/` → `~1`；解码时**必须先 `~1` → `/` 再 `~0` → `~`**（如 `/~01` 解为 `~1` 而非 `/`）；拒绝无前导 `/`、非法 `~` 转义序列及原型链污染键（`__proto__`/`constructor`/`prototype`）；数组一律整值替换不做深合并。
3. **已知可选字段白名单（`is_known_optional_style_pointer`）**：由于模板快照序列化会省略 `None`/`undefined` 可选字段，双端维护一致的已知可选指针白名单（`/schemaVersion`、`/headerFooter/{5可选字段}`、`/numbering/{4可选字段}`、`/typography/<11角色>/{keepWithNext,borderBottom,backgroundColor}`），允许覆写原本省略的合法可选字段而不误判为孤儿路径。
4. **孤儿容错与合成校验**：路径不存在的孤儿指针宽容收集入 `warnings`/`orphanPointers` 不崩溃；合并后执行 `validate_style_profile` 校验几何与排版不变量（Phase 1 `PR-1a` 补齐 TS `applyStyleOverrides` 字段类型校验 — B10）。
5. **模板升级冲突检测与跨端确定性指纹**：
   - `compute_style_hash`（Rust）与 `computeStyleFingerprint`（TS）对 `StyleProfile` 做递归键排序 Canonical JSON（整值浮点如 `210.0` 输出 `210`、`-0.0` 输出 `0`，省略 `None`/`undefined`）后计算纯 Rust / 纯 TS FIPS 180-4 SHA-256（64 位小写 hex），写入 `manifest.json.templateHash`；
   - 当本机全局模板更新导致指纹变化时，`detectTemplateUpgradeConflicts` 精确识别“模板已变更且与用户文档覆写冲突”的指针供用户选择保留或采纳新版。

---

## 3. 四套内置预置样式规格对比（`stylePresets.ts`）

内置预置定义于 [stylePresets.ts](../../src/presets/stylePresets.ts)（`BUILTIN_STYLE_PRESETS`，`CURRENT_STYLE_SCHEMA_VERSION = 1`），默认免编号一级标题名单 `DEFAULT_UNNUMBERED_TITLES = ["摘要", "目录", "参考文献", "致谢", "附录"]`，中文字号表覆盖初号 `42pt` 至六号 `7.5pt`。

| 样式 ID | 名称与类别 | 页边距 (上/下/左/右 mm) | 正文字体与字号 | 行距与首行缩进 | 标题自动编号配置 | 表格风格 | 页眉页脚默认 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`modern-report`** | 现代技术/商业报告 (`report`) | A4 `25.4 / 25.4 / 28 / 28` | 微软雅黑 + Calibri · `10.5pt` | `1.5` 倍 · `0` 字符 | **`enabled: false`**（`schemeId: "none"`，默认不自动编号；预设模板 `{n1}. ` / `{n1}.{n2} ` ...） | `zebra`（表头 `#1E3A8A` 白字） | 页眉开（底线）；页脚开 + `of_total` 右对齐 |
| **`gov-gbt9704`** | 党政机关公文 GB/T 9704 (`gov`) | A4 `37 / 35 / 28 / 26` | 仿宋_GB2312 + Times New Roman · `16pt` (三号) | 固定 `28pt` · `2` 字符 | **`enabled: true`**（`schemeId: "gov"`, `suffix: "none"`: `{zh1}、` / `（{zh2}）` / `{n3}.` / `（{n4}）`） | `grid`（纯黑线、透明底） | 页眉关；页脚开 + `dash`（`— PAGE —`）居中 |
| **`academic-thesis`** | 高校学术论文模板 (`academic`) | A4 `25 / 25 / 30 / 25` | 宋体 + Times New Roman · `12pt` (小四) | 固定 `20pt` · `2` 字符 | **`enabled: true`**（`schemeId: "academic"`, `suffix: "space"`: `{n1} ` / `{n1}.{n2} ` / `{n1}.{n2}.{n3} ` / `({n4}) `） | `three_line`（纯黑标准三线表） | 页眉开（底线）；页脚开 + `plain` 居中 |
| **`bid-proposal`** | 招投标书 / 商务方案 (`bid`) | A4 `25.4 / 25.4 / 25.4 / 25.4` | 宋体 + Calibri · `11pt` | `1.5` 倍 · `2` 字符 | **`enabled: true`**（`schemeId: "chapter"`: `第{zh1}章 ` / `{n1}.{n2} ` / `{n1}.{n2}.{n3} ` / `（{n4}）`） | `grid`（表头 `#0F4C81` 白字） | 页眉开（底线）；页脚开 + `of_total` 右对齐 |

---

## 4. 标题多级自动编号状态机与 OD-1 B 跨端演进

### 4.1 确定性状态机规则（`computeHeadingNumberingPlan`）

1. **四级计数器 `[c1, c2, c3, c4]`**：初始全 0；遇到参与编号的 `level = k`（`1..4`）标题时，`c[k-1] += 1` 并将所有更深层级 `c[k..4]` 清零。
2. **模板格式化与中文数字**：支持 `{n1}..{n4}`（阿拉伯数字）与 `{zh1}..{zh4}`（`toChineseNumeral`，覆盖 `1..999`，10–19 为 `十`–`十九`，百位含零如 `一百零五`）；若配置 `suffix: "space"` 则确保单尾空格，`suffix: "none"` 则去除尾空格。
3. **受管层级规则**：某级 pattern 为空串（`""`）时属**非受管层级**——其计数器仍随结构前进/清零，但保留原 `numPrefix` 与 `text` 原样输出（不改写、不剥离、不报合规错）。
4. **免编号判定优先级与子树传播（`inUnnumberedH1`）**：
   - `heading.numbered === false` → 强制免编号（若为 H1，置 `inUnnumberedH1 = true`）；
   - `heading.numbered === true` → 强制参与编号（覆写免编号名单；若为 H1，置 `inUnnumberedH1 = false`）；
   - `level === 1` 且匹配 `numbering.unnumberedTitles`（未配置时回退默认正则 `NON_NUMBERED_HEADING_RE`，如摘要/Abstract/目录/参考文献/致谢/附录/附件；其中“引言”在未配置名单且带显式前缀时保留编号）→ 免编号并置 `inUnnumberedH1 = true`；
   - `level > 1` 且处于 `inUnnumberedH1 === true` 作用域内 → 继承免编号，不递增计数器，直至遇到下一个参与编号的 H1。
5. **防误拆保护与交叉引用检测**：
   - 手写前缀剥离（`stripAutoNumberingPrefix` / `splitHeadingNumPrefix`）严格保护 4 位年份（`2024年工作总结`）、小数/量词（`3.5亿元`、`3 大优势`）与无分隔符词组（`一带一路建设`、`第一阶段目标`）；
   - `checkHeadingNumberingCompliance` 与 `findReferencesToChangedNumbers` 扫描段落/引用/列表/表格中的中英文章节引用（忽略书名号 `《...》` 紧邻的外部法条/文献引用），输出 `heading-manual-prefix` 与 `stale-cross-reference` 诊断。

### 4.2 跨端现状与 OD-1 B 落地状态

- **OD-1 B 前后端原生同构已完成**：Rust L1 原生编号引擎 [src-tauri/src/numbering/mod.rs](../../src-tauri/src/numbering/mod.rs)（`numerals` / `parser` / `plan` / `cross_ref`）已全面接入 `docx_compiler.rs` 与 `docx_patcher::export_docx_redline`（旧死代码 `format_heading_number` 已彻底删除）；TS 侧已拆分至 [src/lib/numbering/index.ts](../../src/lib/numbering/index.ts)（`patterns` / `planner` / `crossReferences`），双端由 5 组共享夹具 `src-tauri/tests/fixtures/numbering/*.json`（[numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs)）锁死语义一致（`exportMode: "native"` 两端仍保持未实现）。
- **彻底废除前置注入**：前端 [documentApi.ts](../../src/lib/tauri/documentApi.ts) 中的临时 `prepareDocForCompile()` 已于 Phase 3 彻底移除，`exportDocx` / `exportDocxRedline` / `exportPdf` / `compileOdPreviewBase64` 均直接传递原始 `DocDocument` 给 Rust 原生计算编号。

---

## 5. OOXML 编译、逆向分析与无损修订红线

### 5.1 确定性 OOXML 编译器（`docx_compiler.rs`）

#### （1）包结构（6 固定部件 + 动态扩展部件）
`compile_docx_bytes_with_assets_with_compression` 写入 **6 个固定部件**（`[Content_Types].xml`、`_rels/.rels`、`word/_rels/document.xml.rels`、`word/styles.xml`、`word/numbering.xml`、`word/document.xml`）及 `manifest.extra_entries` 动态部件：
- 按分节内容去重生成的 `word/headerN.xml`、`word/footerN.xml`（首页不同 / 奇偶页不同按需追加）；
- 内嵌图片 `word/media/imageN.{ext}`；
- 当文档含 `Toc` 块或启用 `differentOddEven` 时动态生成 `word/settings.xml`（写入 `<w:updateFields w:val="true"/>` 与 `<w:evenAndOddHeaders/>`）。

#### （2）物理单位换算表

| 源单位 | OOXML 目标属性 | 换算公式 |
| :--- | :--- | :--- |
| 毫米 (`mm`) | `w:pgSz` / `w:pgMar` (TWIPS) | `(mm * 56.6929133858).round()` |
| 磅 (`pt`) | `w:spacing` / `w:ind` / `w:tblCellMar` (TWIPS) | `(pt * 20.0).round()` |
| 磅 (`pt`) | `w:sz` / `w:szCs` (Half-points) | `(pt * 2.0).round()` |
| 磅 (`pt`) | 边框粗细 `w:sz` (1/8 pt) | `(pt * 8.0).round()`（例：1.5pt = `12`，0.75pt = `6`，0.5pt = `4`） |
| 字符数 (`chars`) | `w:ind w:firstLineChars` + `w:firstLine` | `(chars * 100.0).round()`，同时输出兼容 `pt_to_twips(chars * size_pt)` |
| 倍数 (`multiple`) | `w:spacing w:line` (`w:lineRule="auto"`) | `((multiple * 240.0).round()).max(240)` |
| 毫米 / 像素 (`mm`/`px`) | 图片 `wp:extent` / `a:ext` (EMU) | `mm * 36000`；未指定 `widthMm` 时按 96 DPI `px * 9525`，按比例夹紧至版心 `[36000, max_emu]` |

#### （3）核心映射细节与编译器红线
- **中西文字体四槽分离**：`<w:rFonts>` 同时写入 `w:ascii`/`w:hAnsi`/`w:cs`（`fontEn`，代码块为 `Consolas`）与 `w:eastAsia`（`fontZh`）。
- **内置样式与大纲级别**：`word/styles.xml` 输出 `Normal`（默认）、`OneDocTitle`、`OneDocSubtitle`、`Heading1`–`Heading4`（分别附 `<w:outlineLvl w:val="0..3"/>`）、`OneDocQuote`、`OneDocCaption`。
- **列表编号重启**：`word/numbering.xml` 中 `abstractNum 0`（圆点 `•`）对应 `numId="1"`；`abstractNum 1`（十进制 `%1.`）为每个有序列表分配独立 `numId="2", "3", ...` 并加 `<w:lvlOverride><w:startOverride w:val="1"/></w:lvlOverride>`，确保多段有序列表各自从 1 重新编号。
- **表格 3 风格**：`three_line`（顶底 `sz=12`、去左右内框、仅表头底 `sz=6`）、`zebra`（顶底 `sz=6`、`insideH sz=4`、奇数数据行底色）、`grid`（全框 `sz=4`）；全部行带 `<w:cantSplit/>`，表头按 `repeatHeader` 加 `<w:tblHeader/>`；表格后固定追加 1 个空距 `<w:p>`（`after="120"`）防止相邻表格在 Word 中合并。
- **多分节、页眉页脚与域代码**：首个 `SectionBreak` 位于文档最前时直接配置 Section 0（`breakType = None`）；非末节将 `<w:sectPr>` 写入段落 `<w:pPr>`，末节写入体级 `<w:sectPr>`（`w:pgMar` 固定 `header="851" footer="992" gutter="0"`）；`header_text` / `footer_text` 严格区分 `Some("")`（显式清空）与 `None`（继承模板）；页码与目录采用标准 Word 域代码（`PAGE` / `NUMPAGES`、`TOC \o "1-N" \h \z \u` + `w:dirty="true"` + 静态预览行）。
- **不可破坏红线**：
  1. **严禁擅自改动 `w:body` 元素发射顺序**（尤其是表格后空距段与首节融合顺序），`docx_patcher::export_docx_redline` 依赖该精确映射（由 G2 + G4 黄金测试共同守护）；
  2. **破环纪律**：Phase 2 已将图片策略与 OOXML 公共原语抽至 `common::image` 与 `ooxml/*`，`docx_compiler` 零依赖 `od_format`；
  3. **BMP 支持**：`common::image` 已完整支持 BMP 魔数与 DIB 尺寸头（12B/≥40B、正负高度）解析并由 `docx_compiler` 共用。

### 5.2 范文逆向样式分析与 AST 导入（`docx_inspector.rs`）

- **双阶段统计聚类流程**：`analyze_docx_styles` 解析 `theme1.xml`（主题色/字体与 HSL 亮度调制）、`styles.xml`、`numbering.xml`、页眉页脚与正文段落/表格 → 生成确定性排序的 `InferredRoleCluster`（`cluster-N`、推荐角色、置信度、样本段落与推断编号模板）→ 用户在 `StyleRoleMappingModal` 确认后调用 `apply_role_mapping_to_profile` 或 `import_docx_to_ast_with_mapping`。（`extract_docx_style_profile` 为薄包装；旧零调用 `import_docx_to_ast` 按 OD-2 A 在 Phase 1 退役。）
- **样式继承链解析（`resolve_style_from_start`）**：内置 `visited: HashSet` 防 `basedOn` 循环死链，**最多向上追溯 10 层**并衔接 `__doc_default__`，按 `DocDefaults → Base → Child` 顺序合并。
- **安全读入限额与图片分类**：单 XML ≤ 16 MiB、总 XML ≤ 64 MiB、单图 ≤ 24 MiB、总图 ≤ 256 MiB；魔数优先识别 PNG/JPEG/GIF/WebP/BMP，显式识别并告警跳过不支持的 `EMF`/`WMF`/`SVG`。
- **红线**：`cluster-N` 聚类顺序与 ID 必须保持确定性（由 G3 黄金测试锁死）。

### 5.3 存量无损外科修订与 AST 红线导出（`docx_patcher.rs`）

#### （1）存量 `.docx` 字节保留式修订（`inspect_docx_paragraphs` + `patch_docx`）
- 扫描 `word/document.xml` 各 `<w:p>` 的原始字节起止偏移，仅重写受操作影响的段落区间并直接切片拼接回原文；未修改的 ZIP 条目（主题、SmartArt、宏、媒体、页眉页脚等）**逐字节原样复制**。
- 支持 5 种 `DocxPatchOperation`（`asTrackChange` 默认 `true`，使用 CJK 感知 token LCS 差异，DP 上限 `n * m <= 400_000`）：
  1. `replace_paragraph`：保留原 `<w:pPr>`、首个 `<w:rPr>` 与非文本绘图/域 runs，差异写入 `<w:ins>` / `<w:del>`；
  2. `find_replace`：支持全量或指定 1-based `occurrence` 替换；
  3. `insert_after`：克隆原段落 `<w:pPr>` 时**必须剥离 `<w:sectPr>`**（防止误分裂分节），可选指定 `styleId`；
  4. `delete_paragraph`：修订模式写入 `<w:pPr><w:rPr><w:del.../></w:rPr></w:pPr>` 与 `<w:delText>`；硬删除模式若目标为表格单元格 `<w:tc>` 内**最后唯一段落**，**必须保留空 `<w:p>` 占位**并报 warning，防止 Word 报文件损坏；
  5. `add_comment`：优先按 `targetText` 跨 `<w:r>` 切分挂载 `<w:commentRangeStart/End>` + `<w:commentReference>`，无法精确切分时降级挂整段并报 warning，同时原子维护 `word/comments.xml`、`word/_rels/document.xml.rels` 与 `[Content_Types].xml`。
- **安全红线**：`inspect_docx_paragraphs` 与 `patch_docx` 已统一经 [common/zip_guard.rs](../../src-tauri/src/common/zip_guard.rs) 执行 Zip-Slip 与解压字节上限校验。

#### （2）AST 红线对比导出（`export_docx_redline`）
- 分别调用 `docx_compiler::compile_docx_bytes_with_assets` 编译 `base_doc` 与 `proposed_doc`，按 `DocBlock` 与 `w:body` 顶层元素切片一一映射，经块 ID + CJK Bigram Dice 相似度对齐后，生成带 Word 原生 `<w:ins>` / `<w:del>` 修订痕迹的 `.docx`（支持段落、标题、列表逐项与表格逐行红线）。
- **演进红线**：按 **OD-3 B**，`export_docx_redline`（及 `export_pdf`）已补齐可选 `od_path: Option<String>` 以端到端渲染 `.od` 内嵌图片；Phase 4 已将块摘要全面替换为强类型穷举 `match DocBlock`（`docx_patcher/alignment.rs::summarize_block`）。

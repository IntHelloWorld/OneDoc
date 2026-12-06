# OneDoc Style Contracts, Heading Numbering & OOXML Specification

> This document is the **Single Source of Truth (SSOT)** for OneDoc's style contracts (`StyleProfile` / `.ods` / RFC 6901 overrides), 4 built-in presets, isomorphic multi-level heading numbering state machine, and Rust OOXML compilation / reverse inspection / lossless patching invariants. Verified against [style.ts](../../src/types/style.ts), [models/style.rs](../../src-tauri/src/models/style.rs), [style_store/mod.rs](../../src-tauri/src/style_store/mod.rs), [style/overrides.ts](../../src/lib/style/overrides.ts), [stylePresets.ts](../../src/presets/stylePresets.ts), [numbering/index.ts](../../src/lib/numbering/index.ts), [numbering/mod.rs](../../src-tauri/src/numbering/mod.rs), [docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs), [docx_inspector/mod.rs](../../src-tauri/src/docx_inspector/mod.rs), and [docx_patcher/mod.rs](../../src-tauri/src/docx_patcher/mod.rs). For `.od` packaging and ODXML syntax, see [OD_FORMAT_AND_ODXML.md](./OD_FORMAT_AND_ODXML.md).

---

## 1. `StyleProfile` Schema & Geometric Validation Invariants

### 1.1 Top-Level Structure & `.ods` Wrapper

- **`StyleProfile` top-level fields:** `id` (unique template identifier), `name`, `description`, `category` (`"report" | "gov" | "academic" | "bid" | "custom" | string`), `schemaVersion?` (optional positive integer; current version is `1`), and 6 configuration sections: `page`, `headerFooter`, `colors`, `typography`, `numbering`, `table`.
- **`OdStyleFile` (`.ods` envelope):** `{ "format": "onedoc-style", "schemaVersion": 1, "profile": StyleProfile }`.

### 1.2 Configuration Section Schemas (`*` = Optional)

| Section / Type | Fields | Constraints & Invariants |
| :--- | :--- | :--- |
| **`page`** (`PageSetup`) | `size`, `widthMm`, `heightMm`, `marginTopMm`, `marginBottomMm`, `marginLeftMm`, `marginRightMm`, `docGridType*`, `docGridLinePitchPt*`, `docGridCharSpacePt*`, `headerDistanceMm*`, `footerDistanceMm*`, `gutterMm*` | `size` supports `A4`, `B5`, `Letter`, etc.; `docGridType`: `"none" \| "lines" \| "linesAndChars"`; MUST satisfy `widthMm > 0`, `heightMm > 0`, margins `>= 0`, `gutterMm >= 0`, `headerDistanceMm / footerDistanceMm in [0, heightMm)`, **`marginLeftMm + marginRightMm + gutterMm < widthMm`**, **`marginTopMm + marginBottomMm < heightMm`**, `docGridLinePitchPt > 0`, and `docGridCharSpacePt >= 0` |
| **`headerFooter`** (`HeaderFooterConfig`) | `showHeader`, `headerText`, `headerBorderBottom`, `showFooter`, `footerText`, `showPageNumber`, `pageNumberFormat`, `pageNumberAlign`, `differentFirstPage*`, `differentOddEven*`, `evenHeaderText*`, `evenFooterAlign*`, `evenPageNumberAlign*`, `firstPageHeaderText*`, `firstPageFooterText*`, `pageNumberSizePt*`, `pageNumberFont*` | `pageNumberFormat`: `"plain" \| "dash" \| "of_total"`; `pageNumberAlign` / `even*Align`: `"left" \| "center" \| "right"`; `pageNumberSizePt > 0`; optional fields control distinct first-page and odd/even headers/footers |
| **`colors`** (`ColorPalette`) | `primary`, `accent`, `text`, `muted`, `border`, `tableHeaderBg`, `tableZebraBg`, `calloutBg` | Accepts `#RRGGBB`, `#RGB`, `"transparent"`, or `"none"` |
| **`typography`** (`TypographySet`) | **11 semantic roles:** `title`, `subtitle`, `h1`, `h2`, `h3`, `h4`, `body`, `quote`, `caption`, `tableHeader`, `tableCell` | Each role uses `TextStyleSpec` below |
| **`TextStyleSpec`** (per role) | `fontZh`, `fontEn`, `sizePt`, `bold`, `italic`, `color`, `align`, `lineSpacingRule`, `lineSpacingValue`, `spaceBeforePt`, `spaceAfterPt`, `firstLineIndentChars`, `keepWithNext*`, `borderBottom*`, `backgroundColor*` | `align`: `"left" \| "center" \| "right" \| "justify"`; `lineSpacingRule`: `"multiple" \| "exact" \| "atLeast"`; MUST satisfy `sizePt > 0`, `lineSpacingValue > 0`, and `spaceBeforePt / spaceAfterPt / firstLineIndentChars >= 0` |
| **`numbering`** (`HeadingNumbering`) | `enabled`, `h1Pattern`, `h2Pattern`, `h3Pattern`, `h4Pattern`, `schemeId*`, `suffix*`, `unnumberedTitles*`, `exportMode*` | `schemeId`: `"none" \| "gov" \| "academic" \| "chapter" \| "custom"`; `suffix`: `"none" \| "space"`; `exportMode`: `"text" \| "native"` (defaults to `"text"`); placeholders support `{n1}..{n4}` and `{zh1}..{zh4}` |
| **`table`** (`TableStyleSpec`) | `style`, `borderColor`, `headerBg`, `headerTextColor`, `zebraBg`, `repeatHeader`, `cellPaddingPt` | `style`: `"three_line" \| "zebra" \| "grid"`; MUST satisfy `cellPaddingPt >= 0` |

---

## 2. Global `<app_data_dir>/styles/*.ods` Library & RFC 6901 Overrides

### 2.1 Machine-Global `.ods` Library

- **Location:** `<app_data_dir>/styles/<styleId>.ods` (resolved by `style_store::app_styles_dir`, UTF-8 pretty JSON with trailing newline, `MAX_ODS_FILE_BYTES = 5 MiB`). Pre-existing workspace style JSONs and legacy `localStorage` styles are imported once (read-only) by `migrate_legacy_styles`, which **MUST NOT** overwrite already-installed `.ods` files.
- **LibreOffice `.ods` rejection:** `parse_ods_file` **MUST** reject ZIP magic headers (`PK\x03\x04`, `PK\x05\x06`, `PK\x07\x08`), NUL bytes, invalid UTF-8, JSON not starting with `{`, `format != "onedoc-style"`, and `schemaVersion < 1`.
- **Style ID validation (`validate_style_id`):** Length **1–128** ASCII `[A-Za-z0-9_-]` only; rejects `..`, `/`, `\`, `\0`, and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`). Importing an `.ods` whose ID collides with any of the 4 built-in presets automatically renames it to `custom-<id>-<6hex>` with `category = "custom"` to prevent shadowing built-in presets. (TypeScript `sanitizeStyleId` aligns identically on 128-char cap and reserved-name checks.)
- **Atomic writes:** Both `save_installed_style` and `export_style_ods` write through `atomic_write` (sibling UUID temp file + `sync_all()` + `fs::rename`).

### 2.2 Template Snapshot + RFC 6901 Overrides Isolation

Each `.od` package isolates its **bound template snapshot (`style.json`)** from **document-scoped adjustments (`overrides.json`)**, so tuning a single document never mutates the machine-global `.ods` library:

1. **Flat pointer map:** `overrides.json` stores `Record<string, unknown>` (Rust `BTreeMap<String, serde_json::Value>`) keyed by RFC 6901 JSON Pointers (e.g., `"/headerFooter/headerText"`, `"/typography/body/sizePt"`, `"/numbering/unnumberedTitles"`).
2. **RFC 6901 escaping & prototype guards:** Encoding maps `~` → `~0` and `/` → `~1`; decoding **MUST apply `~1` → `/` before `~0` → `~`** (so `/~01` decodes to `~1`, not `/`). Missing leading `/`, invalid `~` escapes, and prototype-pollution segments (`__proto__`, `constructor`, `prototype`) **MUST** be rejected. Arrays are replaced wholesale rather than deep-merged.
3. **Known optional-field pointer whitelist (`is_known_optional_style_pointer`):** Because omitted `None`/`undefined` fields are absent from serialized snapshots, both Rust and TypeScript maintain an identical whitelist (`/schemaVersion`, 6 optional `/page/*` keys, 9 optional `/headerFooter/*` keys, 4 optional `/numbering/*` keys, and `/typography/<11 roles>/{keepWithNext,borderBottom,backgroundColor}`) — 53 pointers total — so overriding previously unset optional properties succeeds cleanly instead of triggering false orphan warnings.
4. **Orphan tolerance & post-merge validation:** Unknown pointers are collected into `warnings` / `orphanPointers` without crashing. After merging overrides, `validate_style_profile` checks geometric and typographic invariants (enforced symmetrically in Rust and TS `applyStyleOverrides`).
5. **Deterministic fingerprinting & template upgrade conflict detection:**
   - `compute_style_hash` (Rust) and `computeStyleFingerprint` (TS) serialize `StyleProfile` into recursively key-sorted Canonical JSON (whole floats like `210.0` emit `210`, `-0.0` emits `0`, `None`/`undefined` omitted) and compute FIPS 180-4 SHA-256 (64 lowercase hex chars) stored in `manifest.json.templateHash`.
   - When the global template changes and its fingerprint diverges, `detectTemplateUpgradeConflicts` identifies overridden pointers whose underlying template value changed so the user can choose whether to keep document overrides or adopt the upgraded preset.

---

## 3. Built-in Style Presets (`stylePresets.ts`)

The 4 built-in presets are defined in [stylePresets.ts](../../src/presets/stylePresets.ts) (`BUILTIN_STYLE_PRESETS`, `CURRENT_STYLE_SCHEMA_VERSION = 1`) with default unnumbered top-level headings `DEFAULT_UNNUMBERED_TITLES = ["摘要", "目录", "参考文献", "致谢", "附录"]` and a Chinese point-size lookup spanning `初号` (`42pt`) down to `六号` (`7.5pt`):

| Style ID | Name & Category | Margins (T/B/L/R mm) | Body Font & Size | Line Spacing & Indent | Heading Numbering | Table Style | Default Header / Footer |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`modern-report`** | Modern Technical / Business Report (`report`) | A4 `25.4 / 25.4 / 28 / 28` | `微软雅黑` + `Calibri` · `10.5pt` | `1.5x` · `0` chars | **`enabled: false`** (`schemeId: "none"`, automatic numbering off by default; template patterns `{n1}. ` / `{n1}.{n2} ` ...) | `zebra` (header `#1E3A8A`, white text) | Header on (bottom border); footer on + `of_total` right-aligned |
| **`gov-gbt9704`** | Official Document GB/T 9704 (`gov`) | A4 `37 / 35 / 28 / 26` | `仿宋_GB2312` + `Times New Roman` · `16pt` (`三号`) | Exact `28pt` · `2` chars | **`enabled: true`** (`schemeId: "gov"`, `suffix: "none"`: `{zh1}、` / `（{zh2}）` / `{n3}.` / `（{n4}）`) | `grid` (black borders, transparent bg) | Header off; footer on + `dash` (`— PAGE —`), `differentOddEven: true` (odd `right`, even `left`, `14pt` `宋体`) |
| **`academic-thesis`** | Academic Thesis (`academic`) | A4 `25 / 25 / 30 / 25` | `宋体` + `Times New Roman` · `12pt` (`小四`) | Exact `20pt` · `2` chars | **`enabled: true`** (`schemeId: "academic"`, `suffix: "space"`: `{n1} ` / `{n1}.{n2} ` / `{n1}.{n2}.{n3} ` / `({n4}) `) | `three_line` (standard academic three-line) | Header on (bottom border); footer on + `plain` centered |
| **`bid-proposal`** | Bid / Commercial Proposal (`bid`) | A4 `25.4 / 25.4 / 25.4 / 25.4` | `宋体` + `Calibri` · `11pt` | `1.5x` · `2` chars | **`enabled: true`** (`schemeId: "chapter"`: `第{zh1}章 ` / `{n1}.{n2} ` / `{n1}.{n2}.{n3} ` / `（{n4}）`) | `grid` (header `#0F4C81`, white text) | Header on (bottom border); footer on + `of_total` right-aligned |

---

## 4. Multi-Level Heading Numbering State Machine & Native Isomorphism

### 4.1 Deterministic State Machine (`computeHeadingNumberingPlan`)

1. **Four-level counters `[c1, c2, c3, c4]`:** Initialized to zero; each numbered heading at `level = k` (`1..4`) increments `c[k-1]` by `1` and resets deeper counters `c[k..4]` to `0`.
2. **Pattern placeholders & Chinese numerals:** Supports `{n1}..{n4}` (Arabic numerals) and `{zh1}..{zh4}` (`toChineseNumeral` covering `1..999`, handling teens `十`–`十九` and zero-filled hundreds such as `一百零五`). `suffix: "space"` guarantees a single trailing space; `suffix: "none"` strips trailing spaces.
3. **Managed vs. unmanaged levels:** Any level whose pattern is `""` is **unmanaged**: its counter still advances and resets structurally, but its original `numPrefix` and `text` pass through untouched (never rewritten, stripped, or flagged for numbering compliance).
4. **Unnumbered precedence & subtree propagation (`inUnnumberedH1`):**
   - `heading.numbered === false` → force unnumbered (if `level === 1`, set `inUnnumberedH1 = true`);
   - `heading.numbered === true` → force numbered (overrides `unnumberedTitles`; if `level === 1`, set `inUnnumberedH1 = false`);
   - `level === 1` matching `numbering.unnumberedTitles` (or fallback `NON_NUMBERED_HEADING_RE`, e.g., `摘要`, `Abstract`, `目录`, `参考文献`, `致谢`, `附录`, `附件`; note `引言` retains numbering when no explicit list is set and a prefix is present) → unnumbered and sets `inUnnumberedH1 = true`;
   - `level > 1` while `inUnnumberedH1 === true` → inherits unnumbered status without advancing counters until the next numbered H1.
5. **False-split protection & cross-reference checks:**
   - Prefix stripping (`stripAutoNumberingPrefix` / `splitHeadingNumPrefix`) MUST NOT corrupt 4-digit years (`2024年工作总结`), decimals/quantifiers (`3.5亿元`, `3 大优势`), or non-delimited phrases (`一带一路建设`, `第一阶段目标`).
   - `checkHeadingNumberingCompliance` and `findReferencesToChangedNumbers` scan section references across paragraphs, quotes, lists, and tables (ignoring external statute/literature titles adjacent to `《...》`) to report `heading-manual-prefix` and `stale-cross-reference`.

### 4.2 Isomorphic Rust & TypeScript Implementation

- Rust L1 [src-tauri/src/numbering/mod.rs](../../src-tauri/src/numbering/mod.rs) (`numerals`, `parser`, `plan`, `cross_ref`) and TypeScript [src/lib/numbering/index.ts](../../src/lib/numbering/index.ts) (`patterns`, `planner`, `crossReferences`, `migration`) implement the same state machine and are locked together by 5 shared fixtures in `src-tauri/tests/fixtures/numbering/*.json` ([numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs)). (`exportMode: "native"` remains unimplemented on both sides.)
- Both `docx_compiler/` and `docx_patcher::export_docx_redline` invoke Rust native numbering directly; the frontend transmits raw `DocDocument` payloads without pre-injected heading prefixes.

---

## 5. OOXML Compilation, Reverse Analysis & Lossless Patching Invariants

### 5.1 Deterministic OOXML Compiler (`docx_compiler/`)

#### Package Parts (9 Fixed + Dynamic)
`compile_docx_bytes_with_assets_with_compression` writes **9 fixed parts** (`[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`, `word/styles.xml`, `word/numbering.xml`, `word/settings.xml`, `word/theme/theme1.xml`, `word/fontTable.xml`, `word/document.xml`) plus `manifest.extra_entries`:
- `word/settings.xml` is always emitted with `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word/2013/wordml" w:val="15"/></w:compat>`, plus conditional `<w:updateFields w:val="true"/>` (when a `Toc` block is present) and `<w:evenAndOddHeaders/>` (when `differentOddEven` is enabled);
- `word/theme/theme1.xml` (Office DrawingML theme color & font scheme) and `word/fontTable.xml` (populated from `StyleProfile` fonts + `Consolas`);
- Deduplicated per-section `word/headerN.xml` and `word/footerN.xml` (including first-page and independent odd/even variants);
- Embedded raster images in `word/media/imageN.{ext}`.

#### Physical Unit Conversion Matrix

| Source Unit | OOXML Target Attribute | Conversion Formula |
| :--- | :--- | :--- |
| Millimeters (`mm`) | `w:pgSz` / `w:pgMar` (TWIPS) | `(mm * 56.6929133858).round()` |
| Points (`pt`) | `w:spacing` / `w:ind` / `w:tblCellMar` (TWIPS) | `(pt * 20.0).round()` |
| Points (`pt`) | `w:sz` / `w:szCs` (Half-points) | `(pt * 2.0).round()` |
| Points (`pt`) | Border width `w:sz` (1/8 pt) | `(pt * 8.0).round()` (e.g., `1.5pt = 12`, `0.75pt = 6`, `0.5pt = 4`) |
| Characters (`chars`) | `w:ind w:firstLineChars` + `w:firstLine` | `(chars * 100.0).round()`, alongside fallback `pt_to_twips(chars * size_pt)` |
| Line-height multiplier (`multiple`) | `w:spacing w:line` (`w:lineRule="auto"`) | `((multiple * 240.0).round()).max(240)` |
| Line-height minimum (`atLeast`) | `w:spacing w:line` (`w:lineRule="atLeast"`) | `((pt * 20.0).round()).max(20)` |
| Document grid pitch (`docGridLinePitchPt`) | `w:docGrid w:linePitch` (TWIPS) | `((pt * 20.0).round()).max(20)` |
| Document grid char space (`docGridCharSpacePt`) | `w:docGrid w:charSpace` (1/4096 pt) | `(pt * 4096.0).round()` |
| Millimeters / pixels (`mm`/`px`) | Drawing `wp:extent` / `a:ext` (EMU) | `mm * 36000`; when `widthMm` is absent, 96 DPI `px * 9525` clamped proportionally within `[36000, max_emu]` |

#### Core Mapping Rules & Non-Negotiable Compiler Invariants
- **Four-slot fonts & language:** `<w:rFonts>` populates `w:ascii`, `w:hAnsi`, and `w:cs` (`fontEn`; `Consolas` for code blocks) plus `w:eastAsia` (`fontZh`), paired with `<w:lang w:val="en-US" w:eastAsia="zh-CN"/>` in `DocDefaults`, direct `<w:rPr>`, and headers/footers.
- **Built-in styles & outline levels:** `word/styles.xml` emits `Normal` (default), `OneDocTitle`, `OneDocSubtitle`, `Heading1`–`Heading4` (with `<w:outlineLvl w:val="0..3"/>`), `OneDocQuote`, and `OneDocCaption`.
- **List restart isolation:** In `word/numbering.xml`, `abstractNum 0` (bullet `•`) maps to `numId="1"`, while `abstractNum 1` (decimal `%1.`) allocates a distinct `numId="2", "3", ...` per ordered list with `<w:lvlOverride><w:startOverride w:val="1"/></w:lvlOverride>` so independent ordered lists restart at `1`.
- **Three table styles:** `three_line` (top/bottom `sz=12`, no vertical/interior grid, header bottom `sz=6`), `zebra` (top/bottom `sz=6`, `insideH sz=4`, shaded odd data rows), and `grid` (full `sz=4` borders). All rows emit `<w:cantSplit/>`, headers honor `repeatHeader` via `<w:tblHeader/>`, and a spacer `<w:p>` (`after="120"`) is always emitted after each table so adjacent tables do not merge in Word.
- **Multi-section layout, `docGrid`, headers/footers & fields:** A leading `SectionBreak` at index 0 configures Section 0 directly (`breakType = None`); non-final sections attach `<w:sectPr>` inside `<w:pPr>`, while the final section uses body-level `<w:sectPr>`. Child elements follow strict `CT_SectPr` schema order (`headerReference -> footerReference -> type -> pgSz -> pgMar -> pgNumType -> titlePg -> docGrid`). `w:pgMar` maps `headerDistanceMm`, `footerDistanceMm`, and `gutterMm` (defaulting to `851` / `992` / `0` twips, subtracting `gutterMm` from usable content width), and `<w:docGrid>` maps `docGridType` (`"none"` -> `"default"`, `"lines"`, `"linesAndChars"`), `docGridLinePitchPt`, and `docGridCharSpacePt`. `header_text` / `footer_text` distinguish `Some("")` (explicitly clear) from `None` (inherit template); odd/even footers honor `evenFooterAlign`, `evenPageNumberAlign`, `pageNumberSizePt`, and `pageNumberFont`. Page numbers and TOCs emit standard Word fields (`PAGE` / `NUMPAGES`, `TOC \o "1-N" \h \z \u` with `w:dirty="true"` and static preview paragraphs).
- **Non-negotiable invariants:**
  1. **NEVER alter `w:body` element emission order** (especially post-table spacer paragraphs and leading section fusion); `docx_patcher::export_docx_redline` relies on this exact layout (guarded by G2 + G4 Golden suites).
  2. **Zero `od_format` dependency:** Image safety and shared OOXML primitives reside in `common::image` and `ooxml/*`.
  3. **BMP DIB support:** `common::image` parses BMP magic bytes and DIB header dimensions (`12B` and `>=40B`, positive/negative heights) shared with `docx_compiler`.

### 5.2 Reverse Style Analysis & AST Import (`docx_inspector/`)

- **Two-stage statistical clustering:** `analyze_docx_styles` parses `theme1.xml` (theme colors/fonts + HSL tint/shade modulation), `styles.xml`, `numbering.xml`, headers/footers, and body paragraphs/tables to emit deterministically ordered `InferredRoleCluster` entries (`cluster-N`, suggested role, confidence, sample paragraphs, inferred numbering pattern). Users confirm mappings in `StyleRoleMappingModal`, then call `apply_role_mapping_to_profile` or `import_docx_to_ast_with_mapping` (`extract_docx_style_profile` is a one-step convenience wrapper).
- **Style inheritance resolution (`resolve_style_from_start`):** Tracks `visited: HashSet` to break `basedOn` cycles, **resolves up to 10 inheritance levels**, links `__doc_default__`, and merges in `DocDefaults -> Base -> Child` order.
- **Bounded read limits & media classification:** Single XML `<= 16 MiB`, total XML `<= 64 MiB`, single image `<= 24 MiB`, total media `<= 256 MiB`. Sniffs PNG/JPEG/GIF/WebP/BMP by magic bytes and emits warnings while skipping unsupported `EMF` / `WMF` / `SVG` assets.
- **Determinism invariant:** `cluster-N` ordering and IDs **MUST** remain deterministic (guarded by G3 Golden tests).

### 5.3 AST Redline Export (`docx_patcher/`)

- Compiles `base_doc` and `proposed_doc` via `docx_compiler::compile_docx_with_ledger` (or `compile_docx_with_native_shell_and_ledger` when a native `.dotx` shell is bound/embedded, producing deterministic `EmissionLedger` block-to-element spans rather than heuristic `w:body` slicing), merges `base ∪ proposed` non-`document.xml` OPC parts via `redline_pkg` with collision-safe target deduplication and single-pass `rId` remapping, aligns blocks via block ID + CJK Bigram Dice similarity using CJK-aware token LCS diffs (bounded by DP limit `n * m <= 400_000`), and emits native Word `<w:ins>` / `<w:del>` revisions (across paragraphs, headings, list items, and table rows).
- Validates source archives through [common/zip_guard.rs](../../src-tauri/src/common/zip_guard.rs) (`read_docx_entries_safely`) for Zip-Slip and decompression bounds, supports optional `od_path: Option<String>` to resolve `.od` embedded `assets/*` and `template.dotx` (matching `export_docx` and `export_pdf`), and summarizes blocks via exhaustive `match DocBlock` in `docx_patcher/alignment.rs::summarize_block`.

---

## 6. Native `.dotx` Template Packaging, Sanitization & `NativeShell` Compilation (`template_pkg` + `docx_compiler`)

### 6.1 `.dotx` Whitelist Sanitizer, Fixed-Zone Extraction & Dual-Channel Identity (`src-tauri/src/template_pkg/`)

- **Archive security gates & fixed-zone sanitization:** Rejects `.docm` / `.dotm` extensions, blocks Zip-Slip paths via `common::zip_guard`, caps `.dotx` packages at **`8 MiB`** (`MAX_DOTX_ARCHIVE_BYTES`) and **`64`** entries (`MAX_DOTX_ENTRIES`), strips executable/active payloads (`vbaProject.bin`, `activeX/*`, `embeddings/*`, `w:object`, `w:control`, `altChunk`, `subDoc`), neutralizes dangerous field instructions (`DDE`, `DDEAUTO`, `LINK`, `INCLUDEPICTURE`, `INCLUDETEXT`, `IMPORT`, `RD`, `DATABASE`, `file:` / UNC targets), strips uncleaned comments/track-changes/foreign `attachedTemplate`/`settings.xml.rels` as well as dangling `w:footnotePr`/`w:endnotePr`/`w:mailMerge` elements in `word/settings.xml`, strips SmartArt/diagram parts (`word/diagrams/*`, `/diagrams/*` & `/diagram*` rels, and `<dgm:relIds>` / `r:dm` / `r:lo` / `r:qs` / `r:cs` drawing or `mc:AlternateContent` containers with `smartart_stripped` diagnostics), strips dangling `<w:footnoteReference>` / `<w:endnoteReference>` / `<w:footnoteRef>` / `<w:endnoteRef>` across `prefix_xml`, `suffix_xml`, headers, and footers when `footnotes.xml`/`endnotes.xml` are not retained (`dangling_footnote_stripped`, preventing Word `0x800A16A0`), strips stale `TOC` (`stale_toc_detected`) and `REF`/`PAGEREF` targeting removed or missing bookmarks (`stale_pageref_detected`) via whole-field instruction analysis (without text heuristics), unwraps dangling internal `<w:hyperlink w:anchor="...">` targeting non-surviving bookmarks (`dangling_hyperlink_anchor`), inspects relationship attributes (`r:id`, `r:embed`, `r:link`, `r:dm`, `r:lo`, `r:qs`, `r:cs`, `o:relid`) via an active `xmlns:*` stack (`XmlNsStack`), tolerates/strips WPS custom blobs (`wpsCustomData`, `mc:AlternateContent` in `settings.xml`), strips `.odttf` embedded fonts (recording family names in `fonts[]`), and restricts `word/media/*` strictly to raster formats validated by `common::image::sniff_image_format` actually referenced by surviving fixed zones, headers, footers, or `sectPr`.
- **Legacy `.doc`/`.dot` import compatibility (`render_service::doc_convert` + `template_pkg`):** Template and style-analysis imports inspect leading file magic bytes before unzipping (`50 4B 03 04` OOXML ZIP passes directly without Office; `D0 CF 11 E0 A1 B1 1A E1` OLE2 `.doc`/`.dot` stages an ADS-stripped copy via `fs::read` + `fs::write` into `render-cache/tmp/`, converts via isolated `WorkerOp::ConvertDocToDocx` using `SaveAs2(16)` / `SaveAs(16)` fallback or headless LibreOffice, caches under `render-cache/legacy-docx/<sha256>.docx`, and passes the resulting `.docx` through full `template_pkg` sanitization and `MAX_DOTX_ARCHIVE_BYTES` / `MAX_DOTX_ENTRIES` enforcement, while `.docx`/`.dotx` files starting with `D0 CF 11 E0` remain rejected as `[ENCRYPTED_DOCX]`).
- **Single body slot & fixed-zone extraction (`body_regions.rs`, `extract_and_sanitize_dotx_bytes`):** Supports `SlotExtractionRequest` (`AutoCompat` for backward-compatible fallback to `StyleOnly` on slotless documents while rejecting invalid/nested/duplicate/cut-boundary slots; `AutoStrict` rejecting non-empty slotless documents; `UserTopLevelRange { start_child_idx, end_child_idx_exclusive }`; and `StyleOnly`). Recognizes top-level standalone `{{body}}` paragraphs (no nested table, drawing, hyperlink, or field) and block-level `<w:sdt>` carrying direct `<w:sdtPr><w:tag w:val="od:body"/></w:sdtPr>` (ignoring bogus `<w:sdt w:tag="...">` attributes and avoiding double-counting inner `{{body}}` inside `od:body`'s `w:sdtContent`), rejects nested slots inside `w:tc`/`w:txbxContent`/nested `w:sdt`, rejects duplicate slots, and rejects slot boundaries that split a `w:bookmarkStart`/`w:bookmarkEnd` pair or complex `fldChar begin/end` span. Captures `prefix_xml`, `suffix_xml`, `slot_sect_pr_xml` (governing the slot's own section), `sect_pr_xml` (trailing body `sectPr`), and `TemplateSlotMeta` with automatic `IndependentPage` vs `InlineFlow` detection (treating `w:type[@w:val="continuous"]` as `InlineFlow`). `write_sanitized_dotx_bytes` writes `{prefix_xml}<w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent>...</w:sdtContent></w:sdt>{suffix_xml}{sect_pr_xml}` for non-`StyleOnly` or non-empty fixed-zone shells, reserving `<w:p/>` solely for empty `StyleOnly` shells.
- **Fixed-zone & header/footer field scanning (`field_markers.rs`):** Scans sanitized `prefix_xml`, `suffix_xml`, `word/header*.xml`, and `word/footer*.xml` within the same story, `<w:p>`, and text container (merging split `<w:t>` runs without crossing `w:hyperlink`, `w:sdt`, existing fields, `w:tc`, or nested `w:txbxContent`; skipping `{{body}}`). Independently tracks `mc:AlternateContent` `mc:Choice` vs `mc:Fallback` branches (`TextboxChoice` / `TextboxFallback`, flagging asymmetric coverage via `unsupported_alt_branch` and `hasFallbackCoverage: false`), reports fullwidth braces (`fullwidth_placeholder`) and non-ASCII keys (`non_ascii_key`, mapping v1 machine keys deterministically to `[A-Za-z][A-Za-z0-9_.-]*` while preserving the original display label), and detects native `DOCPROPERTY` and core property fields (`TITLE`, `SUBJECT`, `AUTHOR`, `KEYWORDS`, `COMMENTS`) across both `fldSimple` and complex `fldChar` fields.
- **Dual-channel identity & WPS resilience (`xml_meta.rs`):**
  1. `customXml/item*.xml`: Upgraded to `ONEDOC_TEMPLATE_NS = "urn:onedoc:template:v2"` and `ONEDOC_META_VERSION = 2` while `parse_onedoc_custom_xml` accepts both `urn:onedoc:template:v2` and legacy `urn:onedoc:template:v1`, scans all `customXml/item*.xml` directly by root namespace (never relying on `customXml/itemProps*.xml` `ds:schemaRef`, which WPS Writer strips/rewrites, and tolerating renumbered `item2.xml -> item1.xml` or missing `encoding="UTF-8"`), and serializes optional `slotMeta`, `fields`, `diagnostics`, and `customXmlItemId` metadata. Incoming `ds:itemID` is extracted into `SanitizedDotxShell.existing_item_id`, inherited on refresh, and deterministically derived via `sha256_hex("onedoc:customxml:v2:" + template_id)` on creation (`derive_custom_xml_item_id`).
  2. `docProps/custom.xml`: Mirrors `onedocTemplateId`, `shellHash`, and `onedocMetaVersion` while preserving unrelated foreign custom properties (`KSOProductBuildVer`, `ICV`, etc.) and allocating sequential `pid` starting at `max_existing_pid + 1`.
- **Canonical `shellHash` v2 (`shell_hash.rs`):** Computes SHA-256 over canonicalized `styles.xml`, `numbering.xml`, `settings.xml`, `fontTable.xml`, `theme/*`, `header*.xml`, `footer*.xml`, `media/*`, `prefix_xml`, `suffix_xml`, `slot_sect_pr_xml`, trailing `sect_pr_xml`, canonical slot boundary metadata (`has_slot`, flow modes, `has_prefix`/`has_suffix`, `slot_section_index`), semantic `(part, rel_type, target)` of `doc_rels` + `part_rels` (excluding volatile `rId` names and `customXml` rels), and non-volatile `w:document` / `w:body` attributes. Preserves significant whitespace inside elements carrying `xml:space="preserve"` while stripping volatile editing metadata (`w:rsids`, `w14:docId`, `w15:docId`, `w:rsid*`, `w14:paraId`, `w14:textId`, `xmlns:w14`..`w16cex`, and `_GoBack` bookmarks) so harmless Word/WPS saves do not trigger false shell drift.
- **4-step import & refresh state machine (`import_or_refresh_dotx_package`):** (A) intact `customXml` + matching `shellHash` fast path (preserving `slotMeta`, `fields`, `diagnostics`, and `customXmlItemId`); (B) `shellHash` drift re-inspects via `docx_inspector` normalized `w:name` resolution while keeping `templateId` and `customXmlItemId`; (C) stripped `customXml` falls back to `docProps/custom.xml` `onedocTemplateId` against `<app_data_dir>/templates/<id>.dotx`; (D) new external `.dotx` import mints `tpl-<8hex>`.
- **Non-destructive `.ods` migration:** `migrate_ods_dir_to_dotx` lazily wraps existing `<app_data_dir>/styles/*.ods` into `<app_data_dir>/templates/*.dotx` (`sourceKind = "ods_migrated"`) using `docx_compiler::build_builtin_shell_seed`, without modifying or deleting `.ods` files.

### 6.2 Double Heading Numbering Detection (`docx_inspector/double_numbering.rs`)

- Inspects mapped `h1`–`h4` styles across the `<w:basedOn>` inheritance chain (bounded depth `10`, honoring explicit `<w:numPr><w:numId w:val="0"/></w:numPr>` cancellation) and `<w:numbering><w:lvl><w:pStyle>` bindings to emit `DoubleNumberingReport` and prompt explicit user selection between `"native"` (retain template `w:numPr` without emitting prefix text) and `"suppress"` (suppress template numbering with `w:numId w:val="0"` and emit OneDoc's computed prefix).

### 6.3 `EmissionMode::StyleRef` & Surgical `NativeShell` Assembly (`docx_compiler/native_shell.rs`, `ooxml_patch.rs`)

- **`StyleRef` body emission:** References resolved `DotxRoleMap` `styleId`s (`<w:pStyle>`) and `<w:tblStyle>` without copying full `StyleProfile` `pPr`/`rPr` onto every paragraph or run, emitting sparse AST overrides (`indent`, `align`, bold/italic/underline/color/code) only.
- **ECMA-376 surgical diff patching:** Patches only roles modified in `effective_profile - snapshot_profile` in strict `CT_PPrBase`, `CT_RPr`, and `CT_SectPr` schema order while leaving untouched styles and unrelated child elements (`w:snapToGrid`, `w:kinsoku`, etc.) byte-identical.
- **ID/part isolation & export cleanup:** Offsets body `wp:docPr` / `pic:cNvPr` IDs past the maximum `docPr`/`cNvPr`/`bookmark` ID scanned across shell headers, footers, and `sectPr`; allocates `rIdOd{n}`, `odHeader{n}.xml`, `odFooter{n}.xml`, and `media/od_{idx}_{hash8}.{ext}`; appends OneDoc list numbering at `max + 1` placing `<w:abstractNum>` strictly before the first `<w:num>`; rewrites `/word/document.xml` to `CT_DOCUMENT` (`document.main+xml`) and strips `w:attachedTemplate`, `settings.xml.rels`, and internal `urn:onedoc:template:v1` `customXml`.

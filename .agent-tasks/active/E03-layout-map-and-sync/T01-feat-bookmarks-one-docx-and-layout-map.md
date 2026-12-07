# E03-T01：`[feat]` 预览书签注入、`One DOCX` 契约与 `pdf.js` `LayoutMap`

- **子任务 ID**：`E03-T01`
- **所属主任务**：[E03-layout-map-and-sync](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E01-T05`, `E02-T02`

---

## 1. 目标与背景

为实现“左边语义编辑、右边真值页面”的精确块级联动与 TOC 真实页码收敛，需要在预览态 `.docx` 中零侵入注入块级书签，并通过 `pdf.js` `getOutline()` / `getDestinations()` / `getPageIndex()` 在前端构建 `LayoutMap`，同时严格守卫 `One DOCX` 契约（剥离预览书签后的字节与正式导出字节 100% 一致）以及外部只读 `.docx` 原文件零改动约束。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_compiler/bookmarks.rs`（新建）：`BookmarkInjectionMode`、`TABLE_ANCHOR_ROW_STRIDE`、`block_bookmark_name`、`table_row_bookmark_name`、`inject_preview_bookmarks_into_doc_xml`、`strip_od_bookmarks`、`inject_external_docx_paragraph_bookmarks`
- `src-tauri/src/docx_compiler/ooxml_patch.rs`：`ShellIdScan::safe_next_bookmark_id`
- `src-tauri/src/docx_compiler/{mod.rs,assembler.rs,native_shell.rs}`：`BuiltinCompileOptions`、`compile_docx_bytes_with_options`、`NativeShellCompileOptions.bookmark_mode`
- `src-tauri/src/render_service/{transport.rs,pipeline.rs,cache.rs,worker.rs}`：`.od` 预览启用 `BookmarkInjectionMode::Preview`；外部 `.docx` 仅在 `<app_data_dir>/render-cache/tmp/` 副本流式注入 `odp<n>`；Cache key 纳入 `:bm1`；LibreOffice 开启 `ExportBookmarks` + `ExportBookmarksToPDFDestination`
- `src/lib/pdf/layoutMap.ts`（新建 `PureLib`）：`blockBookmarkName`、`tableRowBookmarkName`、`LayoutMap`、`extractLayoutMap`、`resolveBlockAtPdfPosition`、`computePageBreakBoundaries`
- `src/components/pdf/PdfJsSurface.tsx` & `src/components/__tests__/helpers/pdfViewerMocks.ts`：`layoutMapBlockIds`、`externalLayoutMap`、`onLayoutMapChange`
- `src-tauri/src/docx_compiler/tests/bookmarks_tests.rs`、`src-tauri/src/render_service/tests/`、`src/lib/pdf/__tests__/layoutMap.test.ts`
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`

---

## 3. 详细技术规格

1. **跨语言确定性书签命名（Rust ↔ TypeScript 100% 一致）**：
   - `digest = sha256(utf8(blockId))` 取前 15 字节（120 bit）按 RFC 4648 小写 Base32（`a-z2-7`，无 `=` 填充）编码为 24 字符。
   - 主块书签：`"od" + base32_24`（26 字符，`<= 40`，禁止 `_` 开头）。
   - 长表步进书签（`TABLE_ANCHOR_ROW_STRIDE = 10`，`tr_idx > 0 && tr_idx % 10 == 0`）：`"od" + base32_24 + "r" + tr_idx`（`<= 40` 字符）。
   - 外部 `.docx` 顶层要素书签：`"odp" + top_level_idx`（0-based `<w:body>` 直接 `<w:p>`/`<w:tbl>` 子元素下标，跳过尾 `<w:sectPr>`）。
   - `is_onedoc_block_bookmark_name` 仅匹配 `^od[a-z2-7]{24}(?:r[0-9]+)?$`，绝不误删用户既有书签与 `_Toc*`/`_Ref*`。
2. **零宽插入与 `w:id` 安全分配**：
   - `ShellIdScan::safe_next_bookmark_id` 从全包 `package_max_id + 1` 起分配（对超过 `i32::MAX - 100_000` 的 `sdtPr` ID 回落 `max_bookmark_id + 1`，且至少 `>= 1`）。
   - 仅作用 `ledger.zones.editable_range`；`Table` 锚定首个 `<w:tr>` 首 `<w:tc>` 首 `<w:p>` 及步进 `r10`/`r20` 行首格；`Image` 锚定包含 `w:drawing` 的段落；`Toc` 锚定复杂域外部标题段（绝不插入 `fldChar begin..end` 内部）；`SectionBreak` 映至下一个非分节块锚点（尾部分节若有独立内联段则锚定自身否则安全跳过）。
   - 仅做字节切片拼接插入 `<w:bookmarkStart .../><w:bookmarkEnd .../>`（紧随 `</w:pPr>` 或 `<w:p...>` 之后），其余节点字节原样保留。
3. **`One DOCX` 契约与外部 `.docx` 隔离**：
   - 导出命令保持 `BookmarkInjectionMode::Disabled`；`strip_od_bookmarks(preview_bytes) == export_bytes` 对 `BuiltinShell` 与 `NativeShell` 均严格字节相等。
   - 外部 `.docx` 绝不修改用户原文件，仅在 `<cache_dir>/tmp/` 写入带 `odp<n>` 的临时副本（并在 `cache.rs` 清理陈旧 `tmp/` 文件）。
4. **前端 `src/lib/pdf/layoutMap.ts`（`PureLib`）**：
   - 合并 `pdfDoc.getOutline()`（展开嵌套 `items`）与 `pdfDoc.getDestinations()`；解析字符串/数组 dest，将 PDF Y 坐标转换为页面归一化 `yRatio`（`0` 顶 `1` 底）。
   - 支持主锚点、表格步进 `subAnchors`、空段缺失锚点单调线性插值（`interpolated: true`）、外部 `odp<n>` 映射、`resolveBlockAtPdfPosition` 与 `computePageBreakBoundaries`。
5. **实测验证**：
   - 在本机 Microsoft Word 16.0 上实测空段书签表现与 1,000 块文档开/关 `BookmarkInjectionMode::Preview` 导出耗时增量（`< 10%`）及每页文本/页数一致性。

---

## 4. 验收标准与验证命令

- [x] Rust `bookmarks_tests.rs` 通过：`One DOCX` 字节级相等（`BuiltinShell` + `NativeShell`）、13 类 `DocBlock` 位置、长表 `r10`/`r20`、不触碰复杂域与 `_Toc*`/`_Ref*`、外部 `.docx` 仅改临时副本。
- [x] 前端 `src/lib/pdf/__tests__/layoutMap.test.ts` 通过：跨语言哈希向量 100% 一致、outline + named destinations 合并、空段插值、`subAnchors`、页边界计算。
- [x] Word 16.0 实测完成且结论记录于进度日志。
- [x] `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}` 同步完成。
- [x] `npm run verify` 全绿（Tier 0）。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` (`8340e53` + `12c1083`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (`12c1083`)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E03-T02` and `E03-T03`.
- **Decisions**：Option A accepted for Word 16.0 synthetic 1,000-block 40p benchmark (`+12.44%` total: Rust compile `+3.31ms`, Word COM `CreateBookmarks=2` `+194.19ms` / `~0.19ms/bookmark`, `40 == 40` pages, `text_equal=true`, outlines `0 -> 1000`): keep full per-block bookmarks in `Preview` mode (`export_docx` keeps `Disabled` with `0%` overhead; realistic 80–150p 1,000-block docs amortize to ~2–5%; typical 50–200 block docs add ~10–38ms; dropping paragraph bookmarks via stride would degrade click-to-paragraph and canvas page-break accuracy). Also refined `PdfJsSurface.tsx` with `while`-loop option convergence and swap-atomic `committedLayoutGen`.

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E03` 创建任务规格。
- `2026-12-07`：合入 `main`（`8340e53` + `12c1083 feat(e03-t01): converge PdfJsSurface LayoutMap extraction across standby swaps`），`npm run verify` 全绿（FE 52/324、Sidecar 33+smoke、Integration 53、Rust 194+18、cycles 0/0、file-size 0、INV-1..8 PASS）；Word 16.0（`WINWORD.EXE` 隔离 PID `36940`）实测空 `<w:p>`/各类块均稳健输出 `/Outlines` 显式 `/XYZ` 目标且 1,000 块 40 页页数（40==40）与逐页文本 100% 一致（耗时 `+12.44%` / `+194.19ms`，`Option A` 保留全块预览书签）。

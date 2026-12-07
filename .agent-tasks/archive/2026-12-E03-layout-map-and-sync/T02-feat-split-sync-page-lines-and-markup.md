# E03-T02：`[feat]` 升级 `split` 双栏双向同步、分页虚线、过期指示与修订批注切换

- **子任务 ID**：`E03-T02`
- **所属主任务**：[E03-layout-map-and-sync](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E03-T01`

---

## 1. 目标与背景

消费 `E03-T01` 提供的 `LayoutMap`，将 `DocumentCanvas` 的 `split` 视图从“源码 | 近似预览”升级为“语义编辑画布 | 页面真值视图”双向联动（并保留右侧切回源码能力），同时在编辑画布内提供真实“Word 第 N 页”分页虚线、块级“待同步真值”状态指示以及“最终状态 / 全部标记（修订与批注）”切换。

---

## 2. 涉及文件与符号

- `src/lib/pdf/scrollSync.ts`（新建 `PureLib`）：`ScrollAnchorPoint`、`SyncKnot`、`buildSyncKnots`、`mapEditorYToPdfY`、`mapPdfYToEditorY`、`computeStaleTruthBlockIds`
- `src/components/pdf/{PdfJsSurface.tsx,pdfSurfaceHelpers.ts}`：拆分 helper 保持 `< 600` 行；`forwardRef<PdfJsSurfaceHandle>` 暴露 `getScrollContainer` / `scrollToBlock` / `scrollToPage` / `measureAnchors`；点击 PDF 反跳 `onPdfBlockClick`（不干扰文本选中）；双缓冲切换按视口 `blockId` 恢复锚点；`ResizeObserver` 视口变化自适应重排
- `src/components/canvas/useSplitSync.ts`（新建）：`rAF` + `140ms` 防循环锁驱动双向分段线性滚动同步、块/大纲/虚线跳页
- `src/components/canvas/{DocumentCanvas.tsx,LiveOdDocxPreview.tsx,LiveOdDocxChrome.tsx,useLiveOdTruthRender.ts}`：升级 `split` 为「编辑 | 页面（可切源码）」、单实例 `layoutMode: "full" | "split-right" | "background"`、`markupMode: "final" | "all"`、`lastRenderedBlocks`
- `src/components/docx/{DocxPreviewPane.tsx,DocxPreviewChrome.tsx}`：开放外部 `.docx`「最终状态 / 全部标记」切换透传 `markup`
- `src/components/preview/{PagedPreview.tsx,BlockCard.tsx}`：渲染「Word 第 N 页」分页虚线（可点击直跳 PDF 页）与块级「待同步」轻提示（严守 DAG，不反向导入 `canvas/`/`pdf/`，且冻结 `src/lib/paginator/`）
- `src/lib/pdf/__tests__/scrollSync.test.ts`、`src/components/__tests__/splitSyncAndMarkup.test.tsx`
- `docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **分段线性滚动同步与防循环锁（`src/lib/pdf/scrollSync.ts` & `useSplitSync.ts`）**：
   - 基于编辑器 `[data-block-id]` 偏移与 PDF `LayoutMap` 锚点像素偏移构建单调不减分段线性节点表 `SyncKnot[]`。
   - `rAF` 节流 + `140ms` 单向锁防止 `editor -> pdf -> editor` 振荡；支持开关暂停/恢复滚动同步。
   - 双缓冲 PDF 刷新切换 slot 前记录当前视口首个可见 `blockId` 及其块内偏移，新 PDF 加载并提取 `LayoutMap` 后精准定位回该 `blockId`。
2. **点击互跳与大纲直跳**：
   - 点击 PDF 页内任意文本/区域（非拖选文本时），映射至对应 `blockId` 并选中/高亮滚动左侧编辑块。
   - 在 `split` 与 `docx_preview` 模式下，点击大纲/编辑块均触发 PDF 定位跳转；点击“Word 第 N 页”虚线直跳对应 PDF 页。
3. **画布分页虚线与块级“待同步真值”轻提示**：
   - 由 `computePageBreakBoundaries(layoutMap, blockIds)` 推导第 2 页起每页首块，在非 diff 审阅态于块前渲染无打印分页虚线（`data-testid="word-page-break-line"`）。
   - 由 `computeStaleTruthBlockIds(lastRenderedBlocks, doc.blocks)` 借助 `docDiff.ts` 计算自上次真值渲染以来新增或改动的块，在 `BlockCard` 显示轻微待同步指示，真值刷新后自动清除。
4. **「最终状态 / 全部标记」切换**：
   - `LiveOdDocxChrome` 与 `DocxPreviewChrome` 均提供「最终状态 / 全部标记」开关（`data-testid="markup-mode-toggle"`），透传 `markup: "final" | "all"` 至 `renderDocxPdf` 并纳入缓存 key。

---

## 4. 验收标准与验证命令

- [x] `src/lib/pdf/__tests__/scrollSync.test.ts` 与 `src/components/__tests__/splitSyncAndMarkup.test.tsx` 全部通过。
- [x] `npm run check:cycles`（`0/0`）、`npm run check:file-size`（全文件 `<= 800` 行）及 `npm run verify` 全绿；`src/lib/paginator/` 零改动。
- [x] `docs/architecture/FRONTEND_AND_STATE.md` 同步完成。
- [x] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 定向界面验收（产物存 `.agent-acceptance/<YYYY-MM-DD>-E03-T02/`，零 console/IPC 错误）。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` (`b6e635e`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` + Tier 1 WebView2 CDP (`b6e635e`)
- **Blocker**：`-`
- **Next First Action**：Wait for `E03-T03` landing, then run Epic `E03` Tier 2 acceptance & archive.
- **Decisions**：Consume real `src/lib/pdf/layoutMap.ts` exports (`LayoutMap.anchors`, `LayoutMap.byBlockId`, `ResolvedPdfPosition.blockId`, `computePageBreakBoundaries(layoutMap, blockIds)` array) via one single persistent `LiveOdDocxPreview` instance (`layoutMode: "full" | "split-right" | "background"`). Split `PdfJsSurface.tsx` (`582L`) + `pdfSurfaceHelpers.ts` (`542L`).

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E03` 创建任务规格。
- `2026-12-07`：合入 `main`（`b6e635e feat(e03-t02): upgrade split view bidirectional sync, dashed page lines, stale indicator, and markup toggle`），`npm run verify` 全绿（FE 54/333、cycles 208 0/0、file-size 548 0 violations、Rust 194+18、INV-1..8 PASS）；完成 **Tier 1** `npm run tauri dev` + WebView2 CDP 实机验收（产物存 `.agent-acceptance/2026-12-07-E03-T02/`：`report.md`、`5` 张无损 PNG、`120` 帧录屏、`console.log`）：`split` 双栏（`PagedPreview | LiveOdDocxPreview` + `页面 | 源码` 切换）、`Word 第 2/3 页` 虚线跳页、PDF 点击反跳 `s2`、编辑 `p1` 触发/自动清除 `待同步` 徽章、`.od` 与外部只读 `.docx` `最终状态 / 全部标记` 切换及原件 SHA-256 零篡改全部通过（零应用/IPC 错误）。

# E03：`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环（M2 Preview & Sync Track）

- **主任务 ID**：`E03`
- **所属里程碑**：M2
- **前置依赖**：`E01-T05`、`E02-T02`、`E02-T06`、`E08`（技术能力本身仅依赖 `E01-T05`/`E02-T02`/`E02-T06`，按 Plan A 排期于 `E08` 之后展开，`E03-P1` `LayoutMap` 将直接供给 [E09](../E09-template-studio-dual-compare-and-fields/EPIC.md) 双栏对照跳页与锚点联动；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **展开条件**：前置条件就绪后，按下方范围拆建 `T01`–`T03` 规格文件与 `Handoff`，并在 [BOARD.md](../../BOARD.md) 登记子任务行及将本主任务改为 `TODO`

---

## 1. 目标与用户价值

1. 利用 `EmissionLedger` 与预览态零宽 `od*` 书签注入，直接复用 `pdf.js` 现成的 `getOutline()` / `getPageIndex()` 提取精确的 `blockId -> (page, dest)` `LayoutMap`，不在 Rust 侧重复开发 PDF outline 解析器。
2. 打通“左边语义编辑、右边真值页面”的**核心双向工作流**：点击 PDF 定位到编辑器对应块、点击大纲/块直跳 PDF 页、分屏分段线性滚动同步、画布内实时显示“Word 真实分页虚线”以及基于 `docDiff.ts` 的局部改动过期轻提示，并开放“最终状态 / 全部标记（修订与批注）”切换。
3. 通过 **`fieldCacheHints` 闭环**把真值渲染器跑出的真实标题页码回灌给 Rust 编译器，确定性写出准确的 TOC 目录页码（使用 `TOC 1..4` 样式）并去掉 `w:updateFields="true"`（以及 `w:dirty="true"`），彻底消除导出的 `.docx` 在 Word 中打开时弹出“是否更新域”的弹窗干扰。

---

## 2. 计划拆分范围（待展开时建档 `T01`–`T03`）

```text
(E01-T05 + E02-T02，无需等 E02-T06) ─► P1 [feat] 预览书签注入 + One DOCX 契约 + pdf.js LayoutMap
                                                │
                                                ├─► P2 [feat] split 分屏联动 + 分页虚线 + 修订批注开关
                                                │
(衔接 E02-T06 NativeShell TOC 样式) ───────────┴─► P3 [feat] fieldCacheHints TOC 真实页码闭环
```

1. **`P1 [feat]` 预览书签注入、`One DOCX` 契约与 `pdf.js` `LayoutMap`（前置依赖：`E01-T05`, `E02-T02`）**：
   - `docx_compiler/assembler.rs` & `mod.rs`：新增 `BookmarkInjectionMode`（导出关闭、预览开启）；书签命名 `od` + `base32(sha256(blockId))`（`<= 40` 字符，**严禁 `_` 开头**）；`w:id` 从全包最大 id + 1 分配（不触碰 `_Toc*`/`_Ref*`）；按块类型（段落、列表、表首格+长表步进锚、图片 `w:drawing`、`Toc` 复杂域外部标题段、`PageBreak`、`SectionBreak` 映至下块）精确安放零宽书签。
   - 外部 `.docx` 通道（`render_service/`）：仅操作 `<app_data_dir>/render-cache/tmp/` 副本，用 `quick-xml` 流式注入顶层段落书签 `odp<n>`，绝不修改用户原 `.docx`。
   - 实测与契约验证：测试空段书签表现（若空段不出书签则在 `src/lib/pdf/layoutMap.ts` 按上下相邻锚点线性插值）、验证 1000 个书签导出耗时增量 `< 10%` 与加/不加书签 PDF 文本坐标逐页一致、入库 `strip_od_bookmarks(preview_bytes) == export_bytes` 契约测试；LO 开启 `ExportBookmarksToPDFDestination`。
2. **`P2 [feat]` 升级 `split` 双栏双向同步、分页虚线与修订批注切换（前置依赖：`P1`）**：
   - `DocumentCanvas.tsx`：`split` 视图升级为「编辑画布 | 页面真值视图」并排联动（保留分屏右侧切回源码的扩展能力）。
   - `PdfJsSurface.tsx` & `PagedPreview.tsx`：基于 `LayoutMap` 实现点击互跳、分段线性滚动同步（`rAF` + 防循环锁；后台双缓冲刷新按视口 `blockId` 恢复锚点）、画布“Word 第 N 页”分页虚线、基于 `src/lib/docDiff.ts` 的块级“待同步真值”状态指示。
   - `DocxPreviewPane.tsx` & `LiveOdDocxPreview.tsx`：新增「最终状态 / 全部标记」开关透传 `markup: "final" | "all"`（对应 `wdExportDocumentContent` vs `wdExportDocumentWithMarkup`）。
3. **`P3 [feat]` `fieldCacheHints` 目录真实页码闭环与去弹窗（前置依赖：`P1`, 衔接 `E02-T06`）**：
   - `models/` 新增 `FieldCacheHints { heading_pages: BTreeMap<String, usize>, total_pages: Option<usize>, converged: bool }`；`media_renderer.rs::write_toc_block` 使用原生/投影 `TOC 1..4` 样式并填入真实页码（无提示时才回落估算）。
   - `converged == true` 时省略 `w:updateFields="true"`；`export_docx` 在可用真值引擎下最多执行 **2 轮编译-测页收敛**，绝不通过 Word `SaveAs` 污染包结构，确保同输入字节 SHA-256 100% 确定性。

---

## 3. 跨边界红线与归档标准

- **通用工程红线**：遵循 `AGENTS.md`（DAG 分层、`Zero-null` IPC、Code-to-Doc 与 `npm run verify`）；**冻结 `src/lib/paginator/`**。
- **One DOCX 不变式**：`strip_od_bookmarks(preview_bytes) == export_bytes` 必须有自动化契约测试守卫；书签注入绝不改变文本坐标或分页。
- **书签命名红线**：必须以字母 `od` 开头（禁止 `_`），长度 `<= 40` 字符，且绝不插入复杂域结果内部。
- **归档退出条件**：展开后的全部子任务在 `BOARD.md` 均达 `DONE`，`npm run verify` 全绿，分屏互跳、画布分页虚线、TOC 无弹窗导出均通过实机验证；归档时整目录移至 `archive/<YYYY-MM>-E03-layout-map-and-sync/`。

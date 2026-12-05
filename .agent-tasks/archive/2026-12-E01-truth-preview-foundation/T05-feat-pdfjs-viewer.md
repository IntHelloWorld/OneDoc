# E01-T05：基于 `pdfjs-dist/web/pdf_viewer` 构建 `DocxRenderSurface` 并重写 `PdfPreviewPane`

- **子任务 ID**：`E01-T05`
- **所属主任务**：[E01-truth-preview-foundation](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E01-T04`
- **预估体量**：~450–600 行 TS/TSX/CSS

---

## 1. 目标与背景

前端消费 `E01-T04` 渲染出的真值 PDF，直接采用 Mozilla 官方成熟组件 `pdfjs-dist/web/pdf_viewer`（Apache-2.0：`PDFViewer`、`PDFLinkService`、`PDFFindController`、`EventBus`），避免重复编写 PDF 虚拟滚动、文本选择层、搜索高亮与缩放逻辑。同时顺带彻底重写目前只显示纯文本卡片的 `src/components/docx/PdfPreviewPane.tsx`。

---

## 2. 涉及文件与符号

- `package.json`：新增 `pdfjs-dist`（确保 worker 资源随 Vite 正确打包，离线可用无 CDN 外链）。
- `src-tauri/tauri.conf.json`：核对并启用 Tauri asset protocol（允许 WebView 安全加载 `<app_data_dir>/render-cache/*.pdf` 与本地 `.pdf` via `convertFileSrc`，保持既有 Known Limitation 注释纪律）。
- `src/components/pdf/PdfJsSurface.tsx`（新建）：封装 `pdfjs-dist/web/pdf_viewer`（双缓冲切换/保留旧视图直到新 PDF 首屏渲染完、缩放/适合宽度、页码追踪、文本层查找、`EventBus` 回调）；供外部 `.pdf` 与 Word 真值预览共享。
- `src/components/canvas/LiveOdDocxPreview.tsx` & `LiveOdDocxChrome.tsx`：
  - 优先触发 `render_docx_pdf` 真值渲染管线（编辑空闲 1.2–2.0s 且 `!isAgentRunning` 时触发）；
  - 渲染成功时通过 `PdfJsSurface` 展示真值 PDF，工具栏明确徽标显示当前引擎（如 `"Word 16 · 1.1s"` / `"WPS · 缓存命中"`）；
  - 若本机无真值引擎或渲染超时降级时，平滑回落到既有 `docx-preview` + `paginator` 近似层，工具栏明确显示 `"近似预览"` 与缺失引擎引导提示。
- `src/components/docx/DocxPreviewPane.tsx`：
  - 外部 `.docx` 默认使用 `render_docx_pdf`（`fields: "none"`）渲染；
  - 在工具栏保留/增加「在系统 Word 中打开」快捷按钮（复用 `open_external_url` 或系统打开方式）与回落近似切换开关。
- `src/components/docx/PdfPreviewPane.tsx`：
  - 用 `PdfJsSurface` 替换原有的 `parsePdfPages(rawText)` 纯文本卡片列表，保留“搜索（接入 `PDFFindController`）”、“@引用为 AI 参考资料”、“导入为可编辑文档”按钮功能。
- `src/components/canvas/DocumentCanvas.tsx`：更新视图标签文案（`preview` → `"编辑"`，`docx_preview` → `"页面"`，保持底层 `ViewMode` 字面量不变以兼容持久化）。

---

## 3. 详细技术规格

1. **离线 Worker 打包**：通过 Vite `import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"` 配置 `GlobalWorkerOptions.workerSrc`，禁止请求外网 CDN。
2. **双缓冲零闪烁更新**：当用户在 `.od` 模式下微调样式或内容触发重新渲染时，后台静默加载新 PDF 到隐藏实例或先保留旧页面容器直至新 PDF `pagesloaded` 完成再原子切换，避免白屏闪烁。
3. **DAG 合规**：`src/components/pdf/` 属于 UI Feature 层，不得反向污染 `src/components/common/` 或 `src/lib/` 纯算法层；运行 `npm run check:cycles` 确保 0 循环依赖、0 DAG 违规。

---

## 4. 红线与同步要求

- **禁止 base64 传大 PDF**：PDF 加载使用 `convertFileSrc(pdfPath)` 或流式范围读取，避免大文档 IPC OOM。
- **不删除既有 `docx-preview`**：作为无引擎机器的“即时近似”兜底保留，但冻结 `src/lib/paginator/` 不再做侵入式功能新增。
- 若新增或改动前端模块边界或布局，同步 `docs/architecture/FRONTEND_AND_STATE.md` 与 `docs/architecture/OVERVIEW.md`。

---

## 5. 验收标准与验证命令

- [x] 打开外部 `.pdf` 文件呈现真实图文排版、可框选文本、支持搜索与缩放（`PdfJsSurface` + `PDFFindController` 离线打包，自动化组件单测通过；Tier 2 桌面验收通过）。
- [x] 在装有 Word 的 Windows 机器打开 `.od` 切到「页面」视图或打开外部 `.docx`，接入 `renderDocxPdf` + `PdfJsSurface`（自动化单测与契约门禁通过；Tier 2 桌面验收通过）。
- [x] 无 Word/LO 环境自动平滑降级到 `docx-preview` 并显示 `"近似"` 徽标。
- [x] 运行以下命令全绿：
  - `npm run verify`（已在 `e8c3747` 全绿通过；后续布局修复 `b440635` 复验全绿）
  - 启动 `npm run tauri dev` 完成 Tier 2 Windows 桌面端（WebView2 CDP `1440x900`）`.od` / `.docx` / `.pdf` 三类文件预览验收（详见 `.agent-acceptance/2026-12-05-E01-E02/report.md` 与 `.agent-acceptance/2026-12-05-ui-layout-fix/report.md`）。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:fontdb-feat`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T13:38:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e01-t05-feat-pdfjs-viewer`, landed `e8c3747`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `e8c3747` (`typecheck`, `test:fe` 27/205, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles` 177, `vite build`, `test:rust` 131+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (Tier 2 desktop acceptance PASS; E01 archived to archive/2026-12-E01-truth-preview-foundation)
- **Decisions**：引入离线 `pdfjs-dist` (`6.5.438`) + `protocol-asset` (`http-range v0.1.6`) + 严格文件扩展白名单 `open_local_file` (`47 == 47` IPC，保持 `open_external_url` 仅 `http(s)` 与 `"csp": null` 不变)；抽取 `PdfJsSurface`、`useLiveOdTruthRender`、`DocxPreviewChrome`、`useExternalApproxDocx` 保持模块 `<=550L` 与 `0/0` DAG。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建，待 `E01-T04` 完成后解锁。
- `2026-12-05`：完成 `E01-T05` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`e8c3747 [feat] fix truth/approx recovery state, gate PDF reloads, and modularize docx preview panes`。
- `2026-12-06`：完成 `E01` Tier 2 Windows 桌面全链路功能与视觉录屏验收（`npm run tauri dev` + WebView2 CDP `1440x900`，涵盖 `.od` 真值预览/双缓冲分屏、外部 `.docx` 真值与近似切换、外部 `.pdf` 渲染/搜索；结论见本地 `.agent-acceptance/2026-12-05-E01-E02/report.md`，后续分屏/工具栏与工作区选择器修复 `b440635` 经 `.agent-acceptance/2026-12-05-ui-layout-fix/report.md` 复验全绿），随 `E01` 归档至 `archive/2026-12-E01-truth-preview-foundation`。

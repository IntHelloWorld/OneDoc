# E01：真值预览通路与安全基线（M1 Preview Track）

- **主任务 ID**：`E01`
- **所属里程碑**：M1
- **前置依赖**：无（可与 `E02` 并行启动；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与用户价值

1. 消除当前 `pdf_exporter/engines.rs` 中可能导致用户未保存 Word 文档被强行关闭的高危数据丢失隐患，以及 `font_checker.rs` 中 `仿宋_GB2312` 等字体的误报。
2. 建立基于用户本机默认 `.docx` 宿主（Microsoft Word / WPS，回退 LibreOffice 持久 profile）的纯 Rust 自重启常驻渲染服务与磁盘缓存，将真值渲染耗时从“每次冷启 3–8 秒”压降至热态秒级响应。
3. 引入 Apache-2.0 `pdfjs-dist/web/pdf_viewer` 官方阅读器组件打造统一 `DocxRenderSurface`，同时打通 `.od` 实时真预览、外部 `.docx` 预览与 `.pdf` 视觉阅读（彻底升级纯文本版 `PdfPreviewPane.tsx`），实现“软件内预览跟 Word 打开一模一样”。

---

## 2. 子任务依赖图与拆解表

```text
T01 [fix] engines.rs 安全加固 ──┐
T03 [spike] Rust COM Worker ───┼─► T04 [feat] --render-worker + RenderService + 3 IPC
                               │                                 │
T02 [feat] fontdb 三态字体检查 ┘ (独立并行)                       ▼
                                                     T05 [feat] pdf_viewer 渲染端 & PdfPreviewPane 重写
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E01-T01` | `[fix]` | 无 | 修复 `engines.rs` 优先序、超时、禁宏与 `$word.Quit` 数据丢失隐患，接入 `winreg` | [T01-fix-engines-safety.md](./T01-fix-engines-safety.md) |
| `E01-T02` | `[feat]` | 无 | 用 `fontdb` 替换手写扫描与 `reg.exe`，实现精确/别名/缺失三态字体报告 | [T02-feat-fontdb-report.md](./T02-feat-fontdb-report.md) |
| `E01-T03` | `[spike]` | 无 | 3 天限时验证纯 Rust `windows` crate 自重启 COM Worker（Word/WPS 与 Plan B 决策门，非 PR） | [T03-spike-com-worker.md](./T03-spike-com-worker.md) |
| `E01-T04` | `[feat]` | `E01-T01`, `E01-T03` | 生产化 `onedoc.exe --render-worker` + `render_service` 队列/磁盘缓存 + 3 个 IPC | [T04-feat-render-worker-service.md](./T04-feat-render-worker-service.md) |
| `E01-T05` | `[feat]` | `E01-T04` | 引入 `pdfjs-dist/web/pdf_viewer` 实现 `DocxRenderSurface` 并重写 `PdfPreviewPane` | [T05-feat-pdfjs-viewer.md](./T05-feat-pdfjs-viewer.md) |

---

## 3. 跨边界红线与归档标准

- **通用工程红线**：`ADR-0002` 纯 Rust 零 C/C++ 编译约束、Zero-`null` IPC DTO 与 Code-to-Doc 同步规则遵循 `AGENTS.md`；本 Epic 增量校验详见各子任务规格。
- **三角色分工与 `ViewMode` 约束**：沿用 `"preview" | "docx_preview" | "split" | "source"` 字面量免状态迁移——`preview`（编辑画布，60fps + AI 流式），`docx_preview`（真值 PDF，通过 `winreg` 读 `HKCR\.docx` 确定 Word/WPS → LO 持久 profile → 无，前端用官方 `pdfjs-dist/web/pdf_viewer` + `convertFileSrc`），无真值时回落 `docx-preview` 并标“近似”，冻结 `src/lib/paginator/`。
- **COM Worker 安全底线**：跳过 PowerShell，采用自重启 `onedoc.exe --render-worker`（STA + `CoRegisterMessageFilter` + `AutomationSecurity=ForceDisable` + `DisplayAlerts=None` + 空 `PasswordDocument` + `Application.Caption` GUID 查 PID + `Documents.Count > 0` 拒绝抢占共享实例 + Tauri 看门狗；若 3 天 Spike 超时启动 `OfficeToPDF` JSONL Plan B）。打字/AI 流式期间不触发真值渲染（空闲 1.2–2s 后触发）。
- **预览 Non-Goals**：不自研全功能 OOXML 排版引擎、不自研 PDF 查看器 UI、不在 Rust 侧解析 PDF outline、不采用 `IPreviewHandler`/OLE/ActiveX 主通路、不引入 ONLYOFFICE/SuperDoc/LO WASM/Word Online、安装包不捆绑 LibreOffice、不在 PDF 真值视图直接编辑。
- **归档退出条件**：`T01`–`T05` 在 `BOARD.md` 全部达到 `DONE`（含代码合并/Commit SHA 记录与 `T03-spike-com-worker.md` 实测裁决落盘），本地 `npm run verify` 全绿，且在 Windows 桌面端完成 `.od` 实时真值预览、外部 `.docx`、外部 `.pdf` 的 12 步实机冒烟验证；归档时整目录移至 `archive/<YYYY-MM>-E01-truth-preview-foundation/`。

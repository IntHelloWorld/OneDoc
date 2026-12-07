# E03：`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环（M2 Preview & Sync Track）

- **主任务 ID**：`E03`
- **所属里程碑**：M2
- **前置依赖**：`E01-T05`、`E02-T02`、`E02-T06`、`E08`（均已归档至 `archive/`；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与用户价值

1. 利用 `EmissionLedger` 与预览态零宽 `od*` 书签注入，直接复用 `pdf.js` 现成的 `getOutline()` / `getDestinations()` / `getPageIndex()` 提取精确的 `blockId -> (page, yRatio, dest)` `LayoutMap`，不在 Rust 侧重复开发复杂的 PDF 版面解析器。
2. 打通“左边语义编辑、右边真值页面”的**核心双向工作流**：点击 PDF 定位到编辑器对应块、点击大纲/块直跳 PDF 页、分屏分段线性滚动同步、画布内实时显示“Word 第 N 页”分页虚线以及基于 `docDiff.ts` 的局部改动过期轻提示，并开放“最终状态 / 全部标记（修订与批注）”切换。
3. 通过 **`fieldCacheHints` 闭环**把真值渲染器跑出的真实标题页码回灌给 Rust 编译器，确定性写出准确的 TOC 目录页码（使用 `TOC 1..4` 样式）并去掉 `w:updateFields="true"`（以及 `w:dirty="true"`），彻底消除导出的 `.docx` 在 Word 中打开时弹出“是否更新域”的弹窗干扰。

---

## 2. 子任务依赖图与拆解表

```text
(E01-T05 + E02-T02) ─► T01 [feat] 预览书签注入 + One DOCX 契约 + pdf.js LayoutMap
                          │
                          ├─► T02 [feat] split 分屏联动 + 分页虚线 + 过期指示 + 修订批注开关
                          │
(衔接 E02-T06) ───────────┴─► T03 [feat] fieldCacheHints TOC 2 轮收敛与去更新域弹窗
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E03-T01` | `[feat]` | `E01-T05`, `E02-T02` | 预览书签注入、`One DOCX` 契约、外部 `.docx` 副本 `odp<n>` 与 `pdf.js` `LayoutMap` | [T01-feat-bookmarks-one-docx-and-layout-map.md](./T01-feat-bookmarks-one-docx-and-layout-map.md) |
| `E03-T02` | `[feat]` | `E03-T01` | 升级 `split` 双栏双向同步、画布分页虚线、块级过期提示与「最终状态 / 全部标记」切换 | [T02-feat-split-sync-page-lines-and-markup.md](./T02-feat-split-sync-page-lines-and-markup.md) |
| `E03-T03` | `[feat]` | `E03-T01`, `E02-T06` | `FieldCacheHints` 2 轮收敛、`TOC 1..4` 样式、真实目录页码回填与去更新域弹窗 | [T03-feat-field-cache-hints-toc-convergence.md](./T03-feat-field-cache-hints-toc-convergence.md) |

---

## 3. 跨边界红线与归档标准

- **通用工程红线**：遵循 `AGENTS.md`（Rust 5 层 DAG、前端 `check:cycles` 0/0、单文件物理行 `<= 800`、`Zero-null` IPC、53 == 53 IPC 命令对齐、Code-to-Doc 与 `npm run verify`）；**冻结 `src/lib/paginator/`**。
- **One DOCX 不变式**：`strip_od_bookmarks(preview_bytes) == export_bytes` 必须有自动化契约测试守卫；书签注入绝不改变文本坐标或分页。
- **书签命名红线**：必须以字母 `od` 开头（`od` + 24 位小写 RFC 4648 Base32，`<= 40` 字符，禁止 `_` 开头），外部 `.docx` 副本使用 `odp<n>`，且绝不插入复杂域结果内部。
- **归档退出条件**：`T01`–`T03` 在 [BOARD.md](../../BOARD.md) 均达 `DONE`，`npm run verify` 全绿，完成 **Tier 2** Windows 桌面端（`npm run tauri dev` + WebView2 CDP + Microsoft Word 16.0）全链路验收（分屏互跳、画布分页虚线、脏块指示、修订切换、TOC 无弹窗确定性导出），归档时整目录通过 `git mv` 移至 `archive/<YYYY-MM>-E03-layout-map-and-sync/`。

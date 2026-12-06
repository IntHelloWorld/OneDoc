# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E03` | **`LayoutMap` 书签映射、分屏联动与 TOC 页码闭环**：`od*` 书签、`pdf.js` `getOutline()`、`split` 双向同步/分页虚线与 `fieldCacheHints` | Epic | `PLANNING` | `E01-T05`, `E02-T02`, `E02-T06` | - | [EPIC.md](./active/E03-layout-map-and-sync/EPIC.md) |
| `E04` | **`.dotx` 模板复用闭环（插槽、DOCPROPERTY、骨架、自定义角色）**：`prefix`/`suffix`、字段表单、骨架/片段、`Word` 往返与 `<p role="...">` | Epic | `PLANNING` | `E01-T05`, `E02-T06` | - | [EPIC.md](./active/E04-template-reuse-loop/EPIC.md) |
| `E05` | **高阶文档表达力与近似兜底收敛**：`native` 多级标题编号、上下标/列表/脚注/SEQ、合并单元格、OMML 公式（独立）、高级 UI（独立）与 `check:fidelity` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E07` | **全仓文件体量门禁与大型测试模块化重构**：统一 800 行硬上限（纯数据表受控豁免）、`helpers/` 与 Rust `tests/` 规范及 19 个超标文件拆分 | Epic | `TODO` | - | - | [EPIC.md](./active/E07-file-size-guard-and-test-modularization/EPIC.md) |
| `E07-T01` | 确立各测试区 `helpers/` 与 Rust `tests/` 子模块布局契约（更新 `testLayout.test.ts` 与测试指南） | `[chore]` | `DONE` | - | `9a5812b [chore] allow co-located test helpers and Rust tests submodule dirs` | [T01-chore-test-helper-layout-contract.md](./active/E07-file-size-guard-and-test-modularization/T01-chore-test-helper-layout-contract.md) |
| `E07-T02` | 拆分 `scripts/verify-docs.mjs`（2,285L）为薄入口与分域校验子模块 | `[refactor]` | `DONE` | - | `60f93a9 [refactor] split verify-docs into domain invariant modules` | [T02-refactor-verify-docs-script.md](./active/E07-file-size-guard-and-test-modularization/T02-refactor-verify-docs-script.md) |
| `E07-T03` | 拆分超标生产逻辑模块（`providerUtils.ts` / `converter.ts` / `engines.rs`） | `[refactor]` | `DONE` | - | `2dbe6d3 [refactor] split oversized providerUtils, odxml converter, and pdf_exporter engines` | [T03-refactor-oversized-prod-modules.md](./active/E07-file-size-guard-and-test-modularization/T03-refactor-oversized-prod-modules.md) |
| `E07-T04` | 拆分跨子系统集成测试（`agent-engine-sidecar.test.mjs` 与 `workspace-sync.test.mjs`） | `[refactor]` | `TODO` | `E07-T01` | - | [T04-refactor-integration-tests.md](./active/E07-file-size-guard-and-test-modularization/T04-refactor-integration-tests.md) |
| `E07-T05` | 拆分纯 Sidecar 测试（`credential-store`、`auth-channels` 与 `rpc-smoke`） | `[refactor]` | `TODO` | `E07-T01` | - | [T05-refactor-sidecar-tests.md](./active/E07-file-size-guard-and-test-modularization/T05-refactor-sidecar-tests.md) |
| `E07-T06` | 拆分前端与契约 Vitest 套件（`pdfViewerPanes.test.tsx` 与 `agentProtocolAndTools.test.ts`） | `[refactor]` | `TODO` | `E07-T01` | - | [T06-refactor-frontend-vitest-suites.md](./active/E07-file-size-guard-and-test-modularization/T06-refactor-frontend-vitest-suites.md) |
| `E07-T07` | 拆分 4 个 Rust 文档核心白盒单测模块（`docx_inspector` / `docx_compiler` / `od_format` / `docx_patcher`） | `[refactor]` | `TODO` | `E07-T01` | - | [T07-refactor-rust-docx-and-od-tests.md](./active/E07-file-size-guard-and-test-modularization/T07-refactor-rust-docx-and-od-tests.md) |
| `E07-T08` | 拆分 Rust `render_service` / `pdf_exporter` 单测与 `ipc_contract` / `docx_inspector_golden` 集成套件 | `[refactor]` | `TODO` | `E07-T01`, `E07-T03` | - | [T08-refactor-rust-render-export-and-golden-tests.md](./active/E07-file-size-guard-and-test-modularization/T08-refactor-rust-render-export-and-golden-tests.md) |
| `E07-T09` | 落地全仓 800 行硬上限门禁脚本（`scripts/check-file-size.mjs`）、单测、接入 `verify:fe` 并同步 SSOT 文档 | `[chore]` | `TODO` | `E07-T02`, `E07-T03`, `E07-T04`, `E07-T05`, `E07-T06`, `E07-T07`, `E07-T08` | - | [T09-chore-file-size-gate-and-docs.md](./active/E07-file-size-guard-and-test-modularization/T09-chore-file-size-gate-and-docs.md) |

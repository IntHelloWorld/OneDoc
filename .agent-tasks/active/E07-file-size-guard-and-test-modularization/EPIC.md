# E07：全仓文件体量门禁与大型测试模块化重构（File Size Guard & Test Modularization）

- **主任务 ID**：`E07`
- **所属里程碑**：Engineering Quality & Maintainability
- **前置依赖**：无（与 `E03` / `E04` / `E05` 功能管线正交，动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与工程价值

全仓当前存在 **19 个超过 800 物理行的源文件与测试文件**（其中跨子系统集成测试高达 `3,848` 行与 `3,160` 行，`scripts/verify-docs.mjs` 达 `2,285` 行，Rust 模块单测高达 `2,174` 行，Sidecar 测试高达 `1,881` 行）。巨型单文件不仅难以维护定位，也超出单次代码审阅与 AI 上下文高效窗口。本 Epic 通过“规则确立 → 纯重构拆分 → 程序化硬门禁兜底”三阶段闭环根治体量膨胀：

1. **全仓 800 物理行硬上限与受控豁免**：通过零依赖脚本 `scripts/check-file-size.mjs`（`npm run check:file-size`，接入 `npm run verify:fe` 与 `npm run verify`）扫描全仓 `.ts` / `.tsx` / `.mts` / `.cts` / `.js` / `.jsx` / `.mjs` / `.cjs` / `.rs` / `.css` 文件（忽略 `node_modules`、`target`、`dist`、`.git`、`.agent-acceptance`、`.agent-tasks`、`coverage`、`build`、`.stitch`、`src-tauri/tests/fixtures`）。默认硬上限 **800 物理行**；仅允许**纯声明式数据表**实名进入 `ALLOWLIST`（本轮仅 `src/presets/stylePresets.ts`，`maxLines: 900`、`category: "declarative-data-table"`、附明文理由），普通逻辑代码与测试文件严禁豁免，且脚本自检陈旧或超限豁免条目。软目标仍保持 `AGENTS.md` 的 `150–480` 行与避免 `<80` 行碎片化。
2. **统一 `helpers/` 与 Rust `tests/` 子模块规范**：在 `tests/contracts/testLayout.test.ts` 与 `docs/guides/DEVELOPMENT_AND_TESTING.md` 中正式放行各区专属共享辅助目录：
   - 前端：`src/**/__tests__/helpers/*.{ts,tsx}`（禁止 `*.test.*` / `*.spec.*`）
   - 跨子系统集成：`tests/integration/helpers/*.mjs`（禁止 `*.test.*` / `*.spec.*`）
   - 纯 Sidecar：`agent-sidecar/test/helpers/*.mjs`（与 `unit`、`integration`、`smoke` 并列，禁止 `*.test.*` / `*.spec.*`，且强制执行零前端 `src/` 与零 `esbuild` 导入隔离扫描）
   - Rust 白盒单测：`src-tauri/src/<mod>/tests/{mod.rs, helpers.rs, <topic>_tests.rs}` 目录模块（保持 `<mod>/mod.rs` 单行 `#[cfg(test)] mod tests;`，子模块统一 `use super::super::*;`，零 `pub(crate)` 可见性扩张）；Rust 黑盒测试复用 `src-tauri/tests/common/`。
3. **清零全部 19 个超标文件**：将 `scripts/verify-docs.mjs`、3 个超标生产逻辑模块（`providerUtils.ts`、`converter.ts`、`engines.rs`）及 15 个超标测试文件全部拆分至 `<= 800` 行，严格保持零断言削弱、1:1 测试用例守恒。

---

## 2. 子任务依赖图与拆解表

```text
T01 [chore] Test Helper Layout Contract (helpers/ + Rust tests/ dir)
  ├──► T04 [refactor] Cross-Subsystem Integration Tests (agent-engine-sidecar & workspace-sync)
  ├──► T05 [refactor] Pure Sidecar Tests (credential-store, auth-channels & rpc-smoke)
  ├──► T06 [refactor] Frontend Vitest & Contract Suites (pdfViewerPanes & agentProtocolAndTools)
  ├──► T07 [refactor] Rust Doc-Core Unit Tests (docx_inspector/compiler/patcher & od_format)
  └──► T08 [refactor] Rust Render/Export & Golden Tests (also waits on T03)
T02 [refactor] Modularize scripts/verify-docs.mjs (independent)
T03 [refactor] Modularize Oversized Prod Modules (providerUtils / converter / engines.rs; independent)
       │
       ▼ (T02..T08 all DONE)
T09 [chore] Enforce 800-Line Hard Cap Gate (scripts/check-file-size.mjs + verify:fe + Docs)
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E07-T01` | `[chore]` | 无 | 确立各区 `helpers/` 与 Rust `tests/` 子模块布局契约并同步测试指南 | [T01-chore-test-helper-layout-contract.md](./T01-chore-test-helper-layout-contract.md) |
| `E07-T02` | `[refactor]` | 无 | 拆分 `scripts/verify-docs.mjs`（2,285L）为薄入口与分域校验子模块 | [T02-refactor-verify-docs-script.md](./T02-refactor-verify-docs-script.md) |
| `E07-T03` | `[refactor]` | 无 | 拆分超标生产逻辑模块 `providerUtils.ts`、`converter.ts` 与 `engines.rs` | [T03-refactor-oversized-prod-modules.md](./T03-refactor-oversized-prod-modules.md) |
| `E07-T04` | `[refactor]` | `E07-T01` | 拆分跨子系统集成测试 `agent-engine-sidecar.test.mjs` 与 `workspace-sync.test.mjs` | [T04-refactor-integration-tests.md](./T04-refactor-integration-tests.md) |
| `E07-T05` | `[refactor]` | `E07-T01` | 拆分纯 Sidecar 测试 `credential-store`、`auth-channels` 与 `rpc-smoke` | [T05-refactor-sidecar-tests.md](./T05-refactor-sidecar-tests.md) |
| `E07-T06` | `[refactor]` | `E07-T01` | 拆分前端与契约 Vitest 套件 `pdfViewerPanes.test.tsx` 与 `agentProtocolAndTools.test.ts` | [T06-refactor-frontend-vitest-suites.md](./T06-refactor-frontend-vitest-suites.md) |
| `E07-T07` | `[refactor]` | `E07-T01` | 拆分 4 个 Rust 文档核心白盒单测模块（`docx_inspector` / `docx_compiler` / `od_format` / `docx_patcher`） | [T07-refactor-rust-docx-and-od-tests.md](./T07-refactor-rust-docx-and-od-tests.md) |
| `E07-T08` | `[refactor]` | `E07-T01`, `E07-T03` | 拆分 Rust `render_service` / `pdf_exporter` 单测与 `ipc_contract` / `docx_inspector_golden` 集成套件 | [T08-refactor-rust-render-export-and-golden-tests.md](./T08-refactor-rust-render-export-and-golden-tests.md) |
| `E07-T09` | `[chore]` | `E07-T02`, `E07-T03`, `E07-T04`, `E07-T05`, `E07-T06`, `E07-T07`, `E07-T08` | 落地 `scripts/check-file-size.mjs`（800 行硬门禁）、单测、接入 `verify:fe` 并同步 SSOT 文档 | [T09-chore-file-size-gate-and-docs.md](./T09-chore-file-size-gate-and-docs.md) |

---

## 3. 跨边界红线与归档标准

- **`[refactor]` 纯净度铁律**：`T02`–`T08` 严禁混入功能修改、行为改变或线程模型变更；测试拆分必须保持 **1:1 测试用例数守恒**，严禁削弱、删减现有断言或修改 Golden fixture 内容（仅允许抽离共享 Helper 与拆分文件）。
- **超过 1,000 行文件的两步 `git mv` 历史保护**：涉及以下 11 个超过 1,000 行的文件——`scripts/verify-docs.mjs`、`tests/integration/agent-engine-sidecar.test.mjs`、`tests/integration/workspace-sync.test.mjs`、`agent-sidecar/test/integration/credential-store.test.mjs`、`agent-sidecar/test/integration/auth-channels.test.mjs`、`src/components/__tests__/pdfViewerPanes.test.tsx`、`src-tauri/src/docx_inspector/tests.rs`、`src-tauri/src/docx_compiler/tests.rs`、`src-tauri/src/render_service/tests.rs`、`src-tauri/src/od_format/tests.rs`、`src-tauri/src/docx_patcher/tests.rs`——在任务分支执行重命名/迁入主核子文件时必须先提交纯 `git mv` 提交，再提交后续切分，确保 `git log --follow` 完整。
- **Rust 白盒可见性约束**：升级为 `src-tauri/src/<mod>/tests/` 目录后，子模块一律通过 `use super::super::*;` 访问宿主私有项，**严禁扩大 `pub(crate)` 或 `pub` 可见性**。
- **Sidecar 纯净隔离**：`agent-sidecar/test/` 下任意位置（含新增 `helpers/`）严禁导入前端 `src/` 路径或 `"esbuild"`。
- **公共入口与文档链接同步**：被跨边界契约、文档或脚本直接引用的公共入口（`scripts/verify-docs.mjs`、`src/lib/providerUtils.ts`、`src/lib/odxml/converter.ts`、`src-tauri/src/pdf_exporter/engines.rs`、`src-tauri/tests/ipc_contract.rs`、`agent-sidecar/test/smoke/rpc-smoke.mjs`）必须保留稳定入口与既有导出/符号签名，不得引入永久过渡性空壳；各拆分任务同步更新受影响的 `docs/guides/DEVELOPMENT_AND_TESTING.md` 等相对链接，确保每一步 `npm run check:docs`（`INV-4`）均绿灯。
- **验收层级（Tier 0）与归档退出条件**：`E07` 全部 9 个子任务均不涉及可见 UI 交互或 IPC 语义变更，统一按 **Tier 0** 执行 `npm run verify` 门禁。当 `T01`–`T09` 全部标 `DONE` 落地 `main`、`npm run verify`（含 `npm run check:file-size`）全绿（仅 `src/presets/stylePresets.ts` 在受控豁免表内，其余违规为 `0`），并在归档前置说明中记录 `npm run verify` 与 `node scripts/check-file-size.mjs --top 20` 摘要后，通过 `git mv` 归档至 `.agent-tasks/archive/<YYYY-MM>-E07-file-size-guard-and-test-modularization/`。

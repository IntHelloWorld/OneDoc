# E07-T01：确立各测试区 `helpers/` 与 Rust `tests/` 子模块布局契约

- **子任务 ID**：`E07-T01`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[chore]`
- **前置依赖**：无
- **预估体量**：~120–200 行测试契约与文档同步

---

## 1. 目标与背景

当前 `tests/contracts/testLayout.test.ts` 严格限制各测试区目录内仅允许存在测试文件（或根级 `tests/setup/`），导致大型测试文件（1,200–3,800 行）无法就近抽离共享 Harness / Mock Helper。本任务在保持四区隔离与纯 Sidecar 隔离前提下，将就近 `helpers/` 目录规范与 Rust `tests/` 目录模块规范正式纳入布局契约与测试指南，为后续 `T04`–`T08` 并行拆分奠定前置规范基础。

---

## 2. 涉及文件与符号

- `tests/contracts/testLayout.test.ts`：
  - **前端 `src/**/__tests__/helpers/`**：允许在 `__tests__/` 下设立直接子目录 `helpers/`（仅允许一层 `helpers/*.ts` / `helpers/*.tsx`），严格禁止 `helpers/` 内出现 `*.test.*` / `*.spec.*` 文件；所有测试文件仍必须直接位于 `__tests__/` 下且符合 `.test.ts(x)` 命名。
  - **跨子系统集成 `tests/integration/helpers/`**：允许在 `tests/integration/` 下设立 `helpers/` 目录（存放 `*.mjs` 共享 Harness），严格禁止 `helpers/` 内出现 `*.test.*` / `*.spec.*` 文件；其余直属文件仍须匹配 `*.test.(ts|mjs)`。
  - **纯 Sidecar `agent-sidecar/test/helpers/`**：将 `"helpers"` 加入 `agent-sidecar/test/` 允许的顶级子目录白名单（与 `"integration"`、`"smoke"`、`"unit"` 并列），仅允许 `*.mjs`（禁止 `*.test.*` / `*.spec.*`），并将其一并纳入 `allSidecarTestFiles` 隔离扫描（严禁导入前端 `src/` 与 `"esbuild"`）。
  - **Rust `src-tauri/src/<mod>/tests/`**：放行标准 Rust 目录模块 `src-tauri/src/<mod>/tests/{mod.rs, helpers.rs, *_tests.rs}`（同时继续兼容现有平铺 `tests.rs` / `*_tests.rs`），校验 `tests/` 下仅允许 `mod.rs`、`helpers.rs`（或 `helpers/`）与 `*_tests.rs`。
  - 针对上述新规则补充/完善正向与边界契约断言（确保当前空 `helpers/` 与现有布局均可无误通过）。
- `docs/guides/DEVELOPMENT_AND_TESTING.md`：
  - 更新 §3.1 测试目录树、Placement Decision Matrix 与 Mandatory Layout & Isolation Rules，明确记录三区 `helpers/` 目录及 Rust `<mod>/tests/` 目录规范（同步说明 `scripts/check-cycles.mjs` 已跳过 `__tests__/` 因而天然跳过 `__tests__/helpers/`，`tsconfig.json` 已覆盖 `"src"`）。

---

## 3. 详细技术规格

1. **禁止测试与 Helper 混放或 runner 误扫**：
   - `vitest.config.ts` 通过 `src/**/*.test.ts(x)` 与 `tests/**/*.test.ts` 匹配用例，`agent-sidecar/package.json` 与 `package.json` 的 `test:integration` 通过 `**/*.test.mjs` 匹配用例。因此所有 `helpers/` 目录下**严禁出现 `*.test.*` 或 `*.spec.*`**，防止被测试运行器误当作空测试套件执行。
2. **严禁破坏 `src/lib/__tests__/` 子系统命名防线**：
   - 继续保留 `testLayout.test.ts` 对 `src/lib/__tests__/` 与 `src/types/` 的既有隔离限制。
3. **Sidecar 隔离零松动**：
   - `agent-sidecar/test/helpers/*.mjs` 必须与 `unit`、`integration`、`smoke` 一样接受正则隔离检查，杜绝通过 helper 间接引入 `../src/` 或 `esbuild`。
4. **验证前端 DAG 检查与 TypeScript 收录一致性**：
   - 确认 `tsconfig.json` 的 `"include"` 继续覆盖 `src/**/__tests__/helpers/`，`scripts/check-cycles.mjs` 自动跳过 `__tests__/` 而不把测试 helper 当作生产模块。

---

## 4. 红线与同步要求

- 严禁修改现有四区边界划分或放宽禁止项（如 `.spec.*`、`wave*`、`pr*`、松散根文件）。
- 文档修改全部使用英文（遵循 `AGENTS.md` 与 `INV-7` 英文文档校验）。

---

## 5. 验收标准与验证命令

- [x] `tests/contracts/testLayout.test.ts` 完整覆盖三区 `helpers/` 与 Rust `tests/` 子模块规则并全部通过。
- [x] `docs/guides/DEVELOPMENT_AND_TESTING.md` §3.1 同步更新且 `npm run check:docs`（`INV-1`–`INV-8`）全部 PASS。
- [x] **Tier 0** 全量门禁 `npm run verify` 退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (9a5812b)`
- **Claimed At**：`2026-12-06T10:25:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (`9a5812b` from `078018a`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T01` 已落地 `main`，下游 `E07-T04`、`E07-T05`、`E07-T06`、`E07-T07` 依赖已解除。
- **Decisions**：统一在三区建立就近 `helpers/` 目录并允许 Rust `<mod>/tests/{mod.rs, helpers.rs, *_tests.rs}`，避免跨模块辅助代码全部堆入根 `tests/setup/`。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t01-test-helper-layout` 完成三区 `helpers/` 与 Rust `tests/` 子模块契约并经独立审查通过后以 `--ff-only` 合入 `main`（`9a5812b [chore] allow co-located test helpers and Rust tests submodule dirs`）。主工作区全栈 `npm run verify` 全绿（Vitest 37 文件 / 250 用例、`testLayout.test.ts` 6/6、`test:sidecar` 33 + RPC smoke、`test:integration` 53、`check:cycles` 185 模块 0 环/0 违规、`cargo test` 144 单元 + 16 集成、`clippy` 0 警告、`check:docs` `INV-1`–`INV-8` 全通）。

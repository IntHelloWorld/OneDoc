# E07-T06：拆分前端与契约 Vitest 套件（`pdfViewerPanes` & `agentProtocolAndTools`）

- **子任务 ID**：`E07-T06`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E07-T01`
- **预估体量**：~2,113 行 Vitest 套件拆解（1,278L + 835L）

---

## 1. 目标与背景

前端 Vitest 测试中共有 2 个文件超过 800 物理行：`src/components/__tests__/pdfViewerPanes.test.tsx`（1,278L，11 个测试，约 354L 共享 `pdfjs-dist` 与 Store Mock 夹具）以及 `tests/contracts/agentProtocolAndTools.test.ts`（835L，7 个测试，约 233L 公共 setup）。本任务按功能切片拆解为专注的 Vitest 套件（每份 `<= 800` 行）。

---

## 2. 涉及文件与符号

1. **`src/components/__tests__/pdfViewerPanes.test.tsx`（1,278L → <= 800L/file）**：
   - 先执行纯 `git mv` 迁入核心切片以保留历史（超过 1,000 行）。
   - 将庞大的 `pdfjs-dist` mock、`PdfJsSurface` / canvas / `PDFFindController` 伪造对象及 Store test harness 抽离到 `src/components/__tests__/helpers/pdfViewerMocks.ts`（或 `.tsx`）。
   - 将 11 个测试拆分为 2–3 个专注测试文件（如 `pdfJsSurfaceAndFind.test.tsx`、`pdfAndDocxPreviewPanes.test.tsx` 等），每份均保留顶部 `// @vitest-environment happy-dom` 并控制体量 `<= 800`L。
   - 注意同步处理 Vitest `vi.mock(...)` hoisting 约束：模块顶层 `vi.mock()` 调用必须留在测试文件自身或采用安全工厂函数导出，确保 mock 行为 100% 等价。
2. **`tests/contracts/agentProtocolAndTools.test.ts`（835L → <= 800L/file）**：
   - 将共享 JSONL / 工具 schema 校验夹具抽离至 `tests/setup/`（或拆分协议契约与工具执行/Linter 契约），把 7 个契约测试拆为 2 份清晰的契约文件（如保留 `agentProtocolAndTools.test.ts` 测工具定义/注册表绑定，拆出 `agentRpcProtocol.test.ts` 测 RPC 帧与协议解析），每份 `<= 800`L。
3. **`docs/guides/DEVELOPMENT_AND_TESTING.md` 与 `docs/guides/EXTENDING_ONEDOC.md`**：
   - 同步更新 §3.2 矩阵表与扩展指南中受影响的文件路径链接（保持 `INV-4` 零断链）。

---

## 3. 详细技术规格

1. **Vitest 环境与类型检查完整覆盖**：
   - 所有拆分后的 `src/components/__tests__/*.test.tsx`、`src/components/__tests__/helpers/*` 与 `tests/contracts/*.test.ts` 均须通过 `npm run typecheck:fe`（`tsc --noEmit` 严格模式，`noUnusedLocals` / `noUnusedParameters` 零报错）。
2. **1:1 测试用例数与断言保真**：
   - `npm run test:fe` 在当前基线下的 Vitest 测试文件数虽增加，但总用例数（`Tests passed`）必须与拆分前 1:1 相等，严禁删改任何断言。
3. **Zero Cycle 保证**：
   - 确认 `npm run check:cycles` 继续跳过 `__tests__/` 及其下属 `helpers/`。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：禁止改动任何组件生产逻辑、样式类名或 `agent-sidecar/src/protocol/*` 定义。
- `pdfViewerPanes.test.tsx` 必须通过两步 `git mv` 保留历史。

---

## 5. 验收标准与验证命令

- [x] `src/components/__tests__/`（含 `helpers/`）与 `tests/contracts/` 下全部文件均 `<= 800` 物理行。
- [x] `npm run typecheck:fe` 与 `npm run test:fe` 全绿（用例数 1:1 守恒，含 `testLayout.test.ts` 绿灯）。
- [x] **Tier 0** 全量门禁 `npm run verify` 退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (c883342)`
- **Claimed At**：`2026-12-06T10:42:54+08:00`
- **Branch / Base SHA / Worktree**：`main` (`c883342` via `b122316` from `3b28c24`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T06` 已落地 `main`，继续落地 `T04` / `T05` / `T07` / `T08`。
- **Decisions**：抽离 `src/components/__tests__/helpers/pdfViewerMocks.ts`（299L）与 `tests/setup/agentBridgeMock.ts`（206L），保留 `vi.mock` 顶层提升与 `happy-dom` 指令，拆分后 40 文件 / 250 测试 1:1 守恒。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t06-split-fe-vitest` 完成两步 `git mv` 拆分并经独立审查后合入 `main`（`b122316` 纯移动 + `c883342 [refactor] split pdfViewerPanes and agentProtocolAndTools Vitest suites`）。`npm run verify` 全绿（Vitest 40 文件 / 250 用例 1:1 守恒、`testLayout.test.ts` 6/6、`check:cycles` 185 模块 0 环/0 违规、`check:docs` `INV-1`–`INV-8` 全通）。

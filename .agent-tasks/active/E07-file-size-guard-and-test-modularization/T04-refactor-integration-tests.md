# E07-T04：拆分跨子系统集成测试（`agent-engine-sidecar` & `workspace-sync`）

- **子任务 ID**：`E07-T04`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E07-T01`
- **预估体量**：~7,008 行测试代码拆分（3,848L + 3,160L）

---

## 1. 目标与背景

`tests/integration/` 下的两个跨子系统集成测试是目前全仓最大的巨无霸文件：`agent-engine-sidecar.test.mjs`（3,848L，18 个测试，约 297L 共享 Harness）与 `workspace-sync.test.mjs`（3,160L，35 个测试，约 384L 共享 Harness）。本任务借助 `T01` 确立的 `tests/integration/helpers/` 约定，抽离公共 Harness 并按测试领域将它们拆分为多份专注集成套件（每份 `<= 800` 行）。

---

## 2. 涉及文件与符号

1. **`tests/integration/agent-engine-sidecar.test.mjs`（3,848L → 多份 `<= 800`L 文件）**：
   - 先通过纯 `git mv` 迁移原文件至核心分片或主 Harness（保留 `> 1,000`L 文件 `git log --follow` 历史），再提交拆分。
   - 公共测试脚手架、Mock Sidecar/Store 工厂与事件断言辅助抽离至 `tests/integration/helpers/agentEngineHarness.mjs`（若 >600L 可细分为 `agentEngineMocks.mjs` 等，均 `<= 800`L）。
   - 18 个集成测试按功能域拆分为约 6–7 个 `tests/integration/agent-engine-*.test.mjs` 文件（如握手/会话切换、工具回调与超时、实例栅栏与流中断、文件编辑/并发竞争、上下文压缩等），每份目标 300–650 行、硬上限 `<= 800` 行。
2. **`tests/integration/workspace-sync.test.mjs`（3,160L → 多份 `<= 800`L 文件）**：
   - 同样先执行纯 `git mv` 保历史，再拆解。
   - 公共工作区临时目录构造、TS 原生模块加载钩子（`module.registerHooks`）、文件监听状态机夹具抽离至 `tests/integration/helpers/workspaceSyncHarness.mjs`。
   - 35 个集成测试按领域拆分为约 5–6 个 `tests/integration/workspace-sync-*.test.mjs` 文件（如初始扫描与过滤规则、外部增删改事件聚合、保存/切换竞态、当前打开文件外部删除、崩溃恢复协同等），每份 `<= 800` 行。
3. **`docs/guides/DEVELOPMENT_AND_TESTING.md`**：
   - 更新 §1.1（若提及 `workspace-sync.test.mjs` 文件名）与 §3.2 矩阵表中的跨子系统集成测试文件链接，确保 `INV-4` 零断链。

---

## 3. 详细技术规格

1. **严格 1:1 测试守恒**：
   - 拆分前后在当前基线运行 `npm run test:integration` 的总用例数（`tests` / `suites`）必须完全一致，**严禁删减、跳过或改弱任何断言**。
2. **`node:test` 全局匹配与并发隔离**：
   - `package.json` 的 `test:integration` 通过 `node --test "tests/integration/**/*.test.mjs"` 自动发现所有测试文件；切分后各文件必须使用独立临时目录（`fs.mkdtempSync`）与互不干扰的全局钩子清理（`afterEach` / `t.after`），防止并发执行互相污染。
3. **Helper 命名与隔离**：
   - 所有辅助文件放在 `tests/integration/helpers/*.mjs`，不得出现 `*.test.*` 或 `*.spec.*`。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：不得改变生产代码（`src/`、`agent-sidecar/src/`、`src-tauri/`）或测试断言语义。
- 必须严格执行两步 `git mv` 保护超过 1,000 行文件的 Git 追溯历史。

---

## 5. 验收标准与验证命令

- [ ] `tests/integration/` 与 `tests/integration/helpers/` 下所有 `.mjs` 文件均 `<= 800` 物理行。
- [ ] `npm run test:integration` 全部通过且总通过测试数与拆分前基线 1:1 相等。
- [ ] **Tier 0** 全量门禁 `npm run verify`（含 `testLayout.test.ts` 与 `INV-4`）退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`-`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`-`
- **Blocker**：`-`
- **Next First Action**：`E07-T01` 落地后，从 `main` 切出 `task/E07-T04-split-integration-tests`，记录 `npm run test:integration` 基线用例数，先执行 `git mv` 再拆分两套集成测试。
- **Decisions**：将约 300–385L 的公共夹具沉淀至 `tests/integration/helpers/`，各用例按专题拆分为多个独立 `node:test` 文件。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。

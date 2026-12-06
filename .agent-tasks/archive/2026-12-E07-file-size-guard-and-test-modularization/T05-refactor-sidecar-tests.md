# E07-T05：拆分纯 Sidecar 测试（`credential-store` / `auth-channels` / `rpc-smoke`）

- **子任务 ID**：`E07-T05`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E07-T01`
- **预估体量**：~4,266 行纯 Sidecar 测试拆解（1,881L + 1,469L + 916L）

---

## 1. 目标与背景

`agent-sidecar/test/` 下有 3 个文件超过 800 物理行：`integration/credential-store.test.mjs`（1,881L，15 个测试）、`integration/auth-channels.test.mjs`（1,469L，9 个测试）与 `smoke/rpc-smoke.mjs`（916L）。本任务将其共享测试工具沉淀到 `T01` 规范的 `agent-sidecar/test/helpers/`，并按测试专题拆分为多个 `<= 800` 行的高内聚测试文件。

---

## 2. 涉及文件与符号

1. **`agent-sidecar/test/integration/credential-store.test.mjs`（1,881L → <= 800L/file）**：
   - 先执行纯 `git mv` 保留历史。
   - 将凭据存储临时目录、`auth.json` 读写辅助、文件锁竞争与假 clock/provider stub 抽离到 `agent-sidecar/test/helpers/credentialStoreHelper.mjs`。
   - 15 个测试按主题拆为 3–4 个 `credential-store-*.test.mjs`（如读写与加密脱敏、并发锁安全、错误恢复与迁移边界），每份 `<= 800`L。
2. **`agent-sidecar/test/integration/auth-channels.test.mjs`（1,469L → <= 800L/file）**：
   - 先执行纯 `git mv` 保留历史。
   - 将三通道鉴权桩、环境变量隔离与 HTTP/OAuth 模拟辅助抽离到 `agent-sidecar/test/helpers/authChannelsHelper.mjs`。
   - 9 个测试拆为 2–3 个 `auth-channels-*.test.mjs`（如 OAuth 与刷新、API Key 与环境变量优先序、Custom Endpoint 与错误回落），每份 `<= 800`L。
3. **`agent-sidecar/test/smoke/rpc-smoke.mjs`（916L → <= 800L）**：
   - 将 JSONL 子进程启动、请求/响应帧收发、超时等待与假工具回调服务端抽离到 `agent-sidecar/test/helpers/rpcSmokeHarness.mjs`。
   - 保留 `agent-sidecar/test/smoke/rpc-smoke.mjs`（缩减至 `<= 600`L）作为 `agent-sidecar/package.json` 调用的唯一 CLI 冒烟入口。
4. **`docs/guides/DEVELOPMENT_AND_TESTING.md`**：
   - 同步更新 §3.3 Sidecar 集成测试文件列表与相对链接。

---

## 3. 详细技术规格

1. **严守纯 Sidecar 隔离边界**：
   - `agent-sidecar/test/` 下所有文件（包括新抽离的 `helpers/*.mjs`）**严禁导入前端 `src/` 路径或 `"esbuild"`**，确保 `tests/contracts/testLayout.test.ts` 隔离校验零报错。
2. **1:1 测试与冒烟覆盖守恒**：
   - `npm run test:sidecar` 仍通过 `agent-sidecar/package.json` 的 glob 自动发现运行全部 `unit` / `integration` 测试与 `smoke/rpc-smoke.mjs`，总测试数与冒烟检查步骤须保持 1:1 一致，严禁删除或放宽任何断言。
3. **无并发临时目录冲突**：
   - 每个拆分后的 `integration/*.test.mjs` 独立创建与销毁临时 `PI_CODING_AGENT_DIR`，避免 `node --test` 并行运行时文件锁或 `auth.json` 互相覆盖。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：不修改 `agent-sidecar/src/` 生产代码，不修改 `agent-sidecar/package.json` 依赖或入口脚本名。
- 超过 1,000 行的两套集成测试必须走两步 `git mv`。

---

## 5. 验收标准与验证命令

- [x] `agent-sidecar/test/` 及其 `helpers/` 下所有 `.mjs` 文件均 `<= 800` 物理行。
- [x] `npm run test:sidecar` 全部通过（且单测/集成用例数与拆分前基线 1:1 相等，`rpc-smoke.mjs` 全步骤 PASS）。
- [x] **Tier 0** 全量门禁 `npm run verify`（含 `testLayout.test.ts` 与 `INV-4`）退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (455910d)`
- **Claimed At**：`2026-12-06T10:42:54+08:00`
- **Branch / Base SHA / Worktree**：`main` (`455910d` via `f172e35` from `063ce3c`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T05` 已落地 `main`，继续落地 `E07-T07` 与 `E07-T08`。
- **Decisions**：抽离 `agent-sidecar/test/helpers/{credentialStoreHelper,authChannelsHelper,rpcSmokeHarness}.mjs`（357L/240L/379L），`credential-store` 拆为 4 份（15 测试）、`auth-channels` 拆为 3 份（9 测试）、`rpc-smoke.mjs` 精简至 556L，严守零 `src/`/`esbuild` 隔离。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t05-split-sidecar-tests` 完成两步 `git mv` 拆分并经独立审查后合入 `main`（`f172e35` 纯移动 + `455910d [refactor] split Sidecar integration and smoke tests with shared helpers`）。主工作区全栈 `npm run verify` 全绿（`test:sidecar` 33 用例 + `rpc-smoke.mjs` 1:1 守恒、`testLayout.test.ts` 6/6、`test:fe` 40/250、`test:integration` 53/53、`cargo test` 144 + 16、`check:docs` `INV-1`–`INV-8` 8/8 PASS）。

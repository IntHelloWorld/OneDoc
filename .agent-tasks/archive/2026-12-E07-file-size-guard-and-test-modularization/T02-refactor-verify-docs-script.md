# E07-T02：拆分 `scripts/verify-docs.mjs` 为薄入口与分域校验子模块

- **子任务 ID**：`E07-T02`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：无
- **预估体量**：~2,285 行重组拆分（纯结构拆解，总代码量基本持平）

---

## 1. 目标与背景

`scripts/verify-docs.mjs` 目前长达 **2,285 物理行**，将仓库扫描、Markdown 解析、Rust/TS/Sidecar 跨界契约抽取（`INV-1`–`INV-3`）、文档链接与英文校验（`INV-4`/`5`/`7`）、架构总览校验（`INV-6`）、任务工作区校验（`INV-8`）及 CLI 调度全部堆叠在单文件中。本任务将其拆分为薄入口 `scripts/verify-docs.mjs` 与 `scripts/verify-docs/` 下的高内聚子模块，确保所有文件严格 `<= 800` 行。

---

## 2. 涉及文件与符号

- `scripts/verify-docs.mjs`（2,285L → 薄入口 + 公共导出聚合，target ~200–350L；**必须先执行纯 `git mv` 保留核心逻辑与历史**或将核心抽取到 `scripts/verify-docs/` 后保留入口，遵循 `AGENTS.md` 超过 1,000 行两步 `git mv` 规范）：
  - 先通过纯 `git mv scripts/verify-docs.mjs scripts/verify-docs/runner.mjs`（或把最大块迁出）再补回薄入口 `scripts/verify-docs.mjs`，确保 `git log --follow` 不断裂。
- `scripts/verify-docs/`（新建子模块目录，每个文件目标 200–550 行，硬上限 `<= 800` 行）：
  - `fsAndMarkdown.mjs`：文件系统遍历（`SKIP_WALK_DIRS`）、UTF-8/LF 读取、Markdown 表格/标题/链接/围栏代码块解析、`AUTO-GEN` 标记读写辅助。
  - `contractsInv.mjs`：`INV-1`（Rust `generate_handler!` vs `IPC_AND_SIDECAR_RPC.md`）、`INV-2`（`toolSchemas.ts` vs `AGENT_TOOLS_AND_LINTER.md`）、`INV-3`（TS/Rust `DocBlock` vs `OD_FORMAT_AND_ODXML.md`）。
  - `markdownInv.mjs`：`INV-4`（相对链接与隔离路径校验）、`INV-5`（过时事实防线）、`INV-7`（英文文档与内联代码 CJK 校验）。
  - `overviewInv.mjs`：`INV-6`（18 Rust 模块与 10 `localStorage` 键核对）。
  - `taskWorkspaceInv.mjs`：`INV-8`（`.agent-tasks/` 单表状态、文件双射、依赖闭合、非 `main` 分支禁改与 SHA 祖先验证）。
- `tests/scripts/verify-docs.test.ts`：仅允许调整模块内部导入路径（若有测试直接导入原内部函数，优先继续从 `scripts/verify-docs.mjs` 导出所有现有公开导出，做到 `verify-docs.test.ts` **零修改**）。

---

## 3. 详细技术规格

1. **保持 CLI 行为与导出 100% 等价**：
   - `node scripts/verify-docs.mjs` 与 `node scripts/verify-docs.mjs --write` 的 CLI 参数解析、stdout 逐行格式、耗时输出及退出码完全不变。
   - 检查 `tests/scripts/verify-docs.test.ts` 导入的所有符号名并原样在 `scripts/verify-docs.mjs` 中保持完整可用，严禁修改任何测试用例逻辑或断言。
2. **无环依赖与零第三方依赖**：
   - 所有子模块保持纯 Node.js 内置模块（`node:fs`、`node:path`、`node:child_process`、`node:url`），单向分层依赖 `scripts/verify-docs.mjs` → `*Inv.mjs` → `fsAndMarkdown.mjs`，杜绝子模块间循环引用。
3. **文件编码与行数**：
   - 全部新建 `.mjs` 文件使用 UTF-8 无 BOM 与 `LF` 换行，每个文件不超过 **800 物理行**（理想 200–550 行，避免 `<80` 行过碎文件）。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：不得改变 `INV-1`–`INV-8` 的任何判定规则、正则边界或错误文案。
- 不得修改 `tests/scripts/verify-docs.test.ts` 的任何断言内容。
- 确保 `scripts/verify-docs.mjs` 仍位于原路径，保证全仓所有文档链接与 `package.json` 无需变更且 `INV-4` 零断链。

---

## 5. 验收标准与验证命令

- [x] `scripts/verify-docs.mjs` 与 `scripts/verify-docs/*.mjs` 全部 `<= 800` 物理行，完成两步 `git mv` 历史保留。
- [x] `npm run check:docs` 与 `npm run test:fe`（含 `tests/scripts/verify-docs.test.ts`）零回归通过。
- [x] **Tier 0** 全量门禁 `npm run verify` 退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (60f93a9)`
- **Claimed At**：`2026-12-06T10:25:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (`60f93a9` via `c786ea1` from `078018a`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T02` 已落地 `main`，继续推进其余重构子任务。
- **Decisions**：保留 `scripts/verify-docs.mjs`（196L）作为薄 CLI 入口与全部 23 个公开导出聚合层，将 `INV-1..8` 拆入 `scripts/verify-docs/`（`fsAndMarkdown.mjs` 461L、`contractsInv.mjs` 654L、`markdownInv.mjs` 402L、`overviewInv.mjs` 105L、`taskWorkspaceInv.mjs` 586L）。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t02-split-verify-docs` 完成两步 `git mv` 拆分并经独立审查后合入 `main`（`c786ea1` 纯移动 + `60f93a9 [refactor] split verify-docs into domain invariant modules`）。`npm run verify` 全绿（Vitest 37 文件 / 250 用例、`verify-docs.test.ts` 13/13、`check:docs` `INV-1`–`INV-8` 8/8 PASS）。

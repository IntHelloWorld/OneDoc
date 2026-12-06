# E07-T09：落地全仓 800 行硬上限门禁脚本（`check:file-size`）、单测与 SSOT 文档收口

- **子任务 ID**：`E07-T09`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[chore]`
- **前置依赖**：`E07-T02`, `E07-T03`, `E07-T04`, `E07-T05`, `E07-T06`, `E07-T07`, `E07-T08`
- **预估体量**：~350–500 行门禁脚本、单元测试、配置接入与文档同步

---

## 1. 目标与背景

当 `T02`–`T08` 把全仓 19 个历史超标文件全部拆分清零后，本任务作为 `E07` 的最终锁扣，实现零依赖程序化门禁 `scripts/check-file-size.mjs`，在 `package.json` 注册 `npm run check:file-size` 并接入 `npm run verify:fe`（进而接入 `npm run verify`），配套 Vitest 单元测试并同步更新全部工程规约文档，永久杜绝新文件或旧文件再次膨胀突破 800 行红线。

---

## 2. 涉及文件与符号

- `scripts/check-file-size.mjs`（新建，零依赖 Node.js ESM，UTF-8 LF，自身 `<= 400`L）：
  - **扫描范围**：全仓所有 `.ts`、`.tsx`、`.mts`、`.cts`、`.js`、`.jsx`、`.mjs`、`.cjs`、`.rs`、`.css` 源文件与测试文件。
  - **忽略目录**：`node_modules`、`target`、`dist`、`.git`、`.agent-acceptance`、`.agent-tasks`、`coverage`、`build`、`.stitch`、`src-tauri/tests/fixtures`。
  - **物理行数统计**：与编辑器行号口径一致：`text.length === 0 ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length`。
  - **硬上限与受控豁免表**：
    - 导出 `DEFAULT_MAX_LINES = 800`。
    - 导出受控 `ALLOWLIST`（仅允许 `category: "declarative-data-table"` 实名豁免，强制记录 `maxLines` 与 `reason`）：初始仅允许 `src/presets/stylePresets.ts`（`maxLines: 900`，`category: "declarative-data-table"`，附 `AGENTS.md` 原生预设数据表整表保留理由）。
    - **豁免自检（防滥用与防陈旧）**：遍历 `ALLOWLIST` 时若发现：目标文件已不存在、目标文件为测试路径、目标文件实际行数已降至 `<= DEFAULT_MAX_LINES`（陈旧豁免必须清理），或超过自身 `maxLines`，一律直接判定门禁失败并报错退出。
  - **CLI 与可测导出**：支持 `--top [N]` 打印体量排行；默认通过时输出简洁摘要并退出 `0`；违规时逐条打印文件路径、当前行数与对应上限并退出 `1`。导出核心检查函数（支持传入临时 `rootDir` / `allowlist`）供单测覆盖。
- `tests/scripts/check-file-size.test.ts`（新建 Vitest 单测）：
  - 覆盖：空文件与末尾换行计行准确度、默认 800 行通过/超限拦截、忽略目录隔离、白名单生效/超上限拦截/测试文件禁止白名单/陈旧白名单报错/缺失文件报错，以及对真实仓库配置的基本健全性断言。
- `package.json`：
  - 新增脚本 `"check:file-size": "node scripts/check-file-size.mjs"`。
  - 将 `npm run check:file-size` 接入 `"verify:fe"`（位于 `npm run check:cycles` 之后、`vite build` 之前），从而自动覆盖 `verify:fe` 与 `verify`。
- 文档同步：
  - `AGENTS.md`：更新 Module Sizing（保留 `150–480` 行软目标 / 避免 `<80` 行碎片，明确 **800 物理行程序化硬上限**与纯声明式数据表实名豁免规则）及 Local Verification Gates 命令表（新增 `npm run check:file-size`）。
  - `docs/guides/DEVELOPMENT_AND_TESTING.md`：更新 §2 Authoritative Local Verification Gates 表（补充 `npm run check:file-size` 与 `verify:fe` 链路说明）及 §3.2 Repo scripts 测试行（补充 `check-file-size.test.ts` 链接）。
  - `docs/architecture/OVERVIEW.md`：若存在本地校验门清单引用，同步纳入 `check:file-size`。

---

## 3. 详细技术规格

1. **零误报且零外部依赖**：
   - 只使用 `node:fs`、`node:path`、`node:url`，与 `scripts/check-cycles.mjs` 风格一致，执行耗时应在 `<200ms`。
2. **禁止放水测试文件或普通业务代码**：
   - `ALLOWLIST` 校验函数在代码层面强制拒绝任何匹配测试路径模式（`__tests__/`, `.test.`, `.spec.`, `tests/`, `agent-sidecar/test/`, `src-tauri/tests/`, `tests.rs`, `_tests.rs`）的条目。
3. **跨平台路径归一化**：
   - 所有目录与白名单路径一律使用 POSIX 正斜杠相对路径比较，确保 Windows 与 POSIX 表现完全一致。

---

## 4. 红线与同步要求

- 本任务必须等待 `T02`–`T08` 全部合入 `main` 后再执行或合入，确保接通门禁的提交在全仓立即 100% 绿灯。
- 所有新增/修改文档保持英文正文与 UTF-8 `LF` 换行，确保 `npm run check:docs`（`INV-1`–`INV-8`）无错误。

---

## 5. 验收标准与验证命令

- [x] `node scripts/check-file-size.mjs` 与 `node scripts/check-file-size.mjs --top 20` 正常执行并报 `0 violations`（仅 `src/presets/stylePresets.ts` 处于受控豁免清单）。
- [x] `tests/scripts/check-file-size.test.ts` 全部测试用例 PASS。
- [x] **Tier 0** 全量门禁 `npm run verify`（含 `check:file-size`、`test:fe`、`test:sidecar`、`test:integration`、`check:cycles`、`vite build`、`test:rust`、`check:rust`、`check:docs`）全部退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (16db2f8)`
- **Claimed At**：`2026-12-06T11:08:42+08:00`
- **Branch / Base SHA / Worktree**：`main` (`16db2f8` from `821f5d0`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`node scripts/check-file-size.mjs --top 20` + `npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T01`–`E07-T09` 已全部落地 `main`，可执行 `E07` 归档。
- **Decisions**：`scripts/check-file-size.mjs`（388L）纳入 `npm run verify:fe`，以 `800` 物理行为全仓硬上限，仅豁免声明式数据表 `src/presets/stylePresets.ts`（`815/900`）并内置陈旧/测试路径反腐自检；`--top 20` 前五为 `stylePresets.ts` (815L)、`check-cycles.mjs` (795L)、`sectionFlow.ts` (779L)、`useAppStore.characterization.test.ts` (763L)、`workbenchComponents.test.tsx` (741L)。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t09-file-size-gate` 完成门禁脚本、单测与文档同步并经独立审查后合入 `main`（`16db2f8 [chore] enforce 800-line file size gate and sync docs`）。主工作区 `node scripts/check-file-size.mjs --top 20`（475 个扫描文件，`allowlisted: 1 (src/presets/stylePresets.ts: 815/900)`，`violations: 0`）与全栈 `npm run verify` 全绿（Vitest 41 文件 / 258 用例、`check-file-size.test.ts` 8/8、`test:sidecar` 33 + RPC smoke、`test:integration` 53、`check:cycles` 188 模块 0 环/0 违规、`cargo test` 144 单元 + 16 集成、`clippy` 0 警告、`check:docs` `INV-1`–`INV-8` 8/8 PASS）。

# E07-T03：拆分超标生产逻辑模块（`providerUtils.ts` / `converter.ts` / `engines.rs`）

- **子任务 ID**：`E07-T03`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：无
- **预估体量**：~2,637 行重组拆分（纯模块内聚拆分）

---

## 1. 目标与背景

全仓生产代码中仅有 4 个文件超过 800 物理行，除纯声明式数据表 `src/presets/stylePresets.ts`（815L，按架构规则保留完整）外，其余 3 个均为偏重的逻辑模块：`src/lib/providerUtils.ts`（922L）、`src/lib/odxml/converter.ts`（854L）与 `src-tauri/src/pdf_exporter/engines.rs`（861L）。本任务将这 3 个生产逻辑模块按职责拆分至 `<= 800` 行，同时保持对外公共 API、跨界不变量与 DAG 约束完全不变。

---

## 2. 涉及文件与符号

1. **`src/lib/providerUtils.ts`（922L → <= 800L）**：
   - 保留 `src/lib/providerUtils.ts` 作为 `localStorage` 读写、自定义端点草稿清理与公开聚合入口（确保 `scripts/check-cycles.mjs` 中 `NON_PURE_LIB_EXACT` 以及 `OVERVIEW.md` / `IPC_AND_SIDECAR_RPC.md` / `FRONTEND_AND_STATE.md` 中的链接无需变动）。
   - 将纯协议常量、URL/配置校验、旧配置迁移与模型目录解析等纯函数抽离至**同级纯模块**（例如 `src/lib/providerCatalog.ts`、`src/lib/providerValidation.ts`），注意**不要创建 `src/lib/provider/` 子目录**（否则会触发 `testLayout.test.ts` 对 `src/lib/__tests__/providerUtils.test.ts` 的子系统目录校验，除非同步迁入子系统测试），且确保抽离出的纯模块不访问 `localStorage` 或 `tauri` 以符合 `check:cycles` 的 `PureLib` 规则。
   - 若外部已有引用从 `providerUtils.ts` 导入这些工具，优先调整调用方直接导入，或仅保留真实被消费的公共导出（严禁引入死 re-export 过渡壳）。
2. **`src/lib/odxml/converter.ts`（854L → <= 800L）**：
   - 将内联 run 解析、块级元素/表格列表转换或文档根节点规范化等正交阶段抽离至 `src/lib/odxml/` 同目录新模块（如 `inlineRuns.ts` / `blockConverters.ts`），保持 `converter.ts` 公共导出签名及 `src/lib/odxml/` 无环依赖不变。
   - 验证全部 16 个 Profile-less ODXML Golden fixtures 与 Rust 字节级完全一致。
3. **`src-tauri/src/pdf_exporter/engines.rs`（861L → <= 800L）**：
   - 将 Windows 注册表与 Word COM 探测/执行、LibreOffice 导出、Headless Browser 导出及子进程超时等待辅助拆分为 `src-tauri/src/pdf_exporter/` 下的高内聚兄弟子模块（例如 `word_com.rs`、`external_engines.rs` 或按引擎独立成文件），保持 `engines.rs` 作为引擎调度入口与 `mod.rs` 声明清晰。
   - 保留 `pdf_exporter/tests.rs` 当前引用的所有 `pub(super)` 测试辅助符号可见（确保后续 `T08` 拆分 Rust 测试之前无需修改 `tests.rs` 断言或额外扩大 `pub(crate)`）。

---

## 3. 详细技术规格

1. **严守前后两端 DAG 与纯度规则**：
   - 前端 `npm run check:cycles` 必须保持 `0 cycles / 0 violations`；`src/lib/odxml/*` 不得引用 Store、IPC 或 `localStorage`；`src/lib/provider*.ts` 新建纯模块不得触发 `pure-lib-no-tauri` 或 `localStorage` 违规。
   - Rust 5 层 DAG 严格向下，`pdf_exporter`（L3）不得引入逆向依赖。
2. **严守体量规范**：
   - 所有拆后生产文件均须 `<= 800` 物理行（目标 150–480 行），避免过度切碎为 `<80` 行的微文件。
3. **零行为改变与零测试削弱**：
   - 严禁改动任何现有测试断言、URL 校验规则、Word COM / LibreOffice 超时逻辑或 ODXML 转换结果。

---

## 4. 红线与同步要求

- **严禁拆分 `src/presets/stylePresets.ts`**：保持 4 套内置样式预设数据表完整无拆。
- 若新增了需要登记于 `docs/architecture/OVERVIEW.md`（§3 模块列表）或 `docs/specs/OD_FORMAT_AND_ODXML.md` 的公开模块路径，须按 `AGENTS.md` Code-to-Doc 表同步更新文档。

---

## 5. 验收标准与验证命令

- [x] `src/lib/providerUtils.ts`、`src/lib/odxml/converter.ts`、`src-tauri/src/pdf_exporter/engines.rs` 及所有新建兄弟模块均 `<= 800` 物理行。
- [x] `npm run check:cycles` 报告 `0 cycles / 0 violations`，`tests/contracts/odxmlFixtures.golden.test.ts` 与 `cargo test` 全部 PASS。
- [x] **Tier 0** 全量门禁 `npm run verify`（含 `cargo clippy --all-targets -- -D warnings`）退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (2dbe6d3)`
- **Claimed At**：`2026-12-06T10:25:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (`2dbe6d3` from `0e1b27b`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T03` 已落地 `main`，下游 `E07-T08` 依赖已解除。
- **Decisions**：`providerUtils.ts`（373L）保留 `localStorage` 入口并拆出同级纯模块 `providerValidation.ts`（344L）与 `providerCatalog.ts`（251L）；`odxml/converter.ts`（474L）拆出 `blockConverters.ts`（440L）；`pdf_exporter/engines.rs`（150L）拆出 `word_com.rs`（384L）、`external_engines.rs`（280L）与 `process_utils.rs`（98L）并保留 `pub(super)` 测试契约。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t03-split-oversized-prod` 完成 3 个生产逻辑模块拆解并经独立审查后合入 `main`（`2dbe6d3 [refactor] split oversized providerUtils, odxml converter, and pdf_exporter engines`）。`npm run verify` 全绿（Vitest 37 文件 / 250 用例、`check:cycles` 188 模块 0 环/0 违规、`cargo test` 144 单元 + 16 集成、`clippy` 0 警告、`check:docs` `INV-1`–`INV-8` 全通）。

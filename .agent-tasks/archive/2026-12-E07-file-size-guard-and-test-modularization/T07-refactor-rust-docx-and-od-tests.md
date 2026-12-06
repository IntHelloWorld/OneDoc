# E07-T07：拆分 Rust 文档核心白盒单元测试（`docx_inspector` / `docx_compiler` / `od_format` / `docx_patcher`）

- **子任务 ID**：`E07-T07`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E07-T01`
- **预估体量**：~6,294 行 Rust 单元测试模块升级（2,174L + 1,699L + 1,401L + 1,020L）

---

## 1. 目标与背景

Rust 文档核心层有 4 个 co-located `tests.rs` 文件已突破 1,000 物理行：`docx_inspector/tests.rs`（2,174L，15 tests）、`docx_compiler/tests.rs`（1,699L，18 tests）、`od_format/tests.rs`（1,401L，13 tests）与 `docx_patcher/tests.rs`（1,020L，9 tests）。本任务按照 `T01` 确立的 Rust 目录模块规范，将这 4 个模块升级为 `tests/{mod.rs, helpers.rs, <topic>_tests.rs}` 结构，全部收口至 `<= 800` 行。

---

## 2. 涉及文件与符号

对以下 4 个 Rust 模块逐一执行升级（每个均 `> 1,000`L，**均须先用纯 `git mv <mod>/tests.rs <mod>/tests/mod.rs` 提交以保留 `git log --follow` 历史**，随后再切分出 `helpers.rs` 与主题测试子文件）：

1. **`src-tauri/src/docx_inspector/tests/`（原 2,174L，15 tests）**：
   - `mod.rs` + `helpers.rs`（构建合成 `.docx`/`.dotx` 夹具）+ 按主题拆为 3–4 个 `*_tests.rs`（如样式聚类、表格与编号推断、`.dotx` 骨架与插槽识别等），每个文件 `<= 800`L。
2. **`src-tauri/src/docx_compiler/tests/`（原 1,699L，18 tests）**：
   - `mod.rs` + `helpers.rs` + 按主题拆为 2–3 个 `*_tests.rs`（如基础 OOXML 生成与元素顺序、媒体/表格/脚注与编号、NativeShell 与字段注入等），每个文件 `<= 800`L。
3. **`src-tauri/src/od_format/tests/`（原 1,401L，13 tests）**：
   - `mod.rs` + `helpers.rs` + 按主题拆为 2–3 个 `*_tests.rs`（如 ODXML 解析/规范化、ZIP 容器安全限额与资产打包、`template.dotx` 与样式哈希等），每个文件 `<= 800`L。
4. **`src-tauri/src/docx_patcher/tests/`（原 1,020L，9 tests）**：
   - `mod.rs` + `helpers.rs` + 拆为 2 个 `*_tests.rs`（如通用 patch 与修订红线 ledger），每个文件 `<= 800`L。
5. **`docs/guides/DEVELOPMENT_AND_TESTING.md`**：
   - 若 §3.4 列举了上述 `tests.rs` 路径（如 `od_format/tests.rs`、`docx_compiler/tests.rs`），同步调整示例描述以精确反映其目录模块形式。

---

## 3. 详细技术规格

1. **零可见性扩张（严禁扩大 `pub(crate)`）**：
   - 各 `<mod>/mod.rs` 保持唯一的 `#[cfg(test)] mod tests;` 不变。
   - 在 `<mod>/tests/mod.rs` 中声明 `mod helpers;` 与 `mod *_tests;`，并在每个子文件顶部使用 `use super::super::*;`（以及 `use super::helpers::*;`）直接访问宿主模块私有结构与函数，**严禁为了拆分测试而将任何生产函数或结构体改为 `pub(crate)` 或 `pub`**。
2. **Rust 测试树与 1:1 守恒**：
   - `cargo test --manifest-path src-tauri/Cargo.toml` 跑出的单元测试总计数必须与拆分前基线严格 1:1 相等，不得删改或合并削弱任何测试断言。
3. **格式化与 Clippy 零警告**：
   - 全部 Rust 代码必须一次通过 `cargo fmt --check` 与 `cargo clippy --all-targets -- -D warnings`（特别注意避免 `dead_code` 警告——共享测试辅助函数放在 `tests/helpers.rs` 且均被 `*_tests.rs` 消费）。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：禁止修改任何生产业务逻辑（包括 `docx_compiler` `w:body` 输出顺序、`.od` ZIP 限额等跨界红线）。
- 4 个超过 1,000 行的 `tests.rs` 均须采用两步 `git mv` 拆分。

---

## 5. 验收标准与验证命令

- [x] 4 个模块的 `tests/` 目录下全部 `.rs` 文件均 `<= 800` 物理行。
- [x] 无任何新增 `pub(crate)`/`pub` 生产代码可见性改动，1:1 测试用例数完全一致。
- [x] **Tier 0** 全量门禁 `npm run verify`（含 `test:rust`、`check:rust` 与 `testLayout.test.ts`）退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (5152b75)`
- **Claimed At**：`2026-12-06T10:42:55+08:00`
- **Branch / Base SHA / Worktree**：`main` (`5152b75` via `a0c6007` from `ae6cec5`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）
- **Blocker**：无
- **Next First Action**：`E07-T07` 已落地 `main`，继续落地 `E07-T08`。
- **Decisions**：4 个模块均升级为 `tests/{mod.rs, helpers.rs, *_tests.rs}` 并以 `use super::super::*;` 访问宿主私有项（零 `pub(crate)` 扩张），单文件最大 662L，55 个单测 / 659 断言 1:1 守恒。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。
- `2026-12-06`：在 `task/e07-t07-split-rust-core-tests` 完成两步 `git mv` 升级并经独立审查后合入 `main`（`a0c6007` 纯移动 + `5152b75 [refactor] split oversized Rust doc-core tests into topic submodules`）。主工作区全栈 `npm run verify` 全绿（`cargo test` 144 单元 + 16 集成 1:1 守恒、`clippy` 0 警告、`testLayout.test.ts` 6/6、`check:docs` `INV-1`–`INV-8` 8/8 PASS）。

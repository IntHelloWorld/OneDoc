# E07-T08：拆分 Rust 渲染/导出单元测试与 Golden 集成套件

- **子任务 ID**：`E07-T08`
- **所属主任务**：[E07-file-size-guard-and-test-modularization](./EPIC.md)
- **PR 类型**：`[refactor]`
- **前置依赖**：`E07-T01`, `E07-T03`
- **预估体量**：~4,242 行 Rust 测试拆解（1,597L + 909L + 892L + 844L）

---

## 1. 目标与背景

Rust 侧除核心文档模块（由 `T07` 负责）外，还有 4 个测试文件超过 800 物理行：`src-tauri/src/render_service/tests.rs`（1,597L，11 tests）、`src-tauri/src/pdf_exporter/tests.rs`（909L，14 tests）、`src-tauri/tests/ipc_contract.rs`（892L，含约 535L 构造器）与 `src-tauri/tests/docx_inspector_golden.rs`（844L，4 tests）。本任务等 `T03`（`pdf_exporter/engines.rs` 拆分）与 `T01` 落地后，一并将这 4 套 Rust 测试拆解至 `<= 800` 行。

---

## 2. 涉及文件与符号

1. **`src-tauri/src/render_service/tests/`（原 `render_service/tests.rs` 1,597L，11 tests）**：
   - 先执行纯 `git mv src-tauri/src/render_service/tests.rs src-tauri/src/render_service/tests/mod.rs`（因 `> 1,000`L），随后抽离 244L+ 假 Worker/临时盘夹具至 `helpers.rs`，并将 11 个单测拆分为 2–3 个 `*_tests.rs`（每份 `<= 800`L）。
   - 注意同步核对与 `T03` 落地后的 `pdf_exporter` 符号引用（若存在跨模块引用）。
2. **`src-tauri/src/pdf_exporter/tests/`（原 `pdf_exporter/tests.rs` 909L，14 tests）**：
   - 升级为 `src-tauri/src/pdf_exporter/tests/{mod.rs, helpers.rs, *_tests.rs}`（根据 `T03` 拆出后的 `engines` / `html_renderer` 子模块结构按职责拆成 2 个 `*_tests.rs`），每份 `<= 800`L，零扩大 `pub(crate)`。
3. **`src-tauri/tests/ipc_contract.rs`（892L → <= 800L）**：
   - 将头部约 535 行合成 IPC DTO 构造与零 `null` / 往返断言辅助提取至 `src-tauri/tests/common/ipc_builders.rs`（通过 `common/mod.rs` 暴露），保留 `src-tauri/tests/ipc_contract.rs` 原文件名作为 G1 测试目标（缩减至 ~350–450L），确保现有全部规格文档链接零断链。
4. **`src-tauri/tests/docx_inspector_golden.rs`（844L → <= 800L）**：
   - 将合成 `.docx`/`.dotx` 构造器抽离至 `src-tauri/tests/common/docx_builders.rs`（或拆分长 Golden 场景至独立子模块/测试文件），保留 `src-tauri/tests/docx_inspector_golden.rs` 入口并将每个文件控制为 `<= 800`L（目标 250–550L）。
5. **`docs/guides/DEVELOPMENT_AND_TESTING.md`**：
   - 更新 §3.4 中 `pdf_exporter/tests.rs` 目录描述（及如有新增/调整的 `src-tauri/tests/` 文件列表），保持 `INV-4` 绿灯。

---

## 3. 详细技术规格

1. **严禁破坏 `src-tauri/tests/` 黑盒布局契约**：
   - `tests/contracts/testLayout.test.ts` 限制 `src-tauri/tests/` 根下只允许 `*.rs` 测试文件与 `common/`、`fixtures/` 两个子目录。共享构造器必须置于 `src-tauri/tests/common/` 并由 `common/mod.rs` 引入（注意若多个集成测试二进制只消费其中一部分 helper，应合理按模块组织或避免 `dead_code` clippy 警告，必要时拆分 `common/<helper>.rs` 仅由使用方 `mod` 引入或按 Rust 集成测试惯例处理并确保 `cargo clippy --all-targets -- -D warnings` 零警告）。
2. **零可见性扩张与 1:1 守恒**：
   - 单元测试维持 `use super::super::*;`，零新增 `pub(crate)`；总 Rust 单元与集成测试数量 1:1 不变。
3. **无临时文件泄漏与线程安全**：
   - 保持现有临时目录与并发状态隔离测试逻辑原样不变。

---

## 4. 红线与同步要求

- 纯 `[refactor]` PR：严禁改动生产引擎探测/COM/渲染队列逻辑，严禁修改任何 `fixtures/ipc/*.json` 或 Golden 期望值。
- `render_service/tests.rs` 必须走两步 `git mv`。

---

## 5. 验收标准与验证命令

- [ ] `render_service/tests/`、`pdf_exporter/tests/`、`src-tauri/tests/` 及 `common/` 下所有 `.rs` 文件均 `<= 800` 物理行。
- [ ] `cargo fmt --check` 与 `cargo clippy --all-targets -- -D warnings` 零警告，`cargo test` 用例数 1:1 守恒全通。
- [ ] **Tier 0** 全量门禁 `npm run verify` 退出码 `0`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`-`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`-`
- **Blocker**：`-`
- **Next First Action**：等待 `E07-T01` 与 `E07-T03` 落地 `main` 后，切出 `task/E07-T08-split-rust-render-golden`，记录 `cargo test` 基线，按两步 `git mv` 拆分 `render_service` 并重组其余 3 份测试。
- **Decisions**：`ipc_contract.rs` 与 `docx_inspector_golden.rs` 优先通过抽离 `src-tauri/tests/common/` 构造器瘦身以保留原入口路径和文档链接。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E07-file-size-guard-and-test-modularization` 展开）。

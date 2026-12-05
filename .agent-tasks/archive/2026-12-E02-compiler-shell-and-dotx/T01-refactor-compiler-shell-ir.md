# E02-T01：`[refactor]` 纯结构拆分 `docx_compiler` 为 `Shell IR` 三段管线

- **子任务 ID**：`E02-T01`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **PR 类型**：`[refactor]`（**严格纯结构重构：零行为变化、零 XML 输出变化、零 Golden 断言改动、不提前引入未使用新符号**）
- **前置依赖**：无
- **预估体量**：~380–550 行纯重构移动/抽象

---

## 1. 目标与背景

当前 `src-tauri/src/docx_compiler/` 把“语义正文发射”和“固定 6 部件模板壳子拼装”耦合在一起（`block_emitters.rs` 同时控制 `PackageManifest`、header/footer 生成与 `w:body` 顺序），导致无法在不破坏 G2/G4 Golden 契约的前提下接入原生 `.dotx` 母版与后续按块定位功能。
本任务仅做纯结构拆分，建立 `body_emitter + builtin_shell + assembler` 三段式骨架（`EmissionLedger` 与 `compile_docx_with_ledger` 延后至 `E02-T02` 与消费方一并引入，避免零消费死代码），并确保现网所有测试与 Golden 输出**逐字节不变**。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_compiler/`：
  - `mod.rs`：保持公开函数签名 `compile_docx_bytes_with_assets`、`compile_docx_bytes_with_assets_with_compression`、`compile_docx_to_file_with_assets`、`compile_docx_bytes`、`compile_docx_to_file` 不变，内部串联 `body_emitter` → `builtin_shell` → `assembler`。
  - `body_emitter.rs`（拆分自 `block_emitters.rs`）：发射 `BodyFragment`（顶层体元素序列、`sectPr` 配置、引用的图片、TOC/列表计数需求）。
  - `builtin_shell.rs`（收口自 `style_builder.rs`、`sections.rs`、`numbering_xml.rs` 的壳组装部分）：从 `StyleProfile` 合成 `ShellPackage`（`styles.xml`、`numbering.xml`、`settings.xml`、默认/首页/奇偶 `header/footer`、基础 `rels`/`[Content_Types].xml`）。
  - `assembler.rs`：将 `ShellPackage` + `BodyFragment` 组装为最终 `.docx` ZIP 字节流。
  - `tests.rs`：保留全部既有测试与 G2/G4 测试**零改动、零新增断言**直接通过（若需新增针对 4 套内置预设输出 SHA-256 的字节锁回归测试，应单独拆为前置 `[test]` PR 提交，保持本 `[refactor]` PR 绝对纯洁）。

---

## 3. 详细技术规格

1. **字节级保真策略**：
   - `BuiltinShell` + `assembler` 必须按**完全相同**的 XML 顺序、属性顺序、ZIP entry 顺序和默认属性输出，使 G2、G4 与 `docx_compiler/tests.rs` 无需修改任何一行断言即可通过。
2. **严格死代码控制**：
   - 本 PR 不提前引入 `EmissionLedger` 或 `compile_docx_with_ledger`（它们唯一消费方是 `E02-T02` 与 M2 `E03`，在 `E02-T02` 与消费端同 PR 引入）。
3. **代码组织规范**：模块尺寸控制在 150–480 行区间，遵循 `AGENTS.md` 纯重构规范。

---

## 4. 红线与同步要求

- **零行为变更红线**：绝不趁重构顺手修改 `settings.xml`、`docGrid`、`header` 属性值或任何预设文本（这些留给 `E02-T04`）；绝不编辑既有 Golden fixtures。
- **DAG 红线**：`docx_compiler` 保持 L2，零 `od_format` 依赖，零 `tauri` 依赖。

---

## 5. 验收标准与验证命令

- [x] `body_emitter` / `builtin_shell` / `assembler` 清晰成层，无任何未使用符号或 dead code 警告。
- [x] 既有 G2、G4 与 `docx_compiler::tests` 零断言改动全数通过（对比 4 套内置预设输出字节 SHA-256 与重构前完全一致）。
- [x] 运行以下命令全绿：
  - `npm run test:rust`
  - `npm run check:rust`
  - `npm run check:docs`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:compiler-ir`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e02-t01-refactor-compiler-shell-ir`, landed `3269611`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `3269611` (`typecheck`, `test:fe` 24/189, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles`, `vite build`, `test:rust` 110+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E02-T01` DONE; unlocks `E02-T02`, `E02-T04`, and contributes to `E02-T06`)
- **Decisions**：将 `EmissionLedger` 延后至 `E02-T02` 与 `redline.rs` 消费方同 PR 引入，保持 `T01` 纯重构无死代码；重构前后 4 套预设编译字节 SHA-256 逐字节一致。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建并校准 PR 纯度（状态以 `BOARD.md` 为唯一 SSOT）。
- `2026-12-05`：完成 `E02-T01` 纯结构拆分并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`3269611 [refactor] split docx_compiler into body_emitter, builtin_shell, and assembler`。

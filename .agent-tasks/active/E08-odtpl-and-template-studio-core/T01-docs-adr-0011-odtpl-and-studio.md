# E08-T01：`[docs]` 新增 `ADR-0011` 锁定 `.odtpl` 统一模型与工作室架构决策

- **子任务 ID**：`E08-T01`
- **所属主任务**：[E08-odtpl-and-template-studio-core](./EPIC.md)
- **PR 类型**：`[docs]`
- **前置依赖**：`E04`（已归档）

---

## 1. 目标与背景

现行 `docs/adr/0008-global-ods-style-library-overrides.md` 仍将全局样式库定义为 `<app_data_dir>/styles/*.ods`，与 `E02-T06`/`E04` 落地的 `.dotx` 原生模板双轨并行，导致顶栏、转 `.od` 弹窗与工作台侧栏出现模板列表分裂。本任务通过新增不可变架构决策记录锁定 `.odtpl` 统一模型、`.ods` 退役策略、保留 `.od` 内部契约与 Plan A 分期路线。

---

## 2. 涉及文件与符号

- `docs/adr/0011-odtpl-unified-template-and-studio.md`（新建，**严格遵循 `INV-7` 英文撰写**）
- `docs/adr/0008-global-ods-style-library-overrides.md`（按 `AGENTS.md` 规定**保留原文不变**，仅在顶部追加 `Status` 修订声明，说明被 `ADR-0011` 部分取代，`.od` 内 `style.json` + RFC 6901 `overrides.json` + `compute_style_hash` 继续有效）
- `docs/adr/README.md`（登记 `ADR-0011` 索引条目）

---

## 3. 详细技术规格

1. **`.odtpl` 对外统一与内部零破坏边界**：
   - 明确对外模板交换与分享格式统一为 `.odtpl`（底层复用净化 OOXML `.dotx` ZIP 容器 + 单一受管 `customXml/item1.xml`）；
   - 明确退役 `.ods` 文件格式及 6 个 `.ods` IPC 命令（停止读取且绝不静默删除用户磁盘旧文件）；
   - 明确锁定 `.od` 容器内部条目（`manifest.json`、`style.json`、`overrides.json`、可选 `template.dotx`）、`common/crypto.rs::compute_style_hash` 与本机内部 `<app_data_dir>/templates/*.dotx` 命名保持不变，避免快照失联或引入双读兼容层。
2. **核心产品契约修正与安全/DAG 约束**：
   - 明确全屏 `TemplateStudioOverlay`（`z-40` 不进 `ModalDialog` 栈）与独立保留 `DocxConvertModal`（完整正文转 `.od`）的职责边界；
   - 明确 `E08`（单栏真值预览、Mode A/B `L4→L2→L1` OOXML 回写、整包 CAS 乐观锁、泄露审查）→ `E03`（`LayoutMap` 与分屏联动）→ `E09`（双真值对比、智能划区、坐标级固定区字段改写与新建 `.od` 闭环）→ `E05`（按需表达力池）的分期依赖。

---

## 4. 验收标准与验证命令

- [x] 新增 `docs/adr/0011-odtpl-unified-template-and-studio.md` 并更新 `docs/adr/0008-global-ods-style-library-overrides.md`（原文完整保留）与 `docs/adr/README.md`。
- [x] 所有文档使用 UTF-8（无 BOM）+ LF 行尾且全英文符合 `INV-7`。
- [x] 运行以下验证全绿（Tier 0）：
  - `npm run check:docs`（`INV-1`–`INV-8` 全绿）

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`lead (swarm coordinator)`
- **Claimed At**：`2026-12-07T11:41:00+08:00`
- **Branch / Base SHA / Worktree**：`main` / landed `b2722ba` (from `task/E08-T01-adr-0011-odtpl` @ `8831b93`)
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify`
- **Blocker**：`-`
- **Next First Action**：Proceed to `E08-T02`.
- **Decisions**：`ADR-0011` locked `.odtpl` unification, `.ods` retirement (`56 -> 50`), dual ZIP budgets, CAS locking, `L4 -> L2 -> L1` writeback, and Plan A phased roadmap (`E08 -> E03 -> E09 -> E05`); `ADR-0008` original Context/Decision/Consequences preserved verbatim with header status and `## Amendments`.

## 6. 进度日志（追加写）

- `2026-12-07`：根据多模型架构评审终稿与 Plan A 路线拆建任务规格。
- `2026-12-07`：完成 `E08-T01` 并经独立审阅 `APPROVE` 后 `--ff-only` 合入 `main`（`b2722ba docs(adr): add ADR-0011 for unified .odtpl template model and studio`），Tier 0 验证覆盖 `npm run check:docs`（`INV-1`–`INV-8` 全绿）与 `npm run verify`。

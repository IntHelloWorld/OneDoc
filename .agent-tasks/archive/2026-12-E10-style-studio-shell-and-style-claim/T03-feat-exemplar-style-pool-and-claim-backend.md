# E10-T03：`[feat]` 范文样式池、多对一/一对多映射、手调保护与双编号对比后端契约

- **子任务 ID**：`E10-T03`
- **所属主任务**：[E10-style-studio-shell-and-style-claim](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E09`

---

## 1. 目标与背景

现有 `docx_inspector` 虽然能够推断角色并返回 `DotxRoleMap` 与双编号诊断，但前端缺乏可视化范文样式池（字体/字号/字重、原稿例句、出现次数）、无法清晰表达「一对多复用外观（底层独立派生）」与「多对一统一角色（显式指定唯一 `★ 主外观`）」、缺少未检出角色回退标记及「增量应用并保护已有手工微调」的确定性合并原语，也未提供双编号对比可视例句。本子任务先落稳 Rust 后端模型、分析器与跨边界 IPC DTO 契约。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_inspector/{style_analysis.rs,role_assign.rs,table_infer.rs,double_numbering.rs,mod.rs}`：输出可视化源样式卡片元数据（`sourceStyleId`, `displayName`, `previewSpec`, `sampleExcerpt`, `occurrenceCount`, `autoAssignedRoles`）、明确拆出 `tableHeader` 与 `tableBody` 表格角色推断，以及双编号可视化对比串（如 `expectedHeading: "第一章 项目说明"`, `actualCombinedPreview: "第一章 第一章 项目说明"`, `severity: "suspected" | "confirmed"`）
- `src-tauri/src/models/style.rs` & `src-tauri/src/style_store/overrides.rs`：定义源样式认领/合并结构（支持多对一 `primarySourceStyleId`、一对多独立派生与 `primaryContentOwnerRole`、缺失角色 `presetFallback`、增量保护 `manualOverridePointers` 差分计划）
- `src-tauri/src/commands/style.rs` / `template_studio.rs` & `src-tauri/src/lib.rs`：若新增命令（如批量认领预检/应用或复用现有解析命令扩展 Zero-`null` DTO），同步更新命令注册与 `AGENTS.md` 命令计数
- `src-tauri/tests/fixtures/ipc/` & `tests/contracts/ipcContract.golden.test.ts`：补齐 Zero-`null` IPC 契约夹具与校验
- `src/types/style.ts`、`src/lib/tauri/{styleApi.ts,studioApi.ts}`、`src/lib/style/`（前端同步类型与纯增量保护计算/校验逻辑）
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`、`AGENTS.md`（若修改命令数）

---

## 3. 详细技术规格

1. **可视化范文样式池（Source Style Pool）**：
   - 解析 `styles.xml` 与正文统计后，为每个检出源样式附带：实时排版预览参数（字体、字号、粗斜体、颜色、行距、对齐）、从范文正文抽取的一段真实脱敏/截断例句（`sampleExcerpt`）及全篇出现次数（`occurrenceCount`）。
   - 核心角色槽至少覆盖并区分：`h1`、`h2`、`h3`、`h4`、`body`、`tableHeader`、`tableBody`、`caption`、`headerFooter`。范文未检出的角色显式标记 `presetFallback = true`（不伪造命中）。
2. **一对多与多对一认领语义**：
   - **一对多（复用外观）**：同一源样式可指派至多个目标角色（例如正文复用到表格正文），每个目标角色在 `StyleProfile` / `overrides` 中派生独立样式实体，后续修改互不串改；记录默认归属首个角色且允许调整内容归属角色。
   - **多对一（统一角色）**：允许多个源样式归并到同一目标角色，后端契约与验证规则强制要求存在且仅存在一个唯一 `primarySourceStyleId`（`★ 主外观`），拒绝静默取平均值或按数组顺序暗中覆盖；合并后的其余源样式在 `DotxRoleMap` 仍映射至该目标角色以保证后续编译识别一致。
3. **增量提交与手调保护**：
   - 提供纯确定性计划函数（Rust 与 TS 校验一致）：给定当前草稿的手调指针集合（`manualOverridePointers`）与新的批量认领映射，计算精确 `willUpdateCount`、`willPreserveManualCount` 及受影响角色清单，分别支持 `preserve_manual`（默认保留手调）与 `overwrite_all` 两种模式。
4. **双编号可视对比与分级判定**：
   - `DoubleNumberingReport` 新增可视化对比样本（原文段落原文 vs 叠合自动编号后的实际输出对比串）并区分 `suspected`（仅疑拟，非阻断）与 `confirmed`（明确重号冲突，触发交付门禁）。

---

## 4. 验收标准与验证命令

- [ ] Rust 单元测试覆盖：样式池例句与出现次数统计、`tableHeader` vs `tableBody` 区分、一对多派生独立性、多对一缺失唯一 `primarySourceStyleId` 时显式报错、缺失角色回退标记、增量计划 `preserve_manual` vs `overwrite_all`、双编号 `suspected`/`confirmed` 与对比串生成。
- [ ] 若改动 IPC 命令与 DTO：Zero-`null` `Option<T>` 全部带 `#[serde(skip_serializing_if = "Option::is_none")]`，IPC 夹具、TS 类型与 `SSOT` 文档同步通过 `INV-1`–`INV-8`。
- [ ] `npm run verify`（Tier 0：纯后端与跨边界契约测试，无需启动桌面端）全绿。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-` (completed by `swarm:e10-t03` & landed on `main`)
- **Claimed At**：`2026-12-11T12:05:00+08:00`
- **Branch / Base SHA / Worktree**：`main` / `7260e0c` / main checkout
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run test:sidecar && npm run test:integration && npm run check:cycles && npm run check:file-size && npm run build && npm run test:rust && npm run check:rust && npm run check:docs` (plus isolated `studioDualCompare.test.tsx` 6/6 and `e10-t03` / `reviewer` full `npm run verify` on `7260e0c`)
- **Blocker**：`-`
- **Next First Action**：`E10-T03` 已合入 `main`（`7260e0c`）；可解锁 `E10-T04`（待 `E10-T02` 完成）。
- **Decisions**：多对一强制显式唯一 `primarySourceStyleId`；绝不静默平均样式属性；绝对不触碰 `compute_style_hash`；Tauri 命令计数同步更新至 `61 == 61`。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E10-T03` 规格。
- `2026-12-11`：合入 `main` 提交 `7260e0c [feat] E10-T03: add exemplar style pool, claim plan contract, and double-numbering preview`。落地 `ExemplarStylePool`（例句/出现次数/表头表体分离/缺失回退）、Rust+TS 同构认领规划与 `DotxRoleMap` 别名/内容归属、手调增量保护计划、`DoubleNumberingReport` 分级与可视对比串及 `plan_style_claim`/`apply_style_claim`（`61 == 61` 命令）；`reviewer` 独立审查通过，`e10-t03` 工作树与 `main` 上 `test:rust`（235+20）、`check:rust`、`test:sidecar`、`test:integration`、`check:cycles`、`check:file-size`、`build`、`check:docs` 全绿（Tier 0，无 UI 变更；另未触及 `E10-T03` 的 `studioDualCompare.test.tsx` 在单跑 6/6 通过）。

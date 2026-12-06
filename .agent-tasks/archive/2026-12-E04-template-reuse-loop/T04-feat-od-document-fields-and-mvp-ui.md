# E04-T04：`[feat]` `.od` 文档级 `<od-fields>` 编解码、撤销/AI 保护与 MVP 字段表单及固定区预览

- **子任务 ID**：`E04-T04`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E04-T03`

---

## 1. 目标与背景

打通文档级业务字段（`DocDocument.fields`）在 `.od` 格式、Rust/TS 双端序列化、Store 状态与撤销/恢复、`PendingDiff` 与 AI 编辑工作流中的完整生命周期，并交付“**Word 原生固定区 + OneDoc 可编辑正文 + 文档字段**”的可用 MVP 前端闭环。

---

## 2. 涉及文件与符号

- **双端模型与 ODXML 编解码**：
  - `src-tauri/src/models/document.rs`（`DocDocument` 新增可选 `fields: Option<BTreeMap<String, String>>` 或空时省略，Zero-`null`）；
  - `src-tauri/src/od_format/`（`container.rs`、`xml_parser.rs::od_xml_to_blocks`、`xml_parser_state.rs::prescan_declared_block_ids`、`xml_writer.rs`）；
  - `src/types/document.ts`（`fields?: Record<string, string>`、`PendingDiff` 字段/状态保护）；
  - `src/lib/odxml/`（`converter.ts`、`serializer.ts::serializeBlocksWithLineMap`、`reconcile.ts`、`outlineSlice.ts`）；
  - `src-tauri/tests/odxml_fixtures.rs` & `tests/contracts/odxmlFixtures.golden.test.ts`（保持 `01`–`16` 块级夹具不动，新增文档级成对 Golden 夹具并显式更新两端发现与断言规则）。
- **Agent、Store、Linter 与前端 UI**：
  - `src/lib/agent/executors/shared.ts`（`getCanonicalCurrentOdXml`、`applyAgentProposal`）；
  - `src/store/slices/` & `src/store/services/`（字段写入/撤销/重做/崩溃恢复与预览缓存失效）；
  - `src/components/canvas/`（`DocumentFieldsForm`、固定区摘要/整页预览带、`LiveOdDocxPreview`、`useApproxDocxFallback`）；
  - `src/lib/docLinter.ts`（公文前置红头模板下避免红线分隔线误报）；
  - `docs/specs/OD_FORMAT_AND_ODXML.md`、`docs/specs/AGENT_TOOLS_AND_LINTER.md`、`docs/specs/STYLE_AND_OOXML.md`。

---

## 3. 详细技术规格

1. **文档级 `<od-fields>` 协议与零破坏扩展**：
   - 使用根级可选元素 `<od-fields><od-field key="...">value</od-field></od-fields>`（Rust `BTreeMap`、TS 按 key 排序序列化确保双端字节确定性；`fields` 为空时不输出该节点）；
   - **严守 `INV-3` 与 13 工具契约**：`<od-fields>` 归属 `DocDocument` 元数据而非第 14 种 `DocBlock`；复用现有 13 个 Agent 工具（不新增工具）；`prescan_declared_block_ids` 与大纲提取跳过 `<od-fields>`（仅扫描深度 1 的真正块）；
   - 保持 `01`–`16` 号原有块级 Golden 夹具字节不变，在独立路径或显式规则下添加文档级成对往返测试。
2. **全链路防丢状态加固**：
   - 修复 `od_xml_to_blocks`、`serializeBlocksWithLineMap`（第 3 行起始假定与零块空根回退）、`getCanonicalCurrentOdXml` 与 `applyAgentProposal`：确保**“只有字段没有正文块”**、整文/分节 AI 编辑、`PendingDiff` 接受/拒绝、撤销/重做、崩溃恢复重开后，文档字段均完整保留；
   - 明确支持修订号、行号锁定与字段值变更安全校验。
3. **直观的 MVP 用户界面与固定区预览**：
   - 界面统一使用**“Word 原生固定区”“OneDoc 可编辑正文”“文档字段”**术语；
   - `DocumentFieldsForm`：展示中文显示标签、必填/缺值草稿提示（草稿允许缺值保存，导出给出字段级诊断）与所在区域说明；全部修改经 Store action 入栈支持撤销与脏标记；
   - 固定区预览带：不单独编译残缺 `prefix` 当真值，**直接复用最终编译件真值 PDF 首页展示整页封面**（无可用 Office 引擎时明确标注“近似预览”并提供在 Word 中打开参考入口）；对与正文同页流动的红头与紧随正文的签署栏仅展示锁定版式摘要，不凭页面图片硬裁边界；**不做坐标热点跳转**；预览页图缓存键从渲染服务缓存键派生（含页/区域、比例、真值/近似标识）；**严禁新增未受控 `localStorage` 键（`INV-6`）**。
4. **`docLinter` 精准适配**：
   - 仅当绑定的原生模板实际包含公文红头前置固定区时，才针对对应红头规则放行 `gov-compliance-redline-divider` 误报，绝不因存在 `prefix` 而一刀切关闭其他合规检查。

---

## 4. 验收标准与验证命令

- [x] 新增文档级 ODXML 成对测试通过，原有 `01`–`16` 块级 Golden 测试零修改通过（成对夹具置于 `src-tauri/tests/fixtures/odxml/doc/01..03.{in,out}.xml`，Rust `odxml_fixtures` 与 TS `odxmlFixtures.golden.test.ts` 双端验证通过）。
- [x] 在“无正文仅填字段”、“表单填写 + AI 行编辑并发 + 拒绝/接受 Diff”、“保存重开与崩溃恢复”场景下字段 100% 不丢失；`Style Studio` 改共享样式（如 `Normal`）时对封面联动给出清晰提示（`style-studio-fixed-zone-linkage-notice`）。
- [x] 运行以下验证与桌面验收全绿（**Tier 1**）：
  - `npm run verify`（exit `0` on `12943d1`：`46` FE files / `283` tests, `33` Sidecar + RPC smoke, `53` integration, `0` DAG cycles, `<=800L`, `vite build`, `165` Rust unit + Golden/IPC/numbering/odxml fixtures, `fmt` + `clippy -D warnings`, `check:docs` `INV-1..8`）
  - Isolated WebView2 CDP verification on `target/release/onedoc.exe` (`--remote-debugging-port=9230`, `.agent-acceptance/2026-12-06-E04-T04/`): `0` console/page/IPC errors, `5` screenshots (`01`–`05`), deliverable `.docx` check & gov redhead `inlineFlow` + `LintPanel` verified.

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-` (`DONE` @ `12943d1`)
- **Claimed At**：`2026-12-06T20:10:00+08:00`
- **Branch / Base SHA / Worktree**：`main` @ `12943d1`（fast-forward landed & pushed）
- **Modified / Uncommitted**：clean
- **Last Green Command**：`npm run verify` + isolated WebView2 CDP Tier 1 suite (`.agent-acceptance/2026-12-06-E04-T04/run_tier1.mjs`, exit `0`)
- **Blocker**：-
- **Next First Action**：`E04-T05`（快照钉死、编辑副本显式重读升级、单 item 骨架与纯文表片段）。
- **Decisions**：首版延后正文内联 `<od-field/>` 与封面热点跳转；`<od-fields>` 作为 `DocDocument` 根级元数据序列化且按 UTF-8 码点升序排序（TS 与 Rust `BTreeMap` 字节确定性一致）；文件与 Diff 状态保护确保零块草稿及并发 AI 编辑不丢字段；文档级 Golden 夹具独立存放于 `src-tauri/tests/fixtures/odxml/doc/`，保持 `01`–`16` 零改动。

## 6. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。
- `2026-12-06T21:02:55+08:00`：`DONE` — `12943d1 [feat]: add .od document-level <od-fields> codec, anti-loss lifecycle, and fixed-zone MVP UI` 已合入 `main` 并推送 `origin/main`（`t04-reviewer` 独立复审 `PASS`，主仓 `npm run verify` 全绿；隔离 WebView2 CDP Tier 1 实机验收全绿并留存 `.agent-acceptance/2026-12-06-E04-T04/` 报告与 `01`–`05` 截图，覆盖零正文仅填字段 `<od-fields>` 往返、Undo/Redo 与崩溃恢复、`StyleStudioModal` 共享样式联动警告、真值 PDF 封面页首页复用与交付 `.docx` 去身份检查、公文红头同节混排摘要与 `docLinter` 精准抑制）。

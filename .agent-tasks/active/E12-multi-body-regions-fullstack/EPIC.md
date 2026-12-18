# E12：样式工作室重构 Phase 3 — 多正文区全栈升级（架构 ADR、ODXML、13 工具、Rust 编译/Redline 与主编辑器多区体验）

Before expanding E12, document a real authoring case that requires independent writable regions separated by fixed material. A section break, a new page or a different header alone does not establish this need. Preserve the ADR prerequisite below and keep E13 independent unless a verified case requires this capability.

- **主任务 ID**：`E12`
- **所属里程碑**：M4（Style Studio Refactor Phase 3）
- **前置依赖**：[E11](../../archive/2026-12-E11-studio-nle-zoning-and-route-a-persistence/EPIC.md)（动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **展开门槛**：必须等待 `E11` 完成 Tier 2 验收并归档后方可展开拆解子任务；展开首步**必须先独立起草并批准多正文区专项 ADR**（如 `ADR-0012`），在此之前禁止在代码或 UI 中提前暴露任何伪可保存的第二正文区

---

## 1. 目标与用户价值

在 `E10`（Phase 1 壳体与批量认领）和 `E11`（Phase 2 单正文无损剪辑与路线 A 净版落盘）全部稳定后，按「**先立独立 ADR → 再升 ODXML / 13 Agent 工具 / Rust 编译与 Redline 契约 → 最后开放多正文区划定与主编辑器多区体验**」的严密顺序，交付完整的多正文区（如「中文摘要」「英文摘要」「正文主体」「致谢」「附录」之间夹持不可编辑固定声明/签字页）全栈能力，同时严格守住对存量单正文 `.od` 的 100% 向下兼容：
1. **独立架构 ADR 与格式能力门禁**：
   - 先行立项并评审通过专项 ADR（预定 `docs/adr/0012-multi-body-regions.md`），定案 `.odtpl` 多正文槽位结构、ODXML 命名正文区表达（稳定 `regionId`、区名与节继承元数据）以及前向版本/能力门禁；
   - **向下兼容承诺**：新版无损读写现有所有单正文 `.od`，且单正文 `.od` 在主编辑器左侧大纲**不增加多余的「正文 1」包裹层**；
   - **前向安全防线**：多正文 `.od` 强制附带版本/能力标记（`capabilities` / format gate），严禁不支持多正文的旧客户端静默拼平覆盖原件。
2. **ODXML、13 个 Agent 工具与 Rust 编译 / Redline 全栈契约升级**：
   - 升级 ODXML 解析/序列化契约（16 个既有无 profile 夹具保持只读不动，新增多正文区专用 Golden 夹具）；
   - 升级 `agent-sidecar/src/protocol/toolSchemas.ts` 的 13 个 Agent 工具定义与前端 `toolRegistry.ts`（`regionId` + 区名定位、跨区/歧义确认守卫），保持 `Record<OneDocToolName, ToolExecutor>` 编译期锁定；
   - 升级 Rust `docx_compiler` 多正文槽发射、跨多固定区与多正文区之间的 `w:body` 确定性顺序，以及 `docx_patcher::export_docx_redline` 修订还原对齐契约。
3. **样式工作室开放多正文区划定**：
   - 解锁同一范文/模板内划分与命名多个独立可编辑正文区（如 `摘要`、`主体`、`附录`），并支持按区独立开关可选 `H1–H4` Heading-only 初始骨架与查看只读节排版继承标识（例如 `标题不编号 · 罗马页码`）。
4. **主编辑器统一连续写作流与多页固定区紧凑锁定预览带**：
   - **连续写作流与边界守卫**：左侧大纲按「固定区锁点 + 命名正文区」分组；支持跨区复制、`Ctrl+A` 两段式（先全选当前正文区、再全选全部可写正文区）、`Backspace`/`Delete` 不破坏区界、跨锁定区粘贴/替换/删除不静默跳过固定区改写后段；
   - **字数统计与 AI 助手区域感知**：字数统计默认仅计入可写正文（排除固定套话与预览样字），可展开看各命名区分项字数；AI 助手绑定稳定 `regionId` + 区名（重名自动带位置消歧），显式展示「`写入：摘要`」，支持 `@区名` 限定作用范围，跨区或目标不明时先确认；
   - **正文区与排版节解耦**：摘要不编号、正文章节从 1 起编、前置罗马页码均为模板/节继承属性（主编辑器内只读），仅在存在例外的区头显示轻量只读徽章；
   - **多页固定区紧凑锁定预览带**：默认收起为单行摘要带（例如 `封面与扉页  2 页  2 项待填 [展开填写] [查看真值页]`）；点 `[展开填写]` 在带内就地展开该区字段表单、实时同步同名键字段、填完收起不丢编辑器光标；顶部保留可折叠全局字段总览与导出前提醒；点 `[查看真值页]` 在右侧预览窗或轻量抽屉查看全页真值渲染。

---

## 2. 按需分步拆解路径（展开时须按单 PR 子任务拆建）

> 以下 4 个阶段具有强前后序契约依赖；待 `E11` 归档且满足展开门槛后，按序拉出 `T01`–`T04` 子任务文件并登记至 [BOARD.md](../../BOARD.md)：

1. **`P1 [docs]` 独立专项 ADR（`ADR-0012`）**：
   - 定稿多正文 `.odtpl` 多槽定义、`ODXML` 命名区容器与 `regionId` 稳定标识符、单正文向下兼容零包裹约定、多正文能力门禁格式（阻止旧客户端静默拼平覆盖）、以及 Rust `w:body` 与 `docx_patcher` 对齐规范。
2. **`P2 [feat]` ODXML、13 个 Agent 工具、Rust 编译器与 Redline 全栈契约升级**：
   - 更新 `src-tauri/src/{od_format,models,docx_compiler,docx_patcher}/`、`src/lib/odxml/`、`agent-sidecar/src/protocol/toolSchemas.ts`、`src/lib/agent/`、`docLinter`；新增多正文区专用 Golden 夹具与跨语言契约校验（严格不改旧 16 个 ODXML 夹具），同步 `OD_FORMAT_AND_ODXML.md` 与 `AGENT_TOOLS_AND_LINTER.md`。
3. **`P3 [feat]` 样式工作室解锁多正文区划定与重名/分节元数据**：
   - 开放同一模板内多正文区切分、命名、重名位置消歧、只读节属性继承标识展示及按区可选 `H1–H4` 标题骨架配置；升级路线 A 净版多槽物理裁剪与导出核验。
4. **`P4 [feat]` 主编辑器多正文连续写作流、区域感知 AI 与多页固定区折叠填写带**：
   - 落地大纲「固定区锁点 + 命名正文区」分组、两段式 `Ctrl+A`、跨锁定区编辑/粘贴/删除护栏、分项字数统计、AI `@区名` 与 `regionId` 绑定确认、只读区头例外徽章，以及单行多页固定区 `[展开填写]` / `[查看真值页]` 与全局字段导出前提醒。

---

## 3. 跨边界红线与归档标准

- **先 ADR 后代码红线**：未先评审通过独立 ADR 并升级 ODXML/Tool/Redline 底层契约前，严禁在工作室或主编辑器开放多正文编辑入口。
- **向下与前向双安全红线**：存量单正文 `.od` 零回归且无冗余大纲包裹层；带能力门禁的多正文 `.od` 被旧版本读取时必须明确拒绝写入或提示升级，绝不允许静默拼平覆盖。
- **工程铁律**：严格遵守 `AGENTS.md`（13 工具编译期锁 `Record<OneDocToolName, ToolExecutor>`、Rust `DocBlock` 无 `_ =>` 兜底、TS `assertNever`、`npm run verify` 与 `check:file-size <= 800L`、不触碰旧 16 个 ODXML 夹具）。
- **归档退出条件**：展开后全部子任务在 [BOARD.md](../../BOARD.md) 达 `DONE`，`npm run verify` 全绿，完成 **Tier 2** 桌面全链路验收（含单正文向下兼容回归、多正文模板划区 → 新建 `.od` 连续写作与 AI `@区名` 定向修改 → 多页固定区展开联动填写 → Word 导出与 Redline 导入往返），通过 `git mv` 归档至 `archive/<YYYY-MM>-E12-multi-body-regions-fullstack/`。

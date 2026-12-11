# E10-T04：`[feat]` 草稿即时生效摘要条、宽屏「批量匹配 / 认领范文样式」大弹窗与双编号交付门禁

- **子任务 ID**：`E10-T04`
- **所属主任务**：[E10-style-studio-shell-and-style-claim](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E10-T02`, `E10-T03`

---

## 1. 目标与背景

将 `E10-T03` 的范文样式池、一对多/多对一认领与手调保护契约，以及 `.stitch/designs/07-studio-batch-style-claim-modal.png` 定稿的宽屏「批量匹配 / 认领范文样式」大弹窗完整接入 `E10-T02` 的双 Tab 工作室；同时落地「导入即作用于可撤销草稿 + 非阻断顶部摘要条 + 确认双编号交付门禁」，退休零散的旧版弹窗/面板重复路径。

---

## 2. 涉及文件与符号

- `src/components/style-studio/BatchStyleClaimModal.tsx`（新建，对应 `.stitch/designs/07-studio-batch-style-claim-modal.png`；若拆分保持单文件 `< 800` 行，可配套 `StyleClaimPoolCard.tsx` / `StyleClaimRoleSlot.tsx`）
- `src/components/style-studio/{TemplateStudioOverlay.tsx,useStyleStudioDraft.ts,useStyleStudioActions.ts}`：导入范文自动生效至可撤销草稿（不覆写库母版、当前文档或已有手调）、顶部可关闭非阻断摘要条、确认双编号交付一次拦截门禁、整批认领单步撤销支持
- `src/components/style-studio/{StudioWordExtractPanel.tsx,DotxDoubleNumberingDialog.tsx}`：收敛整合或替换冗余面板/旧弹窗，避免重复入口（零死代码）
- `src/components/style-studio/__tests__/styleStudioUi.test.tsx`（及新增批量认领与双编号门禁测试）
- `docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **草稿即时生效与顶部非阻断摘要条**：
   - 导入或挂接 Word 范文后自动提取样式并**立即作用于可撤销草稿**，严禁直接覆写模板库母版、后台当前文档或已有手工微调。
   - 在 A|B 画布上方展示可关闭的非阻断单行摘要条（零 `·` 分隔）：例如 `已匹配 8 项样式 | 2 项待确认 | ⚠ 一级标题可能双编号 [检查匹配]`；同时在右侧 `全局样式` Tab 标题挂状态计数徽标。
2. **宽屏「批量匹配 / 认领范文样式」大弹窗**：
   - 顶栏显示当前范文文件名、匹配/待确认统计与 `恢复自动识别`；双编号提示区直接可视化对比（如删去线 `第一章` + `第一章 项目立项背景`）与 `[ 用模板编号 | 用 OneDoc 编号 ]` 切换。
   - **左池（范文检出样式）**：支持 `全部 / 未分配` 过滤，每张样式卡实时渲染对应字体/字号/字重外观 + 原稿例句 + 出现次数 + 归属标签与 `也用于 ▾` 快捷指派。
   - **右槽（OneDoc 核心角色）**：至少包含 `一级标题`、`二级标题`、`正文`、`表格表头`、`表格正文`、`图注 / 表注`、`页眉页脚`，支持**拖拽 + 点击双通路**（不做吸管），并体现：
     - **一对多**：同源样式赋给多个角色后标明 `复用外观（独立派生）`，互不串改；
     - **多对一**：槽内允许合并多项源样式，并强制显式指定唯一 `★ 主外观` / `设为主外观`；
     - **缺失回退与手调保护**：未检出角色标明 `沿用模板预设`；已有手调角色标明 `已手调（将保留）`。
   - **底栏增量保护确认**：确认前明确汇总「`将更新 X 项样式，保留 Y 项手调`」，提供 `[ 保留手调 | 全部覆盖 ]` 切换；点击 `应用匹配` 后整批提交进入可撤销历史栈，支持单次 `Ctrl+Z`/撤销整批还原。
   - 同步打通右侧 `全局样式` 各角色行的 `来源：范文样式 X ▾` 就地改认领。
3. **确认双编号交付门禁**：
   - 疑似原生编号保持非阻断提示；当检测到**确认存在双编号冲突**时，允许暂存工作室草稿，但在用户触发「保存到模板库 / 应用到本文档 / 发布」前若仍未解决，拦截确认一次，提供三选一：`用模板编号`、`用 OneDoc 编号` 或 `仅存草稿不发布`。选择后在本次草稿未新增冲突前不再重复追问。

---

## 4. 验收标准与验证命令

- [ ] 前端测试覆盖：导入范文仅写草稿且不覆盖手调、批量认领弹窗拖拽+点选双通路、一对多独立派生、多对一强制唯一 `★ 主外观`、增量 `[ 保留手调 | 全部覆盖 ]` 与整批撤销、确认双编号仅拦截交付动作且选择后不再重复弹窗。
- [ ] `npm run verify`（含 `check:file-size <= 800L`、`check:cycles`）全绿。
- [ ] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验摘要条、`BatchStyleClaimModal` 左右池槽交互、多对一主外观切换、双编号视觉对比与交付门禁、整批撤销与零 console/IPC 错误），产物存于 `.agent-acceptance/<YYYY-MM-DD>-E10-T04/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-` (completed by `swarm:e10-t04`, audited by `swarm:wave3-reviewer`, & landed on `main`)
- **Claimed At**：`2026-12-11`
- **Branch / Base SHA / Worktree**：`main` / `aa87158` (on top of `a1a81ca` + `7fb7de4`) / main checkout
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` on `main` (`aa87158`, exit 0) + live WebView2 Tier 1 (`.agent-acceptance/2026-12-11-E10-T04/report.md`, `215` frames, `5` PNGs) + `E10` Tier 2 (`.agent-acceptance/2026-12-11-E10/report.md`, `309` frames, `6` PNGs)
- **Blocker**：`-`
- **Next First Action**：`E10-T04` 与全史诗 `E10`（`T01`–`T05`）均已达成 `DONE` 并通过 Tier 2 验收，可执行 `E10` 归档至 `archive/2026-12-E10-style-studio-shell-and-style-claim/`。
- **Decisions**：不做颜色/样式吸管工具；多对一槽内强制显式唯一 `★ 主外观`；交付门禁仅阻断确认态双编号冲突，选择后不再重复追问；含显式一对多认领（`primaryContentOwners`）时 `StudioModeBConfirmModal` 默认传 `split_derived` 实现无感独立派生落盘。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E10-T04` 规格。
- `2026-12-11`：`swarm:e10-t04` 认领 `E10-T04`，进入 Wave 3 开发（基于 `856449c`）。
- `2026-12-11`：合入 `a1a81ca`、`7fb7de4` 与 `aa87158` 至 `main`，通过全栈 `npm run verify` 及 Tier 1（`.agent-acceptance/2026-12-11-E10-T04/report.md`）/ E10 Tier 2（`.agent-acceptance/2026-12-11-E10/report.md`）桌面端实机验收，标记 `DONE`。

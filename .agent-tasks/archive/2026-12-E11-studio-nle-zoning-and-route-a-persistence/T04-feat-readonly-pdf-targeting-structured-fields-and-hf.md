# E11-T04：`[feat]` A 栏禁选区 `odp<n>` 点击定位、结构化三态划词、页眉页脚标定与全局字段清单

- **子任务 ID**：`E11-T04`
- **所属主任务**：[E11-studio-nle-zoning-and-route-a-persistence](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E11-T02`

---

## 1. 目标与背景

完成**固定区与页眉页脚字段标定闭环（闭环 2）**的最终交互精修：在 A 栏 PDF 查看器彻底禁用浏览器文本选区并保持非编辑光标（消除“以为能直接编辑 PDF”与中文拆字失真），通过 `odp<n>` 按可确信粒度高亮定位右侧「当前片段」内的结构化原文；在右侧结构化原文统一完成三层状态区分、划词标定与快捷确认；打通左侧结构轨与 A 栏点击进入页眉页脚字段标定（明示适用节与 `headerFooterLock`），并提供按字段键聚合的**跨片段全局字段清单**。

---

## 2. 涉及文件与符号

- `src/components/pdf/{PdfJsSurface.tsx,pdf-surface.css}` & `src/components/style-studio/StudioDualComparePane.tsx`：为工作室 A 栏新增 `disableTextSelection` 只读点选模式（隐藏/禁用文本层选区与 `text` 光标，维持 `pointer` 点击定位）；单击解析 `odp<n>`（保证段落级稳定高亮；仅当单元格映射完全可靠时直达单元格，否则高亮整表供用户选择，绝不猜测同行重复下划线）
- `src/components/style-studio/{StudioFixedZoneFieldsPanel.tsx,FixedZoneTextSelector.tsx,useStudioFixedZoneFields.ts}` & `GlobalFieldsInventoryView.tsx`（新建）：
  - 三层视觉状态清晰渲染：已标字段（实色 `{{key}}` 胶囊）、启发式候选/待核（琥珀虚线：下划线/括号/日期/旧实体，附 `标为字段` / `保留固定`）、固定字面文字（中性深色非错误态，附一键 `保留固定`）；
  - 片段级角标与检查器状态同步呈现 `已标 N` / `待核 M`；
  - 新增按字段键聚合的**全局字段清单**抽屉/视图：展示跨固定区与页眉页脚分布、出现次数、逐处跳转、新建标定时自动联想复用已有字段键，并明示「同名字段共享唯一填写值」。
- `src-tauri/src/template_pkg/{fixed_zone_view.rs,field_rewriter.rs}` & `src-tauri/src/commands/template_studio_fields.rs`：完善分节页眉页脚适用范围元数据（如 `第 2 节 偶数页`、`与上节共用`）、`headerFooterLock` 保护与单元格映射可信度标记
- `src/components/style-studio/__tests__/studioFixedZoneFields.test.tsx`、`src-tauri/src/template_pkg/field_rewriter_tests.rs`
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`、`docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **A 栏纯点击定位 + 右侧结构化原文唯一划词面**：
   - A 栏 PDF 查看器彻底禁用文本拖选与 I-beam 光标，仅响应点击段落/表格，通过 `odp<n>` 映射将右侧结构化原文滚至对应段落并瞬时高亮。
   - **可确信粒度原则**：段落级必须准确直达；表格内仅当坐标与文本映射唯一可信时定位到具体单元格，否则高亮整表并展示表内可选单元格列表，严禁猜测同行多处重复 `____` 导致标错格。
   - 全部划词、改键与候选确认均在右侧结构化原文完成（严禁 PDF Canvas 反写 OOXML）。
2. **三层视觉状态区分**：
   - **已标字段**：实色钴蓝胶囊 `{{key}}`；
   - **启发式候选/待核**：琥珀色虚线下划线，配单行快捷操作 `标为字段` / `保留固定`；
   - **固定字面文字**：沉稳中性深色文本（不渲染红/黄报错色），提供单行 `保留固定` 确认键（确认后转为稳定套话，减少待核噪音）。
3. **分节页眉页脚字段标定与范围明示**：
   - 可通过左侧结构轨顶部「页眉与页脚（按节）」分组或直接点击 A 栏页眉/页脚区域进入；
   - 进入标定面板前顶部醒目明示适用范围（如 `第 2 节 偶数页` 或 `第 3 节 沿用上节（修改将同步第 2–3 节）`），若命中 `headerFooterLock` 锁定则只读展示并引导解锁/说明原因。
4. **跨片段全局字段清单**：
   - 右侧提供 `全局字段 (N) ›` 入口，按 `fieldKey` 聚合展示所有固定区与页眉页脚中的字段：总出现次数、各所在片段位置列表、点击逐处高亮跳转；
   - 在结构化原文划词新建字段时联想提示已有的 `fieldKey`，并在输入区下方明确提示「`出现在 N 处：...（同名同步）`」。

---

## 4. 验收标准与验证命令

- [x] Rust 测试 `field_rewriter_tests.rs` 通过：分节页眉页脚适用范围与链接上节（`linkToPrevious`）解析正确、`headerFooterLock` 写保护拒绝越权、不可信单元格映射显式降级整表粒度标记。
- [x] 前端测试 `studioFixedZoneFields.test.tsx`、`studioReadonlyPdfAndGlobalFields.test.tsx` 及 `studioPaneAOverlayTargeting.test.tsx` 通过：A 栏禁用文本选区且点击 `odp<n>` 准确高亮右侧段落/整表（透传裁切条背景并对齐 DOM 页框）、三层视觉态渲染与状态流转、页眉页脚范围明示、全局字段清单聚合跳转与新建键联想。
- [x] `npm run verify` 全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验 A 栏 PDF 无法文本拖选仅点击自然中点定位右侧段落、表格整表降级选择、三层视觉态切换、第 2 节页眉字段标定及与封面同名字段在全局清单汇总跳转、`headerFooterLock` 锁保护、零 console/IPC 错误），产物存于 `.agent-acceptance/2026-12-12-E11-T04/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`- (DONE)`
- **Claimed At**：`2026-12-13T01:02:00+08:00`
- **Branch / Base SHA / Worktree**：`main (landed 111eab5 from task/E11-T04-readonly-pdf-and-hf-fields) / 9a0e7f4 -> 111eab5`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify (111eab5) + Tier 1 WebView2 CDP (.agent-acceptance/2026-12-12-E11-T04/) + npm run check:docs`
- **Blocker**：`-`
- **Next First Action**：`Landed on main; ready for Wave 4 Epic-wide Tier 2 acceptance.`
- **Decisions**：A 栏严禁启用 PDF 文本选区；同行重复空位或不确定单元格映射降级高亮整表与 `fz-table-fallback-picker`；`StudioSourceZoningOverlay` 裁切线非交互区域通过 `selectTargetAtClientPoint` 透传底层 PDF 定位并按 `.page` DOM 几何对齐。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E11-T04` 规格。
- `2026-12-13`：由 `t04-pdf-hf-fields` 交付并变基至 `main` (`9a0e7f4`) 之上，根据 `@reviewer` 意见完善真实 Word 包装 `mc:AlternateContent` 文本框与非文本框锁判断（`hf_lock.rs`）及模板切换瞬态复位（`useStudioFixedZoneFields.ts`），并根据实测 CDP 反馈修复 `StudioSourceZoningOverlay` 裁切线遮挡 A 栏点击与跨页偏移（`111eab5`）；`@reviewer` 复审 PASS，主工作区 `npm run verify`（261 unit + 20 Golden、68 FE / 405 tests、`INV-1..8`）与 **Tier 1** 实时 WebView2 CDP 自然中点点击验收全绿，快进合并落入 `main`（`111eab5`）。

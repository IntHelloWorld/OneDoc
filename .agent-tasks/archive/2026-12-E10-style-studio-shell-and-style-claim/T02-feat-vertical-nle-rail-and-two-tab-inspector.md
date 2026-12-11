# E10-T02：`[feat]` 左侧双态纵向视频剪辑轨、2-Tab 检查器与语境样板

- **子任务 ID**：`E10-T02`
- **所属主任务**：[E10-style-studio-shell-and-style-claim](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E10-T01`

---

## 1. 目标与背景

彻底淘汰占用垂直空间且不直观的底部横向片段轨道（`StudioZonePickerPanel`），打造与文档同轴的**左侧双态纵向视频剪辑轨**（参照 `.stitch/designs/05-studio-ab-zoning-fields.png` 收起态与 `.stitch/designs/06-studio-expanded-rail-global-styles.png` 展开态）；同时将右侧检查器从 `396px / 6 Tab` 收束至 `~320px / 2 Tab`（`当前片段 | 全局样式`），落位上下文守卫与语境自适应样板预览。

---

## 2. 涉及文件与符号

- `src/components/style-studio/StudioZonePickerPanel.tsx`（退休移除）
- `src/components/style-studio/{StudioVerticalTrackRail.tsx,StudioTrackClipCard.tsx,StudioTrackCollapsedBar.tsx}`（新建）：左侧双态纵向视频剪辑轨组件族
- `src/components/style-studio/TemplateStudioOverlay.tsx`、`TypographyTab.tsx`、`PageAndHeaderTab.tsx`、`NumberingAndTableTab.tsx`：将右侧检查器重组为 `当前片段 | 全局样式` 两 Tab 紧凑结构（约 `320px` 宽），并为「全局样式」各角色行嵌入 `来源：范文样式 X ▾` 就地快捷认领位
- `src/components/style-studio/studioPreviewDoc.ts`、`TemplateStudioPreviewPane.tsx`：实现语境样板自动切换（划区态正文紧凑占位；进入「全局样式」时自动在一个代表性正文位展开带 `仅预览，绝不写入` 水印的排版样板；`tune_active_doc` 优先定位真实实例、仅缺项就地补微样例）
- `src/components/style-studio/__tests__/styleStudioUi.test.tsx`（及新增轨道单测）
- `docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **左侧双态纵向视频剪辑轨**：
   - **响应式默认态**：`< 1680px` 常规屏默认收起为紧贴 A 栏左缘的 `20–28px` 缩略色带（展示页码刻度、三态比例色条、顶部页眉页脚图标与展开/钉住开关，点击以浮层展开或钉住）；`>= 1680px` 宽屏默认展开 `220–240px`（在 `edit_saved_template` 打开时亦展开显示已有固定区/正文区/页眉页脚；`tune_active_doc` 态隐藏）。
   - **展开态视觉与结构语义**（参照 NLE 视频剪辑轨）：
     - 顶部提供搜索框与独立置顶分组 **「页眉与页脚（按节）」**（按节展示页眉状态与已标字段数）；
     - 主体为「页码标尺 + 播放头引导线 + 凹槽轨道 + 按页数比例堆叠片段块」，支持按章折叠；
     - 严格收敛三态色彩（固定区琥珀色、正文区蓝色、剔除区灰斜纹），选中态展示修剪手柄边界，段间显式标注分节符切割线与自动目录标记，角标同时体现 `已标 N / 待核 M` 进度。
2. **右侧 `~320px` 双 Tab 检查器与上下文守卫**：
   - 仅保留 **`当前片段`** 与 **`全局样式`**（带待确认计数徽标）两个 Tab；原「字体与段落」「页面与页眉页脚」「多级编号与表格」收敛为「全局样式」内的明暗分区面板（默认折叠次要项，展开当前编辑角色），每个角色行增加 `来源：范文样式 X ▾` 快捷选单及「批量匹配 / 认领范文样式」总入口。
   - **上下文守卫**：在划区态点击固定区时自动聚焦 `当前片段`；**当用户正停留在 `全局样式` 调样式时，点击 A/B 预览区段绝不强行切走当前 Tab**（仅更新左轨/画布锚点与静态剔除提示）。
3. **语境自适应样板预览（取消手动合成开关）**：
   - 模板编辑态在划区期间 B 栏正文保持紧凑占位；切入 `全局样式` 后自动在 B 栏**一个代表性正文位**展开内置排版样板（带 `仅预览，绝不写入` 轻量水印），点选某样式角色（如 `一级标题` / `表格表头`）自动滚动高亮样板内对应示例，退出 `全局样式` 自动还原。
   - `tune_active_doc` 态优先定位当前 `.od` 内真实存在的元素实例，仅当缺失对应元素（例如文档尚无表格或四级标题）时就地补「仅预览，不写入」微样例；调节多级编号时至少连续展示两项以体现级联效果。

---

## 4. 验收标准与验证命令

- [ ] 单元测试覆盖：`1440px` 收起态与 `1680px` 展开态行为、展开/钉住切换、`当前片段`/`全局样式` 上下文守卫不跳 Tab、切入 `全局样式` 自动展开带 `仅预览，绝不写入` 水印样板与退出还原、`StudioZonePickerPanel` 已彻底移除无残留引用。
- [ ] `npm run verify`（含 `check:file-size <= 800L`、`check:cycles`）全绿。
- [ ] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验 `1440px` 收起态色带、`1680px` 纵向剪辑轨展开态、点击预览时 `全局样式` Tab 守卫、样板水印展开/还原，零 console/IPC 错误），产物存于 `.agent-acceptance/<YYYY-MM-DD>-E10-T02/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `f504897` (+ Tier 1 follow-up fix `16d29d7`) / `e:/Projects/OneDoc`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` + Tier 1 live WebView2 CDP acceptance (`2026-12-11`)
- **Blocker**：`-`
- **Next First Action**：Proceed to Wave 3 (`E10-T04`: batch style claim modal, auto-apply draft strip & double-numbering gate; note reviewer polish hints: `StudioInspectorPanel` `studio-global-group-typography` `overflow-visible` for bottom role dropdowns, `StudioVerticalTrackRail` Escape check against `getModalStackDepth()`, and height-aware playhead offset).
- **Decisions**：仅在组件层实现纵向剪辑轨视图与状态路由；高级拆合/跨节磁吸与 A 栏段间 `✂` 操作由 `E11-T02` 接续。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E10-T02` 规格。
- `2026-12-11`：废除 `StudioZonePickerPanel.tsx` 并落地左侧双态 NLE 纵向结构轨（`<1680px` 28px 收起色带 / `>=1680px` 236px 展开轨）、`320px` 2-Tab 检查器（`当前片段 | 全局样式` + 上下文守卫 + 角色行 `来源：...` 快捷槽）及 `仅预览，绝不写入` 语境自适应样板；基于 `main` (`502cec6`) 变基后通过独立 `wave2-reviewer` 审计 `APPROVE` 并 `--ff-only` 落地 `main`（`f504897` + Tier 1 `style_pool.rs` 零中圆点修复 `16d29d7`）。全栈 `npm run verify` 全绿；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（`tune_active_doc` 隐藏轨道、`1440px` 收起态与抽屉展开、`1680px` 常驻轨道 + 上下文守卫 + `仅预览，绝不写入` 样板、做法 1 纯净 B 剔除提示、`edit_saved_template` 展开态及零 `·`、`0/0/0` errors，完整证据见 `.agent-acceptance/2026-12-11-E10-T02/report.md`）全部通过。

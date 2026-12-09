# E10：样式工作室重构 Phase 1 — 任务分态工作台、纵向剪辑轨与批量样式认领

- **主任务 ID**：`E10`
- **所属里程碑**：M3（Style Studio Refactor Phase 1）
- **前置依赖**：[E09](../../archive/2026-12-E09-template-studio-dual-compare-and-fields/EPIC.md)（已归档至 `archive/`；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **视觉定稿参考**：`.stitch/designs/05-studio-ab-zoning-fields.png`、`.stitch/designs/06-studio-expanded-rail-global-styles.png`、`.stitch/designs/07-studio-batch-style-claim-modal.png`

---

## 1. 目标与用户价值

完成 OneDoc 样式工作室（Style Studio）全量重构的 **Phase 1（工作台壳体与极致减噪基础）**，先在不改动 `.od` / ODXML / 13 Agent 工具底盘的前提下，将用户每天高频交互的入口分态、空间结构、样式匹配认领与外发脱敏检查一次性收敛到清爽终版形态：
1. **任务驱动入口分态与顶栏对象标识**：
   - 彻底废弃含混的「保存 / 应用」与常驻左侧模板栏，顶栏清晰标出当前正在编辑的是 `当前文档` 还是 `模板库 / <模板名>`，通过顶栏可搜索模板切换器（带未保存草稿保护）与「模板库管理」弹窗完成管理；
   - 按进入意图区分默认画布：`from_exemplar` / `attach_exemplar` / `browse_builtin` 默认 `A | B` 常驻双栏（`< 1280px` 极窄屏自动降级为 `A / B` 切换）；`edit_saved_template`（未挂接范文）默认显示 B 栏并提供 `[挂接参考范文]`；`tune_active_doc` 单栏渲染当前 `.od` 阅读位置真值预览（绝不展示内置范文），提供 `[对比修改前]` 快照双栏与 `[转入编辑模板母版]` 入口，主按钮为 `仅应用到本文档`。
2. **极致减噪与零开关 A|B 锚定（做法 1 纯净 B 画布）**：
   - 彻底移除显式 `正文解绑` / `手动配页` / `锚点联动` / `局部快速预览` 控件及所有同步滚动开关；A/B 各自自由滚动互不抢夺，点选 B 栏有对应内容的片段定位一次，并由右下角 `[对齐到当前片段]` 一键找回，渲染调度转向视口邻近页优先渲染 + 后台补全与 `正在更新` 轻量态；
   - B 栏纸面与页缝 100% 纯净零 DOM 叠加层，仅当主动点击某已剔除片段时在 B 画布外顶部静态提示「`「<片段名>（原第 X–Y 页）」已剔除，不会进入模板`」；
   - 工作室 UI 文案严格清零无意义描述词（如「所见即所得 · 净版输出」「快捷键 1/2/3」）及中圆点 `·` 分隔符。
3. **双态左侧纵向视频剪辑轨与极简 2-Tab 右侧检查器**：
   - 废弃底部横向 `StudioZonePickerPanel`，改用与文档同轴的**左侧双态纵向结构轨**：常规屏（`< 1680px`）默认收起为贴合 A 栏左缘的 `20–28px` 缩略色带，宽屏（`>= 1680px`）默认展开或点击展开/钉住为 `220–240px` **NLE 纵向视频剪辑轨**（页码刻度尺 + 播放头引导线 + 凹槽轨道 + 按页比例片段块 + 顶部独立「页眉与页脚（按节）」分组 + 可搜索折叠大纲）；
   - 右侧检查器收窄至 `~320px` 且仅保留 **`当前片段 | 全局样式`** 2 个 Tab（撤掉「初始与常用内容」与多余包装 Tab），保持上下文守卫（在「全局样式」调样式时点击预览绝不强行切走 Tab）；划区态 B 栏正文紧凑占位，切入「全局样式」自动在一个代表性正文位展开带 `仅预览，绝不写入` 水印的排版样板（调编号至少连展两项）。
4. **草稿即时生效、宽屏「批量匹配 / 认领范文样式」大弹窗与双编号交付门禁**：
   - 导入范文自动提取并立即作用于可撤销草稿，画布顶部展示可关闭非阻断摘要条；
   - 宽屏批量认领弹窗支持左池可视化范文样式卡片 × 右槽 OneDoc 核心角色（至少区分 `表格表头` 与 `表格正文`）、拖拽 + 点击双通路、一对多独立派生、多对一唯一 `★ 主外观`、缺失角色标明沿用预设、增量更新保护已有手工微调与整批撤销；主界面角色行就地提供 `来源：范文样式 X ▾`；
   - 确认存在双编号冲突时允许暂存草稿，但在「保存到模板库 / 应用到本文档 / 发布」前拦截确认一次（用模板编号 / 用 OneDoc 编号 / 仅存草稿不发布）。
5. **本地保存静默、仅外发轻量脱敏检查**：
   - 取消日常本地保存的泄露检查阻断弹窗（依靠纵向结构轨待核角标提示），仅在「导出 / 分享 `.odtpl`」时对实际生成包自动核验固定区残留字面、页眉页脚、图片与文档属性，无风险静默放行，有风险拦截确认。

---

## 2. 子任务依赖图与拆解表

```text
E09 ─┬─► T01 [feat] 任务分态壳体、顶栏模板切换器、零开关 A|B 与 B 栏纯净画布
     │     │
     │     ├─► T02 [feat] 左侧双态纵向剪辑轨、2-Tab 检查器与语境样板
     │     │     │
     │     │     ▼
     │     │   T04 [feat] 草稿自动匹配条、批量样式认领大弹窗与双编号交付门禁
     │     │     ▲
     │     └─► T05 [feat] 取消本地阻断弹窗与导出 .odtpl 轻量脱敏核验
     │
     └─► T03 [feat] 范文样式池、多对一/一对多映射、手调保护与双编号对比后端契约
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E10-T01` | `[feat]` | `E09` | 任务分态工作台、顶栏模板切换与管理弹窗、零开关 A\|B 自由滚动及做法 1 纯净 B 画布 | [T01-feat-task-mode-shell-switcher-and-noise-reduction.md](./T01-feat-task-mode-shell-switcher-and-noise-reduction.md) |
| `E10-T02` | `[feat]` | `E10-T01` | 左侧双态纵向视频剪辑轨、极简 2-Tab 检查器、上下文守卫与语境样板水印 | [T02-feat-vertical-nle-rail-and-two-tab-inspector.md](./T02-feat-vertical-nle-rail-and-two-tab-inspector.md) |
| `E10-T03` | `[feat]` | `E09` | 范文样式池可视化摘要、一对多/多对一认领模型、手调增量保护与双编号对比后端契约 | [T03-feat-exemplar-style-pool-and-claim-backend.md](./T03-feat-exemplar-style-pool-and-claim-backend.md) |
| `E10-T04` | `[feat]` | `E10-T02`, `E10-T03` | 草稿即时生效摘要条、宽屏「批量匹配 / 认领范文样式」大弹窗与双编号交付门禁 | [T04-feat-batch-style-claim-modal-and-double-numbering-gate.md](./T04-feat-batch-style-claim-modal-and-double-numbering-gate.md) |
| `E10-T05` | `[feat]` | `E10-T01` | 取消日常本地保存泄露弹窗，收敛为仅导出/分享 `.odtpl` 时对生成包轻量脱敏核验 | [T05-feat-export-only-lightweight-leak-check.md](./T05-feat-export-only-lightweight-leak-check.md) |

---

## 3. 跨边界红线与归档标准

- **不跨期红线**：`E10`（Phase 1）严格停留在现有单正文插槽与现行 `.od` / ODXML / 13 Agent 工具契约之内；**严禁在 UI 上暴露任何伪可保存的第二正文区**（留待 `E11` 明确单槽边界后在 `E12` 全栈升级）。
- **工程铁律**：遵守 `AGENTS.md`（单文件 `<= 800` 物理行、Rust 5 层 DAG 与前端 `check:cycles` 零循环、zero-`null` IPC DTO、Rust `generate_handler!` 与 TS `invoke()` 精确一致、零遗留死代码与永久垫片、不可修改 `compute_style_hash` 与 16 个 ODXML 夹具）。
- **归档退出条件**：`T01`–`T05` 在 [BOARD.md](../../BOARD.md) 全部达 `DONE`，`npm run verify` 全绿，完成 **Tier 2** 桌面端实机全链路验收（覆盖三种进入意图、`1440px`/`1680px`/`<1280px` 视口响应、纵向剪辑轨折展、批量样式认领一对多/多对一、双编号交付门禁与导出脱敏检查），通过 `git mv` 归档至 `archive/<YYYY-MM>-E10-style-studio-shell-and-style-claim/`。

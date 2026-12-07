# E09：模板工作室 1:1 双真值对比、可视化划区与固定区字段标注（M2/M3 Template Studio Compare & Fields）

- **主任务 ID**：`E09`
- **所属里程碑**：M2 / M3
- **前置依赖**：[E08](../../archive/2026-12-E08-odtpl-and-template-studio-core/EPIC.md)、[E03](../../archive/2026-12-E03-layout-map-and-sync/EPIC.md)（动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **展开条件**：待 `E08` 全屏模板工作室底座与 `E03` `LayoutMap` 书签映射落地后，按实测接口拆建 `T01`–`T04` 规格文件与 `Handoff`，并在 [BOARD.md](../../BOARD.md) 登记子任务行及将本主任务置为 `TODO`

---

## 1. 目标与用户价值

在 [E08](../../archive/2026-12-E08-odtpl-and-template-studio-core/EPIC.md) 统一 `.odtpl` 模型与全屏工作台底座、以及 [E03](../../archive/2026-12-E03-layout-map-and-sync/EPIC.md) 打通 `LayoutMap` 精准页锚后，按多模型评审终局方案交付完整的「导入 Word → 1:1 双真值对照划区 → 一键标字段 → 一步新建 `.od` 进入 AI 编辑」端到端闭环：
1. **1:1 双真值实时对比画布（`P2-A`）**：
   - 明确诚实产品契约：**同引擎下固定区追求像素级保真，正文区核对样式角色映射与实际转换输出**，强制呈现正文转换损耗诊断清单与页数差徽标；
   - 后端落地受控可清理的 `TemplateStudioSessionManager` 草稿渲染会话（不预先入库或建 `.od`）；左栏源 `.docx` 保持零字节改动复用 `RenderCache`（维持 `fields=None`）；
   - `800ms` 停手防抖采用 **Coalesce-Only** 调度（只替换 `pending_by_key` 排队槽 + 按 revision 拒收旧结果，普通微调绝不强杀热驻 COM 进程），配合旧 PDF 双缓冲不闪白、基于实测耗时的慢文档自动降档手动全篇刷新（可选明标范围且隐藏页差结论的局部快速预览）、三档渲染降级（Word/WPS 真值 → LibreOffice 非 Word 提示 → HTML 近似；OLE2 `.doc/.dot` 无引擎无缓存提示另存 `.docx`）；
   - 左右页数相等时页号与页内比例 1:1 锁定；页数不等时显示页数差、独立分页前置固定区锁定、正文区默认解绑并支持手动配页或复用 `E03` `LayoutMap` 标题/块锚点联动，任何比例滚动明标「近似」。
2. **智能可视化划区与新建 `.od` 闭环（`P2-B`）**：
   - 后端新增只读 `inspect_docx_body_structure` 返回顶层分段分组（按节/分页/标题）、合法切点与禁选原因；首期坚持单连续顶层正文槽（`UserTopLevelRange` + `StyleOnly` 全篇仅保留样式与页眉页脚）；
   - `template_pkg/body_flow.rs::validate_zone_boundaries` 与固定区净化器共用同一可裁剪书签 ID 集，成对移除确无保留内容引用（须同时核查 `REF`/`PAGEREF` 与 `w:hyperlink/@w:anchor`）的 `_GoBack`/`_Hlk*` 隐藏书签（有引用或不确定时继续拒绝跨界）；按真实 `TOC` 域指令（`StaleToc`）提示目录归入正文槽重建 `<od-toc/>`；
   - 直接复用 `E03` `LayoutMap` 实现点击结构分组精准跳转原文档对应 PDF 页；支持已有 `{{...}}`/`DOCPROPERTY` 巡检；
   - 落地「保存模板后一步直达新建 `.od` 并进入 AI 编辑」（次要「仅保存模板」）：按场景区分主 CTA，前置补齐 `isDirty` 走 `UnsavedChangesModal` 守卫（取消或失败保留已存模板不强切）、无工作区弹窗选目录或降级、文件名自动递增去重避 `[ALREADY_EXISTS]`、按刚提交确切版本创建并消除 `fileCreationService.ts` 空大纲硬编码注入 `"引言"`，且新文档激活成功后才打开 AI 面板、绝不自动发送源稿。
3. **`L1` 结构化固定区文本视图划词改写与 `E03`/`E05` 深化联动（`P3`）**：
   - 先以独立 `[refactor]` PR 将无业务依赖的纯 XML run 边界原语从 `L2 docx_compiler/field_xml.rs` 下沉至 `L0 common::xml`，严守 Rust 5 层 DAG（零 `L1→L2` / `L1→L1`）；
   - 在 `L1 template_pkg` 实现坐标级固定区字段改写器（支持跨 `<w:r>` 保留首 `rPr` 单实例改写、重复 `____` 消歧、禁止跨越域/超链接/单元格），与右侧**固定区结构化文本视图**划词补标、默认未勾选的启发式占位词候选扫描对接（**严禁在 PDF Canvas 上划词反写 OOXML**）；
   - `mc:AlternateContent` 必须 `Choice` 与 `Fallback` 成对同步改写并在提交前重扫断言 `has_fallback_coverage`（无法配对时拒绝自动改写，引导走「在 Word 中微调固定区」逃生舱）；联动 `E05` AST 保真提升及（若用户选择 `U3-B`）Mode B 文档私有分叉路径。

---

## 2. 计划拆分范围（展开时按独立纯 PR 建档 `T01`–`T04`）

```text
(E08 + E03) ─┬─► P2-A [feat] Draft 真值会话、双真值对比画布与页数差/锚点同步
             │      │
             │      ▼
             ├─► P2-B [feat] 智能划区、_GoBack/TOC 一致裁剪、E03 跳页与保存新建 .od 闭环
             │
             └─► P3-A [refactor] 纯 XML run 边界原语下沉至 L0 common::xml
                    │
                    ▼
                 P3-B [feat] L1 坐标级固定区字段改写、mc:AlternateContent 成对同步与结构化划词 UI
```

1. **`T01 [feat]` Draft 真值对比引擎与双栏画布（`P2-A`）**：
   - `render_service` 新增受控可清理 `TemplateStudioSessionManager` 与草稿渲染请求路由（Coalesce-Only + revision 过期拒收 + 左侧零改动 `RenderCache` 复用）；
   - 前端双栏同步/解绑配页控制器、慢文档自动降档手动全篇刷新、转换损耗诊断清单、1280px 双栏/单画布 A-B 自适应与无引擎三档降级 UI。
2. **`T02 [feat]` 智能划区、后端一致书签裁剪、已有字段巡检与新建 `.od` 闭环（`P2-B`）**：
   - `inspect_docx_body_structure` + `body_flow.rs` / 净化器共用无引用 `_GoBack`/`_Hlk*` 裁剪集 + `StaleToc` 提示 + `UserTopLevelRange`/`StyleOnly` 实时切换；
   - 接入 `E03` `LayoutMap` 点击分组定位原 PDF 页与已有 `{{}}`/`DOCPROPERTY` 只读巡检；保存直达新建 `.od` 全守卫链路与移除硬编码 `"引言"`。
3. **`T03 [refactor]` 纯 XML run 边界原语下沉 `L0 common::xml`（`P3-A`）**：
   - 从 `L2 docx_compiler/field_xml.rs` 提取纯 XML run/文本切片基础原语至 `L0 common::xml`，零行为变化，全量回归验证。
4. **`T04 [feat]` `L1` 固定区坐标改写器与结构化划词补标（`P3-B`）**：
   - 启发式候选扫描（默认不勾选）+ 右栏固定区结构化文本视图手工划词 + 坐标级单实例 `{{key}}` 改写 + `mc:AlternateContent` 成对同步与 `has_fallback_coverage` 强校验；按 `U3` 决策联动 `E05` 能力。

---

## 3. 跨边界红线、待确认产品偏好与归档标准

- **不可触碰红线**：遵循 `AGENTS.md`（Rust 5 层 DAG 零 `L1→L2`、前端 `check:cycles` 零循环、800 物理行上限、`w:body` 发射顺序与 16 个 ODXML 夹具不动）；严禁在普通微调时抢杀热驻 COM 进程；严禁在 PDF Canvas 上直接划词改写 OOXML；严禁仅改 `Choice` 而遗漏 `Fallback`。
- **已记录的用户默认偏好（`U3`，落位 `P3-B`）**：默认采用 **选项 A（保持心智极简）**——Mode B 修改样式走 `overrides.json`，修改结构走「更新模板库 / 另存为新模板」，不增设无库归属的文档私有分叉壳（若用户后续确认选择选项 B，可在 `T04` 展开时补入私有分叉规格）。
- **归档退出条件**：展开后 `T01`–`T04` 在 [BOARD.md](../../BOARD.md) 全部达 `DONE`，`npm run verify` 全绿，完成 **Tier 2** 全链路实机验收（涵盖公文、25+ 页标书、纯样式报告及跨 run / 重复 `____` / 非对称文本框 Word/WPS 实机回读），通过 `git mv` 归档至 `archive/<YYYY-MM>-E09-template-studio-dual-compare-and-fields/`。

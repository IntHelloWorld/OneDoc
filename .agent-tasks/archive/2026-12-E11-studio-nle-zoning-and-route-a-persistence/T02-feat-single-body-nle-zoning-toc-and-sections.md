# E11-T02：`[feat]` 单正文会话无损剪辑：拆合手势、TOC/分节符语义与 `StyleOnly`

- **子任务 ID**：`E11-T02`
- **所属主任务**：[E11-studio-nle-zoning-and-route-a-persistence](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E11-T01`

---

## 1. 目标与背景

围绕当前单正文插槽，把划区交互从「缩放 + 常驻切刀模式」升级为符合文档直觉的**单次会话内 100% 无损剪辑工作流**：选中与改态彻底分离、段间悬浮拆合与边界拖柄、自动目录（TOC）与分节符（`<w:sectPr>`）结构语义、自然语言不可拆原因与最近合法切点提示、以及一键 `StyleOnly`（仅提取样式）。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/{body_structure.rs,body_flow.rs,zoning_prune_tests.rs}`：
  - 为每个片段与边界输出完整 `<w:sectPr>` 节语义（页码格式/起始值重启、页眉页脚变更标记），确保剔除含节符片段时自动保留后续节的版式/节属性语义；
  - 完善边界约束诊断：不可拆边界返回自然语言原因（如 `表格需整体保留`、`复杂域不可拆`）及 `nearestLegalCutIndex`；
  - 准确识别 `TOC` 域并输出默认建议转换为 `<od-toc/>` 动态目录的状态（保留静态目录时带出「页码不会随新文档更新」警示）。
- `src-tauri/src/models/template_studio.rs`（Zero-`null` DTO 扩展）
- `src/components/style-studio/{useStudioZoning.ts,StudioDualComparePane.tsx,StudioVerticalTrackRail.tsx,StudioTrackClipCard.tsx}`：
  - 废除常驻切刀模式；在 A 栏段间缝隙与展开后的左侧纵向剪辑轨列表项悬浮显示 `✂ 在此处拆分` / `从此段开始`，右键菜单提供 `在此段后拆分` 与 `与上/下段合并`，同时保留片段边界拖柄作熟练者快捷方式；
  - **选中与改态彻底分离**：单击片段仅选中与定位，严禁切换三态；统一由右侧「当前片段」分段按钮 `[ 固定 | 正文 | 剔除 ]`、片段独立状态徽标下拉、右键菜单、快捷键 `1 / 2 / 3` 及 `Shift / Ctrl` 多选批量完成；
  - 拖拽切割线时本地叠加层即时跟手，跨节拖拽显示强磁吸提示与警告；松手后 B 栏保留上一帧并显示 `正在更新` 异步重编态；当缺少定位坐标或本地 Word/WPS 不可用时退回结构列表操作，绝不绘制伪精确切线；
  - 提供一键 `仅提取样式`（`StyleOnly`）导入意图/预设（单空白正文 + 提取样式，无需逐段点剔除）；
  - 单正文硬约束拦截：若用户试图标定第二段不连续可编辑正文，清晰提示单正文槽限制并阻止产生伪多正文态。
- `src/components/style-studio/__tests__/studioZoningAndCreateOd.test.tsx`
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`、`docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **选中与改态彻底分离 + 会话无损恢复**：
   - 在单次工作室会话内，所有片段处于同一源结构索引中：剔除片段仍可随时通过左侧纵向结构轨、A 栏斜纹块或 B 栏顶部静态剔除条的 `恢复片段` 无损还原；
   - 单击仅聚焦片段并定位，绝不改变三态归属；批量改态支持 `Shift` 连续多选与 `Ctrl` 多选。
2. **文档直觉拆合与合法边界引导**：
   - A 栏段间悬浮呈现 `✂ 在此处拆分` / `从此段开始` 快捷条；展开的左轨同样支持在节点段间拆合及右键 `在此段后拆分` / `与上/下段合并`。
   - 遇到表格、跨复杂域、超链接或受保护结构导致的不可拆边界时，界面以自然语言说明原因（如「`表格需整体保留，已吸附到最近合法切点`」）并给出最近合法切点预览，不只展示孤立的锁图标。
3. **3 项 Word 结构语义闭环**：
   - **自动目录（TOC）**：左轨与 A 栏呈现专属目录图标，默认一键建议「转为 `<od-toc/>` 动态目录」；若用户显式选择保留静态目录，明确警示「静态目录页码不会随新文档更新」。
   - **分节符与页眉页脚变化（`<w:sectPr>`）**：左轨片段间与 A 栏显示显式分节分隔带（标注页码格式/重启与页眉变化）；拖拽边界经过分节符时提供强磁吸与跨节警示；当包含 `<w:sectPr>` 的片段被剔除时，后端净版裁剪自动继承/保留后续节的版式节属性语义不丢页边距/页眉配置。
   - **纯样式提取（`StyleOnly`）**：导入流程与顶栏/检查器提供一键「仅提取样式」模式，直接生成单空白正文槽 + 提取样式草稿。
4. **真值反馈与无引擎降级**：
   - 边界拖拽采用本地预览叠加层即时跟手，松手才触发异步重编（期间 B 栏保持上一帧并展示 `正在更新`）；无可用坐标或无 Word/WPS 引擎时隐藏伪精确切线并退回左轨列表拆合。

---

## 4. 验收标准与验证命令

- [x] Rust 测试 `zoning_prune_tests.rs` 等通过：含 `<w:sectPr>` 片段被剔除时后续节版式与页眉属性完整保留；受限边界返回自然语言原因与最近合法切点；TOC 识别与动态转换有效；单正文槽不连续多正文拦截正确。
- [x] 前端测试 `studioZoningAndCreateOd.test.tsx` 与 `studioSingleBodyNleZoning.test.tsx` 通过：单击不改态、分段/下拉/右键/`1 2 3`/`Shift+Ctrl` 批量改态、段间拆合、`StyleOnly` 一键转换、多正文拦截提示及无坐标时退回列表降级。
- [x] `npm run verify` 全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（含分节符磁吸告警、TOC 提示与动态转换、段间 `✂` 拆分/合并、剔除后从左轨或 B 栏提示恢复、`StyleOnly` 转换、零 console/IPC 错误），产物存于 `.agent-acceptance/<YYYY-MM>-E11-T02/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`Done (d90da9f)`
- **Claimed At**：`2026-12-13T00:08:00+08:00`
- **Branch / Base SHA / Worktree**：`main (merged --ff-only at d90da9f)`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0 on `verify/E11-T02` @ `d90da9f`) + Tier 1 live WebView2 CDP acceptance (`.agent-acceptance/2026-12-12-E11-T02/`, exit 0)
- **Blocker**：`-`
- **Next First Action**：Proceed to Wave 3 (`E11-T03` & `E11-T04`).
- **Decisions**：拖柄松手后保留上一帧 + `正在更新` 异步重编，绝不以“60fps 实时重编”作假承诺；缺失坐标时不画伪切线；前后端共同拦截任何在单正文连续区内部制造“已剔除”空洞的操作，保证单正文槽契约绝对一致。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E11-T02` 规格。
- `2026-12-13`：`t02-nle-zoning` 完成 Wave 2 Rust/前端实现与文档同步（`a923560`、`14e9918`、`1d55a3f`），并修复 `@reviewer` 指出的内段剔除一致性、拖柄边界夹紧与受保护 `<w:sectPr>`/`StyleOnly` 状态重置问题（`d90da9f`），`@reviewer` 复核 PASS；主检出 `npm run verify` 全绿（633 文件 `check:file-size` PASS、251 Rust 单测 + 20 Golden、66 FE 文件 / 395 用例、`INV-1..8` PASS）；**Tier 1** WebView2 CDP 对 `10-academic-thesis-report.docx` 实跑 PASS（产物 `.agent-acceptance/2026-12-12-E11-T02/`：单击只选中不改态、`1/2/3`/`Ctrl` 多选批量与单正文拦截、`g0` 边缘剔除与 B 栏 `正在更新`+`恢复片段`、右键拆分/合并、TOC 静态警告与转 `<od-toc/>`、`StyleOnly` 一键切换、UI 零 `·` 中点且运行期 errors = `0`）；`--ff-only` 合入 `main` 并清理分支。

# E10-T05：`[feat]` 本地静默保存与仅外发 `.odtpl` 轻量脱敏核验

- **子任务 ID**：`E10-T05`
- **所属主任务**：[E10-style-studio-shell-and-style-claim](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E10-T01`

---

## 1. 目标与背景

由于后续持久化方案确定彻底不落盘源范文正文与剔除区，日常在本地模板库保存模板时频繁弹出隐私泄露检查弹窗属于重度噪音打断。本子任务落地「**本地静默、外发轻量保留**」：取消本地保存时的泄露检查阻断弹窗（编辑期仅靠左侧结构轨待核角标提醒），仅在「导出 / 分享 `.odtpl`」动作上对**实际生成的 `.odtpl` 净包字节**执行轻量自动核验，无风险静默放行，有风险再弹出精简确认框。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/leak_audit.rs` & `src-tauri/src/commands/template_studio.rs`（及 `template_studio_audit_tests.rs`）：核验入口直接面向实际生成出的净版 `.odtpl` 压缩包（扫描固定区残留未标字段长字面文本、页眉页脚、内嵌图片清单、文档属性 `core.xml`/`app.xml`/`custom.xml`），去除对已剔除正文片段的无效误报
- `src/components/style-studio/{TemplateLeakAuditModal.tsx,useStyleStudioActions.ts,TemplateStudioOverlay.tsx}`：本地保存动作（`save_template` / `仅应用到本文档`）不再触发泄露检查阻断弹窗；仅在导出/分享 `.odtpl` 入口触发审计，若 `riskCount === 0` 则静默放行直接导出，若检出风险再渲染精简确认弹窗（清晰分类展示固定区残留文字 / 页眉页脚 / 图片 / 文档属性并支持一键清除元数据或放行）
- `src/components/style-studio/__tests__/templateStudioPreviewAndAudit.test.tsx`
- `docs/specs/STYLE_AND_OOXML.md`、`docs/architecture/FRONTEND_AND_STATE.md`

---

## 3. 详细技术规格

1. **本地保存路径静默化**：
   - 在工作室点击 `保存模板`、`保存为新模板` 或 `另存为我的模板` 时，不再阻断弹出 `TemplateLeakAuditModal`；未核候选的温和提示统一由左侧纵向结构轨角标与右侧检查器 `待核 N` 状态胶囊承担。
2. **导出 / 分享 `.odtpl` 时对实际生成包自动轻量核验**：
   - 用户触发「导出 .odtpl」或分享包流程时，先在后端临时构建实际净版 `.odtpl` 包体，再对其执行 `leak_audit` 扫描四类风险项：
     1. 固定区（含封皮/落款）内疑似未替换为 `{{key}}` 的残留字面实体或长段文本；
     2. 页眉页脚残留（含日期、单位、文档编号等）；
     3. `.odtpl` 内保留的媒体图片（提醒确认是否为非涉密机构 Logo/印章而非正文截图）；
     4. 文档属性元数据（`docProps/core.xml` 作者/单位、`app.xml` 公司名、`custom.xml`）。
   - **零风险静默放行**：四类均无命中时直接完成导出落盘并给出轻量成功反馈，零额外弹窗；有风险时拦截展示精简确认弹窗（支持勾选自动剥离作者/公司等文档属性后继续导出）。

---

## 4. 验收标准与验证命令

- [ ] Rust 测试 `template_studio_audit_tests.rs` / `leak_audit` 通过：针对实际生成的净版 `.odtpl` 准确检出固定区字面残留、页眉页脚、图片与文档属性，且对无风险净包返回零命中；已剔除区域内容不触发误报。
- [ ] 前端测试 `templateStudioPreviewAndAudit.test.tsx` 通过：本地保存零泄露弹窗阻断；导出 `.odtpl` 无风险时静默直出、有风险时准确拦截并支持去元数据后继续导出。
- [ ] `npm run verify` 全绿。
- [ ] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（验证本地保存静默、导出干净包静默直出、导出含属性/字面残留包弹窗拦截与放行），产物存于 `.agent-acceptance/<YYYY-MM-DD>-E10-T05/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `e9e73fb` (`ae0bd75` + `e9e73fb`) / `e:/Projects/OneDoc`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` + Tier 1 live WebView2 CDP acceptance (`2026-12-11`)
- **Blocker**：`-`
- **Next First Action**：Proceed to rebase, review, and land `E10-T02`.
- **Decisions**：外发核验必须针对最终净版 `.odtpl` 生成包而非源范文全量扫描；无风险必须静默放行。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E10-T05` 规格。
- `2026-12-11`：完成 `E10-T05` 后端净包 `docProps` + 四类泄露扫描与元数据剥离重构，解耦本地静默保存与仅导出 `.odtpl` 核验流程；经独立 `wave2-reviewer` 审校与二次复核 `APPROVE` 后 `--ff-only` 落地 `main`（`ae0bd75` + `e9e73fb`）。全栈 `npm run verify` 全绿；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（本地保存直出 `ModeB` 零阻断、风险包 `.odtpl` 导出四类弹窗拦截及带 `stripMetadata` 导出、净版包零风险静默直出，`0/0/0` console/page/network 与零 UI chrome `·`，完整证据见 `.agent-acceptance/2026-12-11-E10-T05/report.md`）全部通过。

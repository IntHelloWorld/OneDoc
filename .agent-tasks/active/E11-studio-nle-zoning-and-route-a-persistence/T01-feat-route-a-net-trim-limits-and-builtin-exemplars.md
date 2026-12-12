# E11-T01：`[feat]` 路线 A 净版物理裁剪落盘、`8 MiB / 64 文件` 预警与内置只读脱敏范文

- **子任务 ID**：`E11-T01`
- **所属主任务**：[E11-studio-nle-zoning-and-route-a-persistence](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E10`

---

## 1. 目标与背景

落地样式工作室重构的**持久化基石（路线 A）**：彻底禁止保存原始 Word 范文正文示例、剔除区或完整源 `.docx` 备份至本地模板库或导出 `.odtpl`；建立导入/划区阶段的净版体积与条目上限（`8 MiB / 64 文件`）提前预警；并为 4 个内置模板随应用资源提供只读官方脱敏标准范文，使内置模板浏览/派生与用户范文制作在交互上完全统一。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/{package.rs,sanitizer.rs,body_sanitize.rs,payload_limits.rs,mod.rs}`：确保保存/导出 `.odtpl` 时严格物理裁剪掉正文样本块与全部剔除区（仅保留 `净版固定区壳 + 分区定义 + 固定区字段 + 全局样式规范`），并新增 `estimate_odtpl_net_budget` 预估净版压缩包字节数与文件条目数（对标 `MAX_DOTX_ARCHIVE_BYTES = 8 MiB` 与 `MAX_DOTX_ENTRIES = 64`）
- `src-tauri/src/style_store/presets.rs` & 应用只读资源目录（如 `src-tauri/resources/builtin-exemplars/*.docx` 或编译期只读静态资源封装）：为 4 套内置预设附带官方脱敏标准范文（绝对不含任何隐私，禁止打入用户保存/导出的 `.odtpl`）
- `src-tauri/src/models/template_studio.rs` & `src-tauri/src/commands/template_studio.rs` & `src-tauri/src/lib.rs`：新增或扩展净版预算预估与内置范文只读加载命令（Zero-`null` DTO，同步 IPC 契约）
- `src/types/style.ts`、`src/lib/tauri/studioApi.ts`、`src/components/style-studio/{useStyleStudioDraft.ts,TemplateStudioOverlay.tsx}`：导入范文与划区变更时展示非阻断净版体积/文件数预警；浏览内置模板自动加载只读标准范文进入 A|B 剪辑台（主按钮 `另存为我的模板`）
- `src-tauri/tests/` & `tests/contracts/ipcContract.golden.test.ts`
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`、`docs/adr/0011-odtpl-unified-template-and-studio.md`、`AGENTS.md`（若调整命令数）

---

## 3. 详细技术规格

1. **路线 A 净版物理裁剪**：
   - 保存至本机模板库或导出 `.odtpl` 时，后端对工作会话文档执行物理裁剪：
     - 保留选定为**固定模板区**与页眉页脚的净版 XML 壳、分区元数据（固定区/单正文插槽边界）、字段占位符清单与全局样式规范；
     - **物理移除**所有正文样本内容与全部已剔除区片段（以及未被固定区引用的正文媒体/图片与关系项），确保落盘产物中既不存在原稿正文文本，也不存在任何“源基座备份包”。
   - 保持现有单正文插槽契约（`UserTopLevelRange` / `StyleOnly`），对多段分离正文提交显式拒绝并报错。
2. **`8 MiB / 64 文件` 提前预警**：
   - 新增/扩展预算预估函数 `estimate_odtpl_net_budget`：在导入范文完成或划区状态变更时，按当前保留的固定区 XML、字体/样式/主题及引用图片估算净版 `.odtpl` 体积与条目数；接近或超过 `8 MiB`（`80%` 黄色提醒、`> 100%` 红色阻断提示建议剔除大图/冗余页）或接近 `64` 文件时提前在工作台提示，无需等到点击「保存模板」才报错。
3. **4 套内置模板只读官方脱敏标准范文**：
   - 随应用打包 4 份不含任何敏感信息的官方标准脱敏范文 `.docx`（对应 4 套内置风格，随应用资源只读读取）；
   - 在工作室选择浏览任一内置模板时自动进入与用户范文一致的 A|B 双栏体验，点击 `另存为我的模板` 时按同样路线 A 规则生成用户净版模板（不将内置范文原始正文打入用户 `.odtpl`）。

---

## 4. 验收标准与验证命令

- [x] Rust 测试通过：构造含敏感正文段落、剔除页与大图片的 `.docx`，经路线 A 保存/导出后二进制解压遍历所有 XML/media，断言零正文样本与零剔除文本、媒体数量与 `8 MiB / 64 文件` 预算估算准确、4 套内置脱敏范文可无错加载并在另存后不带入正文。
- [x] IPC 契约测试与 `INV-1`–`INV-8` 全绿（Zero-`null` `Option<T>`、命令数量一致、`ADR-0011` 与 `STYLE_AND_OOXML.md` 同步更新路线 A 语义）。
- [x] `npm run verify` 全绿。
- [x] **Tier 1** `npm run tauri dev` WebView2 CDP 验收通过（核验导入大图范文提前预警、浏览内置模板呈现统一 A|B 双栏、保存后重开为净版单 B 态，零 console/IPC 错误），产物存于 `.agent-acceptance/<YYYY-MM>-E11-T01/`。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`Done (96b6fb8)`
- **Claimed At**：`2026-12-12T22:48:00+08:00`
- **Branch / Base SHA / Worktree**：`main (merged --ff-only at 96b6fb8)`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (exit 0) + Tier 1 live WebView2 CDP acceptance (`.agent-acceptance/2026-12-12-E11-T01/`, exit 0)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E11-T02`.
- **Decisions**：彻底执行路线 A（不设“发布版 vs 工程包”双格式，永不保存源基座）；净版预算在导入及划区时前置预警；4 套内置官方脱敏范文统一走 `StudioDualComparePane` A|B 剪辑流程，保存后立即转入净版单 B 态。

## 6. 进度日志（追加写）

- `2026-12-10`：根据样式工作室重构终版定案创建 `E11-T01` 规格。
- `2026-12-12`：`t01-route-a` 完成实现（`5b9df6a`、`994318a`）并修复 `@reviewer` 指出的后缀 `sectPr`/页眉页脚继承、内置导出泄露审计及会话切换残留问题（`96b6fb8`），`@reviewer` 复核 PASS；主检出 `npm run verify` 全绿（625 文件 `check:file-size` PASS、63 条 Tauri IPC 与 `INV-1..8` PASS、249 Rust 单测 + 20 Golden 全绿）；**Tier 1** WebView2 CDP 实跑验收 PASS（产物 `.agent-acceptance/2026-12-12-E11-T01/`：路线 A 保存 `.dotx` 零正文/剔除句泄露、`gov-gbt9704` 内置范文统一 A|B 另存转净版单 B、`>64` 条目预算超限拦截与 `>=75%` 预警横幅均实测通过，运行期 console/page/network errors = `0`）；`--ff-only` 合入 `main` 并清理任务分支。

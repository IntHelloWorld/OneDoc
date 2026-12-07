# E08：`.odtpl` 统一模板模型与全屏模板工作室底座（M2 Template Studio Core）

- **主任务 ID**：`E08`
- **所属里程碑**：M2
- **前置依赖**：`E04`（已归档至 `archive/`；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与用户价值

基于多模型架构评审终局定案，按照 **Plan A（`E08` → `E03` → `E09` → `E05`）** 优先打通统一模板心智与全屏模板工作室地基：
1. **唯一对外模板格式 `.odtpl` 与 `.ods` 彻底退役**：
   - 对外导入、导出、分享统一为 `.odtpl`（底层复用净化 OOXML `.dotx` ZIP 容器 + 单一受管 `customXml/item1.xml` 元数据），导入统一支持 `.doc` / `.docx` / `.dotx` / `.dot` / `.odtpl`。
   - 彻底移除 `.ods` 编解码（`style_store/{ods_codec.rs,store.rs}`、`template_pkg/migrate.rs`、6 个 `.ods` IPC 命令与旧 `localStorage` 迁移键），停止读取 `<app_data_dir>/styles/*.ods` 但绝不静默删除用户磁盘旧文件。
   - **严守既有协议红线**：保留 `.od` 内部 `manifest.json`/`style.json`/`overrides.json`/`template.dotx`（条目名不变）、`common/crypto.rs::compute_style_hash`、`style_store/{validation.rs,overrides.rs,presets.rs}`、16 个 ODXML Golden 夹具与本机内部 `<app_data_dir>/templates/<id>.dotx`（含 `_pinned/`）。4 套内置预设保持代码只读，仅在预览或分享时按需合成 `.odtpl`。
   - 分离**输入源 `.docx` 预算**（`32 MiB` 磁盘初值 + 独立项数/解压防炸弹限额）与**输出 `.odtpl` 预算**（严守 `8 MiB / 64 entries`），入口必须经 `scan_custom_xml_strict` / `read_dotx_entry_from_bytes` 校验恰好一个受管 `customXml` 元数据项。
2. **并发安全、净化补强与 OOXML 手术回写**：
   - 新增按模板 ID 串行锁与**整包 SHA-256 / `templateRevision` CAS 乐观锁**，将 `commit_dotx_upgrade_inner` 旧壳 pin 失败改为 fail-fast，并修复 `resolve_od_dotx_write_mode` 仅凭同 `shellHash` 跳过纯元数据升级嵌入的缺陷。
   - 净化器补强剔除 `w:docVars`、`w:vanish` 隐藏文字与无关第三方自定义属性；全局收紧 `template_pkg/payload_limits.rs::validate_template_skeleton` 为仅允许 `DocBlock::Heading` 或空大纲 `[]`（开发期不保留旧骨架读兼容；`validate_template_snippets` 仍保留纯文本/表格片段）。
   - 严守 Rust 5 层 DAG（**`L4 commands/template_ops.rs` 编排 `L2 docx_compiler` 手术补丁 → `L1 template_pkg` 重扫打包**），将 Mode A 样式与正文槽位 `sectPr` 微调真实回写至 `.odtpl` 内部 OOXML（同步修复 `save_document_as_dotx_template_inner` 未回写缺陷），保护原生 `word/numbering.xml`、封面节版心与复杂图文页眉。
3. **全屏模板工作室、单栏真值预览与入口收口**：
   - 以视口级按需挂载 `TemplateStudioOverlay`（`z-40`，不进 `ModalDialog` 栈）统一收口顶栏、侧边栏与外部预览栏「提取样式」入口，打开期间短路全局快捷键并挂起底层 `useLiveOdTruthRender`，仅通过「返回工作区」带草稿守卫退出，适配 1280–1440px 响应式宽度。
   - 严格保持 `DocxConvertModal` + `StyleRoleMappingModal(mode="convert")` 独立处理「保留完整正文转 `.od`」。
   - 用 `render_service` + `PdfJsSurface` 单栏真值预览（含三档引擎降级提示）取代旧 HTML `StyleSpecimenPreview` 假样张，落地保存前显式泄露审查与 Mode B 拆分确认流。

### 明确范围裁剪（留待 `E03` 落地后由 `E09` 与按需 `E05` 承接）
- **1:1 双栏真值对比、可视化智能划区与保存直达新建 `.od`**：移交 [E09](../E09-template-studio-dual-compare-and-fields/EPIC.md) 在 `E03` `LayoutMap` 落地后一步到位实现，避免一次性过渡跳页代码返工。
- **`L1` 结构化固定区文本视图划词补标（含 `mc:AlternateContent` 双分支成对改写）**：移交 `E09` 后期交付，降低长尾 OOXML 边界回归风险。
- **高阶版式控件（`docGrid` / 水印 / `STYLEREF`）与正文表达力补强**：留在 `E05` 按需门控池，于 `E08` 工作室右栏检查器之上增量扩展。

---

## 2. 子任务依赖图与拆解表

```text
(E04) ─► T01 [docs] ADR-0011 与 ADR-0008 取代声明
            │
            ▼
         T02 [feat] 统一 .odtpl、退役 .ods (56→50) 与双 ZIP 预算/严校验
            │
            ▼
         T03 [fix] 整包 CAS 乐观锁、pin fail-fast、净化补强与标题白名单
            │
            ▼
         T04 [feat] L4→L2→L1 Mode A/B OOXML 样式回写与保存前泄露审查后端
            │
            ▼
         T05 [feat] 全屏 TemplateStudioOverlay、入口收口与单栏真值预览闭环
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E08-T01` | `[docs]` | `E04` | 新增 `ADR-0011` 锁定 `.odtpl` 统一模型与 Plan A 分期边界，修订 `ADR-0008` 状态 | [T01-docs-adr-0011-odtpl-and-studio.md](./T01-docs-adr-0011-odtpl-and-studio.md) |
| `E08-T02` | `[feat]` | `E08-T01` | 退役 `.ods` 编解码/迁移与 6 条旧命令（56→50），落地 `.odtpl` 受管校验与源稿/成品双 ZIP 预算 | [T02-feat-odtpl-format-and-retire-ods.md](./T02-feat-odtpl-format-and-retire-ods.md) |
| `E08-T03` | `[fix]` | `E08-T02` | 按 ID 串行整包 CAS 乐观锁、pin fail-fast、元数据升级嵌入修复、`w:docVars`/`w:vanish` 净化与标题白名单 | [T03-fix-template-cas-lock-and-sanitizer.md](./T03-fix-template-cas-lock-and-sanitizer.md) |
| `E08-T04` | `[feat]` | `E08-T03` | `L4→L2→L1` Mode A/B 样式/版心 OOXML 手术回写、原生结构保护与泄露审查/拆分确认 IPC | [T04-feat-ooxml-style-bake-and-leak-audit.md](./T04-feat-ooxml-style-bake-and-leak-audit.md) |
| `E08-T05` | `[feat]` | `E08-T04` | 全屏 `TemplateStudioOverlay`、入口收口、已有模板单栏真值预览、泄露审查 UI 与 Mode B 拆分确认 | [T05-feat-fullscreen-studio-and-single-preview.md](./T05-feat-fullscreen-studio-and-single-preview.md) |

---

## 3. 跨边界红线、待确认产品偏好与归档标准

### 工程红线
- **纯 Rust 与依赖分层**：严守纯 Rust 零 C/C++ 依赖（`ADR-0002`）；严守 Rust 5 层 DAG（禁止 `L1 template_pkg → L2 docx_compiler` 或同层横向 `L1→L1`），回写编排限定在 `L4 commands/template_ops.rs`；前端严守 `npm run check:cycles` 零循环/零跨 feature 违规，单文件物理行数 `<= 800`。
- **既有契约保护**：`compute_style_hash`（Canonical JSON + SHA-256）、`.od` 内部 `style.json`/`overrides.json`/`template.dotx`、16 个 ODXML Golden 夹具、Zero-`null` IPC DTO 及 13 个 `DocBlock` / Agent 工具均不得意外改动；命令数变更（56→50）须同步更新 `INV-1` 与 SSOT 文档。
- **单类型 PR 纪律**：`T01`–`T05` 严格按 `[docs]`/`[feat]`/`[fix]` 拆建独立 `task/<id>-<slug>` 分支验证落地。

### 已记录的用户默认偏好（可在实施前或过程中随时调整）
- **`U1`（单栏真值预览默认视图，落位 `T05`）**：默认采用 **选项 A（真实内容优先）**——模板含固定区或大纲时默认显示固定区 + 真实初始大纲，纯样式且空大纲时自动切带水印合成样张；支持一键切换选项 B（合成样张优先），样张均绝不入包。
- **`U2`（无标题单页表格骨架边界，落位 `T03` — 用户已拍板）**：全局收紧 `template_pkg/payload_limits.rs::validate_template_skeleton` 为仅允许标题纲要（`DocBlock::Heading`）或空大纲 `[]`，当前处于内部开发期不保留旧 `.od` 骨架读兼容，并同步更新 `pin_and_payload_tests.rs`。

### 归档退出条件
- `T01`–`T05` 在 [BOARD.md](../../BOARD.md) 全部达 `DONE`，`npm run verify`（含 `INV-1`–`INV-8`）全绿。
- 完成 **Tier 2** Windows 桌面实机验收（产物存 gitignored `.agent-acceptance/<YYYY-MM-DD>-E08/`）：验证 1280×720 全屏工作台响应式布局、全局快捷键与后台渲染隔离、Mode A 样式/版心回写后重开及 Word 16.0 / WPS 12.1 打开一致、分享前泄露审查拦截、历史 `.od`（含 `.ods` 时期文档与旧 `template.dotx` 文档）零回归。
- 归档时通过 `git mv .agent-tasks/active/E08-odtpl-and-template-studio-core .agent-tasks/archive/<YYYY-MM>-E08-odtpl-and-template-studio-core` 并同步移除 `BOARD.md` 相关行。

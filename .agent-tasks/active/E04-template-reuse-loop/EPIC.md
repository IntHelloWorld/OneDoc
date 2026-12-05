# E04：`.dotx` 模板复用闭环（插槽、DOCPROPERTY、骨架、自定义角色）（M2 Template Reuse Track）

- **主任务 ID**：`E04`
- **所属里程碑**：M2
- **前置依赖**：`E01-T05`, `E02-T06`（动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）
- **展开条件**：待 `E02-T06` 收口后，拆建 `T01`–`T03` 规格文件与 `Handoff`，并在 [BOARD.md](../../BOARD.md) 登记子任务行及将本主任务改为 `TODO`

---

## 1. 目标与用户价值

在 `E02` 打通 `.dotx` 样式/页眉/网格保留的基础上，补齐“为大部分业务文档构造并**反复复用**模板”的完整工作流：
1. **封面/版头/版记插槽（`prefix` / `suffix`） + 原生 `DOCPROPERTY` 字段**：真实合同、标书、论文、公文拥有复杂封面、红头、签署栏和元数据变量（文号、密级、项目名、甲方、日期）。全部复用原生 `docProps` + `DOCPROPERTY` 域与 `sdt`/`{{body}}` 插槽，在编辑画布里以锁定“版框带 + 字段表单”无痛填写。
2. **模板骨架与可插片段（`skeleton` + `snippets`）**：支持“按模板新建（预填章节骨架与字段）”、“从当前 `.od` 另存为模板”、“在 Word 中编辑模板后热重载”以及插入投标函/授权书/签署表等常用片段。
3. **自定义命名角色 `<p role="...">`**：让主送机关、落款、附件说明、条款正文、版记等专属角色既不爆炸扩展 `DocBlock` 枚举，又能被模板样式与 `docLinter` 严格校验。

---

## 2. 计划拆分范围（待展开时建档 `T01`–`T03`）

```text
(E02-T06) ──┬─► P1 [feat] prefix/suffix 正文插槽 + DOCPROPERTY + <fields> + 版框带 (需 E01-T05，无真值降级 docx-preview)
            │         │
            │         ▼
            │   P2 [feat] skeleton.xml + snippets 片段库 + 另存/Word 往返模板流
            │
            └─► P3 [feat] ODXML <p role="..."> + StyleProfile.roles + docLinter 预检
```

1. **`P1 [feat]` 正文插槽（`prefix`/`suffix`）、原生 `DOCPROPERTY` 字段与画布版框带（前置依赖：`E02-T06`, `E01-T05`）**：
   - `template_pkg/` & `docx_inspector/shell_import.rs`：识别 `{{body}}` 占位或 `<w:sdt w:tag="od:body">` 将 `w:body` 切分为 `prefix`（保留内部如封面无页眉的 inline `sectPr`）与 `suffix`，支持导入界面点选正文起止边界；导入期识别 `prefix` 中旧 `TOC`/`REF`/`PAGEREF` 域及“目录/摘要”引导段落转为 `skeleton` 并剥除，防正文残余旧书签。
   - 跨 run 合并识别同一 `<w:p>` 内 `{{key}}`（保留首 run `rPr` 转写为原生 `DOCPROPERTY <key>` 域），结合 `sdt` 与 `docProps/custom.xml` 生成字段 schema；`assembler.rs` 按 `prefix + BodyFragment + suffix + 末节 sectPr` 组装并确定性写出 `docProps/core.xml` / `custom.xml` 与全包域缓存文本。
   - `DocDocument` 新增可选 `fields?: Record<string, string>` + ODXML `<fields>` / 内联 `<field key="..."/>` + **ODXML Golden Fixture `17-document-fields.xml`**（无 `fields` 时省略，1–16 号夹具字节不变）；前端增加锁定 `CoverChromeBand`（`(shellHash, fieldsHash)` 缓存真值/近似位图）与 `DocumentFieldsForm` 热点跳转/校验。
2. **`P2 [feat]` `skeleton.xml` 模板骨架、`snippets` 片段库与 Word 往返流（前置依赖：`P1`）**：
   - 在 `.dotx` `customXml/` 读写经 ODXML 严格解析 + `imagePolicy` 校验的 `skeleton.xml` 与 `snippets/*.xml`；支持当前 `.od` + Shell 另存为 `<app_data_dir>/templates/*.dotx`；实现「按模板新建文档向导」、「Snippet Picker 片段插入器」以及「在 Word 中编辑模板后一键重载 + `templateUpgradeBanner`」。
   - 若新增模板查询/新建 IPC，同步 `verify-docs.mjs --write`、`IPC_AND_SIDECAR_RPC.md` 并严守 `INV-6`（不新增未受控 `localStorage` 键）。
3. **`P3 [feat]` ODXML `<p role="...">` 自定义命名角色与导出预检阻断（前置依赖：`E02-T06`）**：
   - `Paragraph` 新增可选 `role?: string`（`^[A-Za-z][A-Za-z0-9_-]{0,47}$`，read-lenient/write-strict，无 `role` 不输出保证 1–17 夹具不变）+ **ODXML Golden Fixture `18-paragraph-custom-role.xml`**；`StyleProfile` 新增可选 `roles?: Record<string, { styleName?: string; spec: TextStyleSpec }>`（同步 `is_known_optional_style_pointer`）；`body_emitter.rs` 与 `cssMapper` 按 `roles` 映射到原生 `<w:pStyle>`；`docLinter.ts` 增加未知 `role` 与双重编号导出预检规则。

---

## 3. 跨边界红线与归档标准

- **不新增第 16 个 Agent 工具**：`DocBlock` 保持 13 变体（`INV-3`），`<fields>` 挂于 `DocDocument` 而非新块类型，`od_read`/`od_edit`/`od_write` 直接操纵 `<fields>`、`<field/>` 与 `<p role="...">`，同步更新 `OD_FORMAT_AND_ODXML.md`、`STYLE_AND_OOXML.md`、`AGENT_TOOLS_AND_LINTER.md`。
- **Shell 导入隔离规则**：封面/前置区域内指向正文的旧 `TOC`/`REF`/`PAGEREF` 域必须在导入期清洗或转入 `skeleton`，绝不把陈旧书签带入正文区。
- **归档退出条件**：展开后的全部子任务在 `BOARD.md` 均达 `DONE`，`npm run verify` 全绿，真实带封面/字段/签署表的标书与公文 `.dotx` 模板完成全流程复用验收；归档时整目录移至 `archive/<YYYY-MM>-E04-template-reuse-loop/`。

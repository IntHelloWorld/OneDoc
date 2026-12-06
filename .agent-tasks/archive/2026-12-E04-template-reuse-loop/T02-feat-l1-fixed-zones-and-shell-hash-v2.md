# E04-T02：`[feat]` L1 `template_pkg` 固定区保留净化、单插槽提取、字段扫描与 `shellHash` v2

- **子任务 ID**：`E04-T02`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E04-T01`

---

## 1. 目标与背景

当前 `template_pkg/package.rs::write_sanitized_dotx_bytes` 与 `xml_doc_parts.rs::extract_document_shell_parts` 在入库 `.dotx` 时会丢弃模板 `document.xml` 的全部段落和表格，只写入空白 `<w:p/>` + 末节 `sectPr`。本任务在纯 **L1** `template_pkg` 内完成导入期固定区（`prefix_xml` / `suffix_xml`）切分、清洗、插槽识别、字段位置扫描与版本化哈希 `shellHash` v2。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/`（**严守 L1：零 `tauri` 依赖，禁止向上调用 L2 `od_format`、`docx_inspector` 或前端 `imagePolicy`；单一文件严格 `<= 800` 物理行**）：
  - 新建模块化子文件（按需拆分，如 `body_regions.rs`、`field_markers.rs`，避免撑爆已有 500–620 行的 `sanitizer.rs`/`xml_meta.rs`/`xml_sanitize.rs`）；
  - `sanitizer.rs`（`SanitizedDotxShell` 新增 `prefix_xml` / `suffix_xml`、插槽模式与流程元数据、字段扫描结果及诊断清单）；
  - `xml_doc_parts.rs` & `package.rs`（`write_sanitized_dotx_bytes` 保留并回写净化后的固定区与可重读正文插槽占位，不再坍缩成空 `<w:p/>`）；
  - `xml_sanitize.rs`（扩展正文区白名单安全清洗）；
  - `xml_meta.rs`（`ONEDOC_META_VERSION` 升级至 `2`，扩展 `compute_shell_hash` 与确定性 itemID）；
  - `src-tauri/src/models/style.rs`（`DotxMetadata` / 字段 schema 结构，遵循 Zero-`null` `skip_serializing_if`）。

---

## 3. 详细技术规格

1. **单正文插槽提取（直接位于 `w:body` 顶层）**：
   - 识别 3 种输入形式并统一转为标准可重读插槽边界：
     - 独占段落的 `{{body}}` 占位；
     - 块级内容控件 `w:sdt/w:sdtPr/w:tag[@w:val="od:body"]` 及对应 `w:sdtContent`（禁止照字面匹配不存在的 `<w:sdt w:tag="...">`）；
     - 导入阶段用户指定的顶层段落/表格索引边界（落盘至 `.dotx` 时必须写回标准 `od:body` 标记以供后续重读）。
   - **明确报错阻断，不猜测位置**：插槽缺失（除非用户显式选“仅导入样式”）、重复、出现在表格单元格或文本框内、或边界切断既有域/书签/表格时，显式返回清晰错误。
   - **自动判定排版流向**：根据 `prefix` 末尾与 `suffix` 开头是否存在显式分页符或非连续分节符，标记 `independent_page` vs `inline_flow`（连续分节 `w:type[@w:val="continuous"]` 不误判为独立分页），供导入预览让用户确认。
2. **正文固定区深化安全清洗**：
   - **关系与资源核查**：按关系所属 part 与完整 XML 命名空间校验引用；覆盖 SmartArt 的 `r:dm`/`r:lo`/`r:qs`/`r:cs` 与 `diagrams` 关系（禁止仅用不校验命名空间的 `attr_val` local-name 模糊删 `r:*`）；保留安全内联 `w:drawing` 媒体，剥离 ActiveX/OLE/外链/VBA/批注。
   - **脚注引用处理（`T01` B3 裁决）**：检查 `w:footnoteReference`/`w:endnoteReference`——当剥离 `footnotes.xml`/`endnotes.xml` 部件时，**必须同步剥离固定区及页眉页脚内全部悬空引用并记录诊断告警**（Word 16.0 `OpenAndRepair=$false` 遇到悬空 `footnoteReference` 会报 `0x800A16A0`“文件可能已经损坏。”）。
   - **陈旧域与锚点整域分析（禁止按“目录/摘要”文字启发式替换）**：对 `prefix`/`suffix`/`header`/`footer` 中的 `fldSimple` 与 `fldChar begin/separate/end` 复杂域按完整指令与缓存整体解析；仅针对指向已切走正文区或丢失书签目标的旧 `TOC`/`REF`/`PAGEREF` 与悬空 `w:hyperlink/@w:anchor` 给出清晰诊断与清洗/解除选项（绝不留存看似正确的错误旧页码）。
3. **固定区与页眉页脚字段位置扫描**：
   - 仅在固定区（`prefix`/`suffix`、表格单元格、页眉页脚、以及 `T01` 确认支持的 `w:txbxContent` 分支）**同一 story、同一段落、同一文本容器**内跨相邻 `w:t` 合并识别 `{{key}}`（不跨越超链接、`w:sdt`、既有域、单元格或嵌套文本框边界；`{{body}}` 除外）；
   - `mc:AlternateContent` 的 Choice 与 Fallback 作为替代分支分别独立解析并记录分支覆盖度，若存在未支持分支含占位符或旧值则显式告警并阻断其字段保真承诺；
   - 检测并提示全角 `｛｛...｝｝` 与不能唯一映射为 ASCII key 的中文键（首版采用稳定 ASCII 机器键 + 中文显示标签）；单独识别母版中已存在的原生 `DOCPROPERTY` / core 属性域。
4. **`shellHash` v2 与确定性 itemID**：
   - `compute_shell_hash` 升级：纳入净化后的 `prefix_xml` / `suffix_xml`、插槽边界、相关关系语义，并修正 `canonicalize_xml_for_shell_hash` 对 `xml:space="preserve"` 节点误 `trim()` 导致漏报有效空白变更的问题；排除易变编辑 ID 与用户业务实值；
   - `build_custom_xml_parts` 新建模板时从 `template_id` SHA-256 确定性派生 itemID（替代随机 `Uuid::new_v4()`），刷新已有模板时继承原 itemID；`scan_custom_xml_for_onedoc` 兼容扫描全部 `customXml/item*.xml`（支持 `item2->item1` 重编号、缺失 `encoding="UTF-8"` 与 WPS 剥离 `<ds:schemaRef/>`）。

---

## 4. 验收标准与验证命令

- [ ] 构造覆盖以下边界的 Rust 单元测试并通过：重型多节含表/图形/文本框模板导入保留 `prefix`/`suffix`；非法插槽位置（表内/框内/跨书签/重复/缺失）显式报错；SmartArt/外部关系/悬空超链接与 `xml:space="preserve"` 空格哈希变更精准检出；同源重建 `customXml` itemID 100% 确定性；L1 `template_pkg` 保持零 `tauri`/零向上依赖。
- [ ] 全文件物理行数 `<= 800`。
- [ ] 运行以下验证全绿（Tier 0）：
  - `npm run verify`

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`- (swarm:t02-author, landed on main)`
- **Claimed At**：`2026-12-06T17:47:30+08:00`
- **Branch / Base SHA / Worktree**：`main` @ `709f937` (merged `--ff-only`, task branch deleted)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` (`709f937`) + `npm run check:docs`
- **Blocker**：-
- **Next First Action**：None (`E04-T02` DONE; unlocks `E04-T03`).
- **Decisions**：`prefix`/`suffix` 必须在原始 `.dotx`/`.docx` 导入时提取；不从已坍缩成空 `<w:p/>` 的老库恢复；L1 绝不反向调用 L2 或前端 `imagePolicy`；按 `T01` 实测强制剥离悬空 `w:footnoteReference`/`w:endnoteReference`（防 Word `0x800A16A0`），并兼容 `customXml/item*.xml` 重编号与缺失 `encoding="UTF-8"`/`ds:schemaRef`。

## 6. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。
- `2026-12-06`：完成 L1 固定区保留净化、单 `od:body` 插槽、全容器字段扫描、确定性 `itemID` 与 `shellHash` v2；通过独立代码评审与 `npm run verify`（Tier 0），已落地 `main`（`709f937 [feat] preserve L1 fixed zones, single od:body slot, field scan and shellHash v2`）。

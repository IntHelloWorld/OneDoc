# E04-T03：`[feat]` 单插槽节装配、part 级 `rId`/ID 盘点、字段输出与 Redline 区域隔离

- **子任务 ID**：`E04-T03`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E04-T02`

---

## 1. 目标与背景

打通真实编译器（`docx_compiler`）与修订对比导出（`docx_patcher::redline`）对 `NativeShell` 前后固定区的安全装配：解决多节插槽归属、按 part 隔离的关系重映射、含文本框/兼容分支的对象 ID 避让、字段安全输出，以及 Redline 修订下标偏移与固定区吞并问题。

---

## 2. 涉及文件与符号

- `src-tauri/src/docx_compiler/`:
  - `native_shell.rs`（`compile_docx_with_native_shell_and_ledger` 主编排入口）；
  - `assembler.rs`（`write_body_sections_to_writer` 与多区节装配、交付件 `docProps` 写入）；
  - `ooxml_patch.rs`（`scan_shell_max_ids` 扫描扩展）；
  - `body_emitter.rs`（`EmissionLedger` 区域跨度扩展）；
  - `builtin_shell.rs`（**严禁破坏 G2/G4 原有发射顺序**）。
- `src-tauri/src/docx_patcher/`:
  - `redline.rs`（`export_docx_redline_with_shell`）；
  - `redline_xml.rs`（正文元素提取与区域对齐）。

---

## 3. 详细技术规格

1. **统一节计划装配（禁止直接字符串拼接 XML）**：
   - 正文首节继承**插槽所在节**的基底 `sectPr`（不无条件拿来源文档最后一节）；保留前后固定区内既有段内 `w:pPr/w:sectPr`；
   - 若 `suffix` 需要独立成页（如独立封底），自动将可编辑正文末节写为段内 `sectPr`，由 `suffix` 尾端承载整份文档唯一的 body 直属末节 `sectPr`；若为同节流动签署栏，则与正文最后一节融合，防止多余空页；
   - 检查无显式 `headerReference` 时是否会意外继承前一节页眉，必要时补充独立节引用或抑制策略以防页眉串节（`T01` B1 已实证省略会导致双宿主串节：正文节**必须显式写入 `headerReference`/`footerReference`**，无页眉时指向空页眉部件并设置 `<w:pgNumType w:start="1"/>`）。
2. **part 级关系重映射与全包对象 ID 避让**：
   - 保持按所属 part（`document.xml`、`header*.xml`、`footer*.xml`）分别维护关系映射表（避免将页眉内部的 `r:embed` 与主文档的 `r:id` 混成同一张表）；
   - 扩展 `scan_shell_max_ids` 扫描范围至 `prefix_xml`、`suffix_xml`、所有 `w:txbxContent` 及 `mc:AlternateContent` Choice/Fallback 两支，按各自 ID 域（`wp:docPr`/`pic:cNvPr`、`w:bookmarkStart/End`、`w:sdt` 等）避让分配，防止 ID 冲突导致 Word/WPS 弹窗修复。
3. **字段输出器与独立交付属性写入器（按 `T01` 结论落地）**：
   - 模板源文件始终保留 `{{key}}` 字面量，仅对编译出的交付 `.docx`（及预览流）执行字段注入：
   - 共用一套跨 run、同容器、Choice/Fallback 双支同步定位的替换定位器（保留首个命中 run `rPr` 及前后文本与有效空格）；
   - 按 `T01` 双宿主实验结论：**默认导出带匹配缓存 `<w:t>` 的原生 `DOCPROPERTY` 复杂域**（并提供显式静态文本导出开关），且**必须将占位符 `<w:rPr>` 同步传播至 `begin`/`instrText`/`separate` 结构 run**（防 WPS 12.1 在 `\* MERGEFORMAT` 更新时剥离缓存 run 格式）；新建**交付件专用 `docProps/custom.xml` 写入器**（处理唯一 `pid`、XML 转义、`[Content_Types].xml`、包根 `_rels/.rels`），**严禁复用 `template_pkg/xml_meta.rs::build_doc_props_custom_xml`**，绝不把 `onedocTemplateId`、`shellHash` 或模板 `customXml` 负载带入客户交付件；
   - 识别母版原本自带的 `DOCPROPERTY` / core 域并同步刷新缓存或按导入选择解除链接，绝不留旧缓存值。
4. **Redline 区域所有权隔离（P0 重点）**：
   - 在 `EmissionLedger` 与 `export_docx_redline_with_shell` 中显式建模四段所有权：`prefix_xml` / 可编辑正文 `elem_range` / `suffix_xml` / 末节 `sectPr`；
   - 修订对比仅在两份文档的正文部分按块/元素对齐并生成 `w:ins`/`w:del`，固定前后区分别严格输出一次（不丢失、不重复、不被错误偏移进正文修订）；
   - 在产品规格与测试中显式声明：固定区文档字段值的差异不伪装为正文修订痕迹（明确约定采用基准/新版实值）。
   - 不改动未挂载 `NativeShell` 的 `BuiltinShell` 发射顺序与间隔段规则。

---

## 4. 验收标准与验证命令

- [x] 用带 8 节/多页眉页脚/内容控件的标书模板、21 节带文本框申报书模板、半页红头加后置签署表模板编译普通 `.docx` 与 `redline.docx`：包内无悬空 `rId`、无重复 `docPr`/`bookmark` ID、无 `onedocTemplateId` 泄漏、固定区各出现且仅出现一次、正文增删改后 Redline 修订精准落到对应正文段（`slot_assembly_tests.rs`、`field_emitter_tests.rs`、`redline_zones_tests.rs` 全绿，并由 `t03-author` 完成真机 Word 16.0 / WPS 12.1 COM 打开与字段刷新无报错实测）。
- [x] G1–G4、16 对既有 ODXML Golden 夹具与 `BuiltinShell` 单测 100% 字节级兼容通过。
- [x] 运行以下验证全绿（Tier 0）：
  - `npm run verify`

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-` (`DONE` @ `cd19967`)
- **Claimed At**：`2026-12-06T18:58:08+08:00`
- **Branch / Base SHA / Worktree**：`main` @ `cd19967`（fast-forward landed & pushed）
- **Modified / Uncommitted**：clean
- **Last Green Command**：`npm run verify`（exit `0`: 42 FE/262 tests, 33 Sidecar+rpc-smoke, 53 integration, 0 cycles, <=800L, `vite build`, 163 Rust unit + G1-G4 + numbering + odxml, fmt+clippy `-D warnings`, `check:docs` INV-1..8 PASS）
- **Blocker**：-
- **Next First Action**：`E04-T04`（`.od` 文档级 `<od-fields>` 编解码、撤销/AI/Diff 保护、`DocumentFieldsForm` 与固定区预览）。
- **Decisions**：严禁将 `template_pkg/xml_meta.rs` 身份写入器直接用于客户交付件；按 `E04-T01` 实测裁决默认导出原生 `DOCPROPERTY` + 匹配缓存 + 样式 `<w:rPr>` 传播至结构 run（兼支持显式静态纯文本开关），且正文节强制显式写 `headerReference`/`footerReference`（空部件防串节）+ `<w:pgNumType w:start="1"/>`。

## 6. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。
- `2026-12-06T19:52:43+08:00`：`DONE` — `cd19967 [feat]: slot compiler, field/custom.xml emitter, and Redline 4-zone isolation (E04-T03)` 已合入 `main` 并推送 `origin/main`（`t03-reviewer` 独立复审 `PASS`，主仓 `npm run verify` 全绿；覆盖 `slot_plan.rs` 节计划与防串节空页眉页脚/`pgNumType w:start="1"`、`ooxml_patch.rs` 全包 ID/rId 盘点、`field_emitter.rs`/`field_xml.rs`/`deliverable_props.rs` 原生 `DOCPROPERTY`+5-run `<w:rPr>` 传播与去身份 `docProps/custom.xml`、及 `EmissionLedger::BodyZoneRanges` + `redline.rs`/`redline_part_rels.rs` 4 区隔离与显式固定区字段 diff 策略）。

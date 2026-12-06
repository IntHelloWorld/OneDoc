# E04-T01：`[spike]` Word 16.0 & WPS 12.1 重型模板双宿主闭环实测裁决

- **子任务 ID**：`E04-T01`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **类型**：`[spike]`（**非 PR** 限时实机实验；唯一持久产物直接写入本文件的 `## 5. 实测结论与裁决` 与 `Handoff -> Decisions`，并据此定案/回填 `T02`–`T06` 开关）
- **前置依赖**：`E01-T05`, `E02-T06`
- **时间盒上限**：1 个工作日

---

## 1. 目标与核心问题

在正式动手改造 L1 `template_pkg`、编译器和 `.od` 文档级编解码前，用本机已采集的重型真实业务模板在 **Microsoft Word 16.0** 与 **WPS 12.1** 上完成 5 项可控实验，用真机解包与打开表现冻结 `T02`–`T06` 的技术路线与支持边界，避免盲目开发后返工。

---

## 2. 实测语料（本地 gitignored 样本库）

全部实验样本取自 `.agent-acceptance/2026-12-06-E04-T0-samples/`（严禁提交至 Git）：
- **整页多节标书样本**：`official-01-hangzhou-bid-tender.docx`（WPS 12.1 实产，8 节、`titlePg`、11 页眉 / 13 页脚、10 表、27 `w:sdt`、2 `mc:AlternateContent`、`PAGE/NUMPAGES/HYPERLINK`）
- **超重多节表单申报书**：`official-02-pku-key-rnd-proposal.docx`（MS Word，21 节、`titlePg`、5 页眉 / 11 页脚、20 表、3 `w:txbxContent` 文本框、`footnotes`）
- **半页红头公文样本**：`01-gov-redhead-template.docx`（GB/T 9704 红头机关/文号/分隔线/表格）
- **原生 `.dotx` 多节复杂域母版**：`gh-npu-thesis-template.dotx`（MS Word，11 节、5 图、`TOC/PAGE/STYLEREF/REF/PAGEREF/SEQ`）与 `gh-scu-se-thesis-template.docx`（314 KB、7 图、文本框、批注、`mc:AlternateContent`）
- **历史 `.doc` 转换对比样本**：`user-01-hunan-grad-tech-report.doc`（MS Word 97–2003 OLE2 二进制，5 节、10 表、14 底纹单元格、10 VML 图形、3 图）

---

## 3. 五组必测实验矩阵（Tracks A–E）

1. **实验 A（字段 A/B：纯文本直替 vs 带缓存原生 `DOCPROPERTY` 复杂域）**：
   - 在模板副本中保留可见 `{{ProjectName}}` 字面量标记（加中文键对照如 `{{项目名称}}`），构造同一逻辑键同时出现在**固定区正文、表格单元格、页眉页脚、`mc:AlternateContent` Choice/Fallback 双支文本框**内的测试包；
   - 分别生成“纯文本直替”和“原生 `DOCPROPERTY` 复杂域 + 已填缓存 run + 独立业务 `docProps/custom.xml`（不含模板身份键）”两份对照 `.docx`；
   - 在 Word 16.0 与 WPS 12.1 分别检查：首屏渲染是否无 F9 弹窗/显示正确、修改自定义属性并全选 F9 / 打印预览更新后各 story（尤其页眉与文本框 Choice/Fallback）是否同步更新、另存后结构如何变化；据此产出**双宿主字段支持矩阵与 `T03` 默认导出开关**。
2. **实验 B（重型模板单插槽切分与节装配）**：
   - 分别拿 `official-01`（标书）+ `01`（半页红头加后置签署表）+ `official-02`（多节表单封面）实测：`prefix` 独立成页（封面无页眉 / `titlePg`）与同页流（半页红头不插分页符）、正文页码从 1 重新编号、后置签署栏同节流动 vs 封底独立起页；
   - 校验剥除外部关系/旧 `TOC`/`PAGEREF`/`footnotes`（或保留）后的包在 Word 16.0 & WPS 12.1 均**零“修复内容”弹窗**且页眉页脚不串节。
3. **实验 C（单一受管 OneDoc `customXml` item 扩容与恢复）**：
   - 将 `urn:onedoc:template:v2` 单个 `customXml/item1.xml` 扩充携带完整 `skeleton` 与模拟片段到 `~2 MiB` 上限；
   - 在 Word 16.0 & WPS 12.1 执行直接编辑保存、另存 `.dotx`、基于它新建 `.docx`，核查负载完整保留情况、itemID 保留表现及第三方属性兼容；验证仅剩 `docProps/custom.xml` 身份键时能否清晰报错而不静默覆写。
4. **实验 D（母版编辑副本与显式重读事务）**：
   - 实测 COM 打开副本 vs 引导用户在 Word/WPS 中「打开文件」编辑保存后，`{{body}}`、`w:sdt` `od:body` 与跨 run 拆分后的 `{{key}}` 留存情况；模拟文件被占用加锁、另存改名后的错误处理。
5. **实验 E（历史 `.doc`/`.dot` 双宿主隔离转 `.docx` 对比）**：
   - 拿 `user-01-hunan-grad-tech-report.doc`（含真实 `Zone.Identifier` 下载流 vs 剥除后副本），分别测试 **Word 16.0 COM (`SaveAs2(..., 16)`)** 与 **WPS 12.1 COM (`KWps.Application` `SaveAs2`/`SaveAs`)** 的耗时、无弹窗表现及转出 `.docx` 经过 `template_pkg` 净化后的完整度。

---

## 4. 验收标准

- [x] A–E 五组实验均在 Word 16.0 与 WPS 12.1（如某项受限需注明具体版本/条件）留有可核实解包对照数据，临时试验文件全部清理（`git status` 干净）。
- [x] 在下方 `## 5. 实测结论与裁决` 与 `Handoff -> Decisions` 明确给出：
  1. `T03` 字段输出默认开关（原生 `DOCPROPERTY` 适用范围 vs 静态填值显式选项）；
  2. Word/WPS 打开母版副本编辑的最优交互路径；
  3. WPS 12.1 COM 转换 `.doc` 的可靠调用方法名与参数；
  4. 单一 `customXml` item 在 2 MiB 负载下的稳定性裁决；
  5. 回填修订 `T02`–`T06` 规格文档（如有需要）。

---

## 5. 实测结论与裁决（Spike 完成后填写）

- **实测宿主与执行完整性**：2026-12-06 完成 **74/74** 个隔离 COM 子运行（`ok=true`、`timedOut=false`、`initialDocCount=0`、零预存进程干扰与泄露）：
  - **Microsoft Word**：`Word.Application` `16.0`（`Build 16.0.20729`，`WINWORD.EXE 16.0.20729.20008`）
  - **WPS Office**：`KWps.Application` `12.0`（`Build 12.1.0.29690`，`wps.exe 12,1,0,29690`）
- **裁决 1 — Track A（字段输出默认开关与 Story 矩阵）**：**GO，默认输出原生 `DOCPROPERTY` 复杂域 + 强制同步已填缓存 `<w:t>` run + 纯净交付件 `docProps/custom.xml`（严禁写入 OneDoc 内部身份键），并提供显式静态纯文本导出开关**。
  - 双宿主（ASCII 键 `ProjectName` 与中文键 `项目名称`）对 `body`、`table`、`header`、`footer`、`mc:AlternateContent` `Choice/Fallback` 文本框 5 处位置首屏只读 PDF 导出均 0 弹窗、0 报错且样式保真。
  - 关键宿主陷阱：
    1. **缓存不一致（A2b）**：Word 16.0 打开/导出时自动刷新页眉页脚，但正文/表格/文本框仍读缓存；WPS 12.1 全 5 处位置均读缓存。因此 `T03` 导出时**必须写入与 `docProps/custom.xml` 一致的缓存 `<w:t>`**。
    2. **域更新覆盖范围**：仅调 `$doc.Fields.Update()` 时 Word 漏刷 `mc:Choice`（且页眉页脚仅 PDF 刷新而未回写缓存 XML），WPS 漏刷页眉/页脚/`mc:Choice`；遍历完整 `$doc.StoryRanges` + `.NextStoryRange`（StoryType `1/5/7/9`）后双宿主 5 处位置全部更新且保存时自动由 `mc:Choice` 重建 `mc:Fallback`。
    3. **WPS 样式剥离陷阱**：使用 `\* MERGEFORMAT` 更新域时，若 `<w:rPr>` 仅放在缓存 run 上，WPS 12.1 会丢失该 `<w:rPr>`（Word 16.0 保留）。`T03` **必须将占位符 `<w:rPr>` 同步传播至 `begin`/`instrText`/`separate` 三个结构 run**，同时保留显式静态文本导出选项。
    4. **打印刷新差异**：Word 16.0 `Options.UpdateFieldsAtPrint=true` 仅动态更新 PDF 输出而不改写 XML 缓存（且无头下调 `PrintPreview()` 报 `0x800A11FD`）；WPS 12.1 同时更新 PDF 与保存后 XML。
- **裁决 2 — Track B（重型多节模板切分、节装配与净化）**：
  - **防页眉页脚串节（B1 `official-01`）**：可编辑正文节若省略 `headerReference`/`footerReference`，Word 与 WPS 均会继承 `prefix` 第 0 节页眉页脚（如“杭州市政府采购公开招标文件”）；显式写入空 `headerReference`/`footerReference` + `<w:pgNumType w:start="1"/>` 后双宿主均阻断串节且正文页码从 1 重新编号。
  - **流式 vs 独立分页（B2 `01-gov-redhead`）**：同节末尾签署栏（`inline_flow`）单页干净渲染；独立封底（正文段内 `pPr/sectPr nextPage` + 封底承载 `body` 直属末节 `sectPr`）2 页干净渲染且零多余空页。
  - **脚注悬空致命陷阱（B3 `official-02`）**：未保留 `footnotes.xml`/`endnotes.xml` 却残留 `<w:footnoteReference>` 时，**Word 16.0（`OpenAndRepair=$false`）直接拒绝打开并报错 `0x800A16A0`（“文件可能已经损坏。”）**，WPS 12.1 静默容忍。`T02` **必须在剥离 `footnotes.xml`/`endnotes.xml` 时同步剥离全部 `w:footnoteReference`/`w:endnoteReference` 并产出诊断告警**。
  - **重型包体打开/保存（B4 `gh-npu` 21p / `gh-scu` 18p）**：剥离 `oleObject1.bin`、批注/人员、术语库、外链/`attachedTemplate`、陈旧 `TOC`/`PAGEREF` 与悬空 `w:hyperlink/@w:anchor` 后，双宿主均零修复弹窗打开、导出 PDF 与另存。
- **裁决 3 — Track C（单一 `urn:onedoc:template:v2` `customXml` 2 MiB 负载与恢复）**：**GO**。
  - `2,097,007B` 单 item（含 `<skeleton>` 与 64 条 `<snippet>`）及外源 `item1.xml` 共存场景（`item2.xml`），经 Word（`53–89ms`）与 WPS（`28–34ms`）打开编辑保存、另存 `.dotx(14)` 及 `Documents.Add` 另存 `.docx(16)` 后，`<skeleton>` 与全部 64 条 `<snippet>` SHA-256、`ds:itemID` 及 `docProps/custom.xml`（含第三方 `VendorTag`）100% 保留。
  - 宿主行为细节：Word 与 WPS 均会在保存时将共存的 `customXml/item2.xml` 重编号为 `item1.xml`；WPS 剥离 XML 声明 `encoding="UTF-8"` 与 `<ds:schemaRef/>`（已在 `E02-T05` 确认）。当 `customXml` 丢失或损坏（Word 报 `0x800A16A0` 拒开；WPS 静默丢弃损坏 item）而 `docProps/custom.xml` 仍带 OneDoc 身份键时，`T05` 必须快速失败报错引导恢复，禁止按外部新模板静默覆盖。
- **裁决 4 — Track D（编辑副本打开路径、标记留存与锁/改名校验）**：
  - **编辑副本使用 `.docx` 导出（或显式 `open` 动词 / COM `Documents.Open`）**：Windows 注册表 `.dotx` 默认外壳动作为 `New`/`new`（`WINWORD.EXE /n /f`、`wps.exe /t`，双击会新建 `Document1` 而非原地编辑），`.docx` 默认动作为 `Open`/`open`（原地编辑）。
  - `{{body}}`、`w:sdt/w:sdtPr/w:tag[@w:val="od:body"]` 与跨加粗/改色 run 拆分的 `{{ProjectName}}`（正文/表格/页眉）在双宿主编辑保存后均完整保留。
  - 双宿主打开期间均生成 `~$...`（162B）锁文件，且 .NET `File.OpenRead` / `FileShare.None` 触发 `ERROR_SHARING_VIOLATION`（`0x80070020`），而 `FileShare.ReadWrite` 可读取；用户在 Word/WPS 另存改名时原副本路径 `SHA-256` 与 `mtime` 不变，重读事务据此校验占用锁与未变更状态。
- **裁决 5 — Track E（历史 `.doc`/`.dot` 转换参数与魔数分流）**：
  - **魔数首字节路由强制必做**：`user-01-hunan-grad-tech-report.doc`（`D0 CF 11 E0 A1 B1 1A E1`）因内嵌主题 ZIP 流会欺骗 `zipfile.is_zipfile=True`，必须严格检查文件前 4/8 字节魔数（`50 4B 03 04` 直通，OLE2 仅放行 `.doc`/`.dot` 隔离转换；`.docx`/`.dotx` 为 OLE2 时仍按 `[ENCRYPTED_DOCX]` 拒收）。
  - **原始字节读写剥除 `Zone.Identifier`**：通过 `fs::read` + `fs::write` 写入新路径可彻底剥离 NTFS `Zone.Identifier` 备用流（不得使用会保留 ADS 的 `fs::copy`）。
  - **双宿主 COM 参数定案**：`SaveAs2(outPath, 16)`、`SaveAs2(outPath, 12)`、`SaveAs(outPath, 16)`、`SaveAs(outPath, 12)` 4 种组合在 Word（`677–885ms`）与 WPS（`441–536ms`）对 `.doc` 与 `.dot` 均 0 弹窗成功（18/18 有效 `.docx`），产出与真 `.docx` 对齐（22 条目 `<= 64`、514–547 KiB `<= 8 MiB`、5 节、10 表、14 底纹单元格、10 VML、2 PNG + 1 WMF 被 `template_pkg` 非栅格媒体规则剔除）。定案采用 `SaveAs2(outPath, 16)` 为主、`SaveAs(outPath, 16)` 为回退，转换后必过 `template_pkg` 全量净化。
- **回填规格**：已同步定案至 `T02`、`T03`、`T05`、`T06`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`- (swarm:e04-template-reuse-loop, non-PR spike completed)`
- **Claimed At**：`2026-12-06T17:06:30+08:00`
- **Branch / Base SHA / Worktree**：spike (non-PR; temp `%TEMP%\onedoc_e04_t01_spike\` cleaned, `git status` clean)
- **Modified / Uncommitted**：-
- **Last Green Command**：Live audited 74/74 COM runs on Word 16.0 (`16.0.20729.20008`) & WPS 12.1 (`12.1.0.29690`) + `npm run check:docs`
- **Blocker**：-
- **Next First Action**：None (`E04-T01` DONE; rulings backfilled into `T02`, `T03`, `T05`, `T06`, unlocking `E04-T02` & `E04-T06`).
- **Decisions**：(1) Track A: GO on native `DOCPROPERTY` + matching cached run + clean deliverable `docProps/custom.xml` + propagate `<w:rPr>` onto begin/instrText/separate runs (WPS `\* MERGEFORMAT` quirk) + static plain-text option; (2) Track B: emit explicit empty `headerReference`/`footerReference` + `pgNumType w:start="1"` on body section, and strip dangling `w:footnoteReference`/`w:endnoteReference` when `footnotes.xml`/`endnotes.xml` are dropped (Word `0x800A16A0`); (3) Track C: GO on single `~2 MiB` `urn:onedoc:template:v2` `customXml` item, tolerate `item2->item1` renumber / missing `encoding="UTF-8"` / stripped `ds:schemaRef`, fail fast if `customXml` missing/corrupt while `docProps/custom.xml` has OneDoc keys; (4) Track D: export edit copy as `.docx` (Windows `.dotx` default verb is `New`), guard reload with sharing-violation/`~$` lock + unchanged SHA-256/mtime check; (5) Track E: leading-byte magic routing + `fs::read`/`fs::write` ADS strip + `SaveAs2(16)` with `SaveAs(16)` fallback + full `template_pkg` sanitization.

## 7. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。
- `2026-12-06`：完成 Word 16.0 与 WPS 12.1.0.29690 Tracks A–E 74 次隔离 COM 实测与独立审计（PASS），冻结 `T02`–`T06` 关键设计开关并回填任务规格。

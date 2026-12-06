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

- [ ] A–E 五组实验均在 Word 16.0 与 WPS 12.1（如某项受限需注明具体版本/条件）留有可核实解包对照数据，临时试验文件全部清理（`git status` 干净）。
- [ ] 在下方 `## 5. 实测结论与裁决` 与 `Handoff -> Decisions` 明确给出：
  1. `T03` 字段输出默认开关（原生 `DOCPROPERTY` 适用范围 vs 静态填值显式选项）；
  2. Word/WPS 打开母版副本编辑的最优交互路径；
  3. WPS 12.1 COM 转换 `.doc` 的可靠调用方法名与参数；
  4. 单一 `customXml` item 在 2 MiB 负载下的稳定性裁决；
  5. 回填修订 `T02`–`T06` 规格文档（如有需要）。

---

## 5. 实测结论与裁决（Spike 完成后填写）

- （待执行实测后填写）

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：-
- **Claimed At**：-
- **Branch / Base SHA / Worktree**：-
- **Modified / Uncommitted**：-
- **Last Green Command**：-
- **Blocker**：-
- **Next First Action**：使用 `.agent-acceptance/2026-12-06-E04-T0-samples/` 中的重型样本执行实验 A–E（先做本地临时验证脚本，不污染仓库），并将 Go/No-Go 裁决写入 `## 5` 与 `Decisions`。
- **Decisions**：待 `E04-T01` 实测定案。

## 7. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。

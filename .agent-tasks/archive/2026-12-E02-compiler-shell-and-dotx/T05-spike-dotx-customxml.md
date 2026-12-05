# E02-T05：`[spike]` 实测 Word 与 WPS 对 `.dotx` 内 `customXml` 的保留行为

- **子任务 ID**：`E02-T05`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **类型**：`[spike]`（**非 PR** 快速实验验证；唯一持久产物直接写入本文件的 `实测结论与裁决` 与 `Handoff -> Decisions`，不向主干提交临时实验代码）
- **前置依赖**：无
- **时间盒上限**：1 个工作日

---

## 1. 目标与核心问题

我们在架构共识中决定**放弃自定义 `.odtpl` 容器，直接采用标准 `.dotx` 作为模板文件格式**，并把 OneDoc 元数据（`profile.json` 投影、`roleMap`、`slots`、`skeleton`、`snippets`、`fonts[]`）存放在 `.dotx` 内部的 `customXml/` 数据存储部件里。
核心风险在于：**当用户在 Microsoft Word 或 WPS Office 中打开该 `.dotx` 编辑封面/页眉并按 Ctrl+S / 另存为时，宿主软件是否会完整保留我们写入的 `customXml/itemN.xml`（含 `itemPropsN.xml` 与关系）？**

---

## 2. 实测步骤清单

1. 构造一份包含以下内容的测试 `.dotx` 样本（包含标准 `[Content_Types].xml`、`_rels/.rels`、`word/document.xml`、`word/styles.xml` 以及一个挂载了自定义 XML 命名空间 `urn:onedoc:template:v1` 的 `customXml/item1.xml` + `customXml/itemProps1.xml` + `customXml/_rels/item1.xml.rels`）。
2. **场景 A（Microsoft Word）**：
   - 双击/右键“打开”`.dotx` 模板本身（而非基于它新建 `.docx`），修改其中段落或页眉文字后直接保存；
   - 解包保存后的 `.dotx`，核查 `customXml/item1.xml` 是否存在、内容是否被重排/加 BOM/破坏、命名空间是否保留。
   - 测试“基于该 `.dotx` 新建 `.docx` 并保存”，核查新建 `.docx` 是否顺带继承该 `customXml`（以便未来识别来源模板）。
3. **场景 B（WPS Office，如测试机已安装）**：
   - 同上流程测试打开编辑保存 `.dotx` 与另存 `.dotx`，核查 `customXml` 保留情况。
4. **回退预案设计（若某软件剥离 `customXml`）**：
   - 设计在 `customXml` 丢失时，OneDoc 如何通过 `docx_inspector` + `.dotx` `docProps/custom.xml`（例如写入 `onedocTemplateId` 与 `shellHash`）自动识别并在首次重新导入时无痛恢复元数据投影。

---

## 3. 产出物

- 将实测样本结论与回退预案直接写入本文件下方 `## 5. 实测结论与裁决` 与 `Handoff -> Decisions`（不向受追踪代码库提交临时实验文件）。
- 如有必要补充约束条款，回填更新 `E02-T06` 中的元数据读取/容错设计。

---

## 4. 验收标准

- [x] 明确给出 Microsoft Word（必测）与 WPS（若装）对 `customXml` 的保留实测结果。
- [x] 在本文件 `实测结论与裁决` 中确定 `customXml` + `docProps/custom.xml` 双保险标识方案并更新 `E02-T06`。
- [x] 清理所有临时实验脚本或样本，保持 `git status` 干净。

---

## 5. 实测结论与裁决（Spike 完成后填写）

- **结论状态**：已完成（2026-12-05 实机验证，Microsoft Word 16.0 与 WPS 12.1.0.29690）
- **Word / WPS `customXml` 保留表现**：
  - **Microsoft Word 16.0 (`Word.Application`)**：
    - 直接打开 `.dotx` 编辑正文与页眉后 `Save()` 或 `SaveAs2(14)`：`customXml/item1.xml`（589B，UTF-8 无 BOM，含中文与 `urn:onedoc:template:v1`）、`customXml/itemProps1.xml`（含 `<ds:schemaRef ds:uri="urn:onedoc:template:v1"/>`）、`_rels` 关系及 `docProps/custom.xml`（`onedocTemplateId` + `shellHash`）**全部保留**。
    - 基于 `.dotx` 执行 `Documents.Add` 新建 `.docx` 并 `SaveAs2(16)`：`customXml` 与 `docProps/custom.xml` **均被继承**，并自动生成 `attachedTemplate` 外链与 `document.main+xml`。
    - **副作用**：Word 会重排/重命名 `w:styleId`（如 `Normal`→`a`、`Heading1`→`1`、`header`→`a3`），但保留 `w:name`；并扩充 `header1..3`/`theme1`/`fontTable`/`settings`/`webSettings`。
  - **WPS Office 12.1.0.29690 (`KWps.Application`)**：
    - 直接打开 `.dotx` 编辑并 `Save()` / `SaveAs2(14)` 或 `Documents.Add` 新建 `.docx`：`customXml/item1.xml`（保留命名空间与 UTF-8 无 BOM 中文内容，但**剥除了 XML 声明中的 `encoding="UTF-8"`**）与 `docProps/custom.xml`（保留 `onedocTemplateId` + `shellHash`，并追加 `KSOProductBuildVer` / `ICV`）**均保留或继承**。
    - **关键缺陷（实测踩坑）**：WPS 会把 `customXml/itemProps1.xml` 中的 `<ds:schemaRef ds:uri="urn:onedoc:template:v1"/>` **剥离为空 `<ds:schemaRefs/>`**；同时在 `settings.xml` 注入 `xmlns:wpsCustomData` / `<mc:AlternateContent>`，并在 `styles.xml` 重映射 `w:styleId`（如 `Normal`→`1`、`Heading1`→`2`、`Normal Table`→`3`），但保留 `w:name`。
- **最终双保险标识方案（Go，已回填 `E02-T06`）**：
  1. **主通道（`customXml/itemN.xml`）**：存放完整 `urn:onedoc:template:v1` 负载；**禁止通过 `itemPropsN.xml` 的 `ds:schemaRef` 查找**，必须直接遍历所有 `customXml/item*.xml` 按根元素与命名空间匹配，并容忍缺失 `encoding="UTF-8"`。
  2. **副通道（`docProps/custom.xml`）**：协同写入 `onedocTemplateId`、`shellHash`、`onedocMetaVersion`；更新时保留 WPS 等第三方自定义属性，新 `pid` 从 `max(existing_pid, 1) + 1` 分配。
  3. **四步恢复链**：(A) `customXml` 命中且规范化 `shellHash` 一致 → 直接使用；(B) `shellHash` 变化（用户在 Word/WPS 改过模板）→ 必须经 `docx_inspector`（依赖 `E02-T03` 规范化 `w:name` 解析）重映射 `roleMap` 与 `snapshot_profile` 后合并原有 `slots`/`skeleton`/`snippets`；(C) `customXml` 丢失但 `docProps/custom.xml` 有 `onedocTemplateId` → 从本地库/.od 恢复并写回；(D) 均缺失 → 按全新外部模板通过 `docx_inspector` 首次导入。
  4. **规范化 `shellHash` 与导出隔离**：计算 `shellHash` 排除易变节点（`customXml/*`、`docProps/*`、`w:rsids`、`w14:docId`、`w15:docId`、`w14:paraId`、`_GoBack`）；`sanitizer` 容忍或剥离 `wpsCustomData` 扩展；`assembler` 导出 `.docx` 时剥离 `attachedTemplate` 与内部 `urn:onedoc:template:v1` `customXml`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (`swarm:office-spikes`, non-PR spike completed)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：spike (non-PR, temp artifacts cleaned, `git status` clean in worker)
- **Modified / Uncommitted**：-
- **Last Green Command**：Live empirical COM checks on Word 16.0 & WPS 12.1.0.29690 (`#18`)
- **Blocker**：-
- **Next First Action**：None (`E02-T05` DONE; specs backfilled into `T06-feat-dotx-native-shell-mvp.md`)
- **Decisions**：Confirm `.dotx` + `customXml` (`urn:onedoc:template:v1`) + `docProps/custom.xml` dual-insurance scheme; match `customXml/item*.xml` by root namespace rather than `itemProps` `schemaRef` (stripped by WPS); re-run `docx_inspector` `w:name` mapping on `shellHash` change because Word & WPS renumber `w:styleId`.

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建（非 PR Spike，结论将直接写入本文件）。
- `2026-12-05`：完成 Word 16.0 与 WPS 12.1.0.29690 `.dotx` `customXml` 保留实测（board `#18`），确认双保留且发现 WPS 剥除 `ds:schemaRef` 与双端重编号 `w:styleId` 陷阱；结论已回填 `T06-feat-dotx-native-shell-mvp.md`。

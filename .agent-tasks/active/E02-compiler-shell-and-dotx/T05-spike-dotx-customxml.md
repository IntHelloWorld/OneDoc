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

- [ ] 明确给出 Microsoft Word（必测）与 WPS（若装）对 `customXml` 的保留实测结果。
- [ ] 在本文件 `实测结论与裁决` 中确定 `customXml` + `docProps/custom.xml` 双保险标识方案并更新 `E02-T06`。
- [ ] 清理所有临时实验脚本或样本，保持 `git status` 干净。

---

## 5. 实测结论与裁决（Spike 完成后填写）

- **结论状态**：待实测
- **Word / WPS `customXml` 保留表现**：-
- **最终双保险标识方案**：待定

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`swarm:office-spikes` (coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：spike (non-PR) / `8d3830e` / `C:/Users/Q/.gemini/antigravity/worktrees/56623ebb-aa29-4a87-9f4b-fb2b1ad50af3/swarm-office-spikes-bcf8b92e`
- **Modified / Uncommitted**：Worker executing Word/WPS .dotx customXml empirical check in temp dir
- **Last Green Command**：-
- **Blocker**：-
- **Next First Action**：使用临时脚本生成带 `urn:onedoc:template:v1` 的测试 `.dotx` 并在本机 Word/WPS 实测保存保留情况
- **Decisions**：由原 `E02-T04` 重编号为 `E02-T05`（非 PR Spike）

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建（非 PR Spike，结论将直接写入本文件）。

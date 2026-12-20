# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E14` | **`当前主线 · 在 Word 真实页面上制模`** · `默认可写，按段落固定，区分完整示例和新建文档，保持六份 DOCX 零像素差异` | Epic | `TODO` | `E13` | - | [EPIC.md](./active/E14-direct-template-authoring/EPIC.md) |
| `E14-T01` | `验证真实 Word 页面定位、跨页选择和长文档性能` | `[spike]` | `DONE` | `E13` | `Spike / Go for guarded targets` | [T01](./active/E14-direct-template-authoring/T01-spike-page-targets.md) |
| `E14-T02` | `核对真实模板的制模步骤、示例用途与多正文需求` | `[spike]` | `DONE` | `E13` | `Spike / Go for E12 contract` | [T02](./active/E14-direct-template-authoring/T02-spike-authoring-cases.md) |
| `E14-T03` | `评审模板内容、示例隔离和页面定位契约` | `[docs]` | `DONE` | `E14-T01`, `E14-T02` | `cd0f2f5 [docs] define editable template masters and Word page selection` | [T03](./active/E14-direct-template-authoring/T03-docs-authoring-contract.md) |
| `E14-T04` | `普通内容默认可写，直接保存并脱离原稿重开` | `[feat]` | `DONE` | `E14-T03` | `b3c0dfd [feat] save unmarked Word content as independent editable template masters` | [T04](./active/E14-direct-template-authoring/T04-feat-editable-master.md) |
| `E14-T05` | `按需渲染真实 Word 页面，标识版本与过期结果` | `[feat]` | `DONE` | `E14-T03` | `4a8a88c [feat] recheck Word print options before accepting page output` | [T05](./active/E14-direct-template-authoring/T05-feat-word-pages.md) |
| `E14-T06` | `建立文字、段落、表格、图片和格式标记的定位映射` | `[feat]` | `DONE` | `E14-T05` | `a3ae8b3 [feat] Resolve Word page targets from verified story ranges and PDF geometry` | [T06](./active/E14-direct-template-authoring/T06-feat-page-map.md) |
| `E14-T07` | `以单页工作区取代强制划区，提供可直接保存的首屏` | `[feat]` | `DONE` | `E14-T04`, `E14-T06` | `2f5ef5a [feat] Open and save unmarked Word templates on a single Studio canvas` | [T07](./active/E14-direct-template-authoring/T07-feat-studio-canvas.md) |
| `E14-T08` | `页边显示段落区间，悬停联动、拖选和跨页扩选` | `[feat]` | `DONE` | `E14-T07` | `613408a [feat] Select verified cross-page paragraphs and tables on the Word canvas` | [T08](./active/E14-direct-template-authoring/T08-feat-paragraph-rail.md) |
| `E14-T09` | `在页面上就地编辑文字、段落、图片和表格` | `[feat]` | `DONE` | `E14-T08` | `8398dd5 [feat] edit selected template content against fresh Word pages` | [T09](./active/E14-direct-template-authoring/T09-feat-direct-edit.md) |
| `E14-T10` | `统一校验写作者与 Agent 对固定内容的修改` | `[feat]` | `DONE` | `E14-T04` | `d2fd120 [feat] Enforce fixed template regions across editing, review and native writes` | [T10](./active/E14-direct-template-authoring/T10-feat-write-guards.md) |
| `E14-T11` | `选中连续段落固定或解除，保护版式与锚定对象` | `[feat]` | `DONE` | `E14-T08`, `E14-T10` | `02d4a2e [feat] Fix and release verified outer ranges in template Studio` | [T11](./active/E14-direct-template-authoring/T11-feat-fixed-ranges.md) |
| `E14-T12` | `选中文字或空位设为填写项，支持同值联动` | `[feat]` | `DONE` | `E14-T11`, `E14-T09` | `2dab09e [feat] Bind reusable inline values to verified template locations` | [T12](./active/E14-direct-template-authoring/T12-feat-fields.md) |
| `E14-T13` | `从选中内容提取内置样式，预览影响后应用` | `[feat]` | `DONE` | `E14-T09` | `8e13c7b [feat] Capture verified Word formatting and reuse text styles and picture placement` | [T13](./active/E14-direct-template-authoring/T13-feat-capture-styles.md) |
| `E14-T14` | `按需编辑页面、页眉页脚、编号与目录` | `[feat]` | `TODO` | `E14-T13` | - | [T14](./active/E14-direct-template-authoring/T14-feat-page-settings.md) |
| `E14-T15` | `保留完整示例，隔离正式文档与写作 Agent` | `[feat]` | `TODO` | `E14-T11`, `E14-T12`, `E14-T13` | - | [T15](./active/E14-direct-template-authoring/T15-feat-examples.md) |
| `E14-T16` | `切换完整示例和新建文档的 Word 真实预览` | `[feat]` | `TODO` | `E14-T14`, `E14-T15` | - | [T16](./active/E14-direct-template-authoring/T16-feat-word-proof.md) |
| `E14-T17` | `在固定表格中开放指定单元格填写` | `[feat]` | `TODO` | `E14-T12`, `E14-T16` | - | [T17](./active/E14-direct-template-authoring/T17-feat-form-cells.md) |
| `E14-T18` | `按指定样板行新增数据行，保留表头与固定列` | `[feat]` | `TODO` | `E14-T17` | - | [T18](./active/E14-direct-template-authoring/T18-feat-repeat-rows.md) |
| `E14-T19` | `提取可复用表格样式，以新数据从零建表` | `[feat]` | `TODO` | `E14-T13`, `E14-T16` | - | [T19](./active/E14-direct-template-authoring/T19-feat-new-tables.md) |
| `E14-T20` | `让写作 Agent 按模板权限填写、增行和生成新表` | `[feat]` | `TODO` | `E14-T18`, `E14-T19` | - | [T20](./active/E14-direct-template-authoring/T20-feat-agent-writing.md) |
| `E14-T21` | `验证固定段落前后独立写作，按专项契约接入` | `[feat]` | `TODO` | `E14-T02`, `E14-T11`, `E14-T20`, `E12` | - | [T21](./active/E14-direct-template-authoring/T21-feat-interior-locks.md) |
| `E14-T22` | `实测并优化长文档首屏、悬停、跨页拖选和重排` | `[perf]` | `TODO` | `E14-T09`, `E14-T16`, `E14-T18`, `E14-T19` | - | [T22](./active/E14-direct-template-authoring/T22-perf-long-documents.md) |
| `E14-T23` | `锁定制模、复用、示例隔离与 Agent 编辑回归` | `[test]` | `TODO` | `E14-T21`, `E14-T22` | - | [T23](./active/E14-direct-template-authoring/T23-test-workflow-regression.md) |
| `E14-T24` | `实机完成六份制模、脱离原稿复用和 Word 零像素验收` | `[spike]` | `TODO` | `E14-T23` | - | [T24](./active/E14-direct-template-authoring/T24-spike-desktop-acceptance.md) |
| `E12` | **`多正文区全栈升级`** · `固定说明前后可独立写作，先评审专项 ADR，验证旧版拒读后接入写作端` | Epic | `TODO` | `E11`, `E14-T02` | - | [EPIC.md](./active/E12-multi-body-regions-fullstack/EPIC.md) |
| `E12-T01` | `评审多正文结构、兼容策略与写入边界` | `[docs]` | `TODO` | `E11`, `E14-T02` | - | [T01](./active/E12-multi-body-regions-fullstack/T01-docs-writing-contract.md) |
| `E12-T02` | `统一正文归属、边界插入与整次修改校验` | `[feat]` | `TODO` | `E12-T01` | - | [T02](./active/E12-multi-body-regions-fullstack/T02-feat-writing-ownership.md) |
| `E12-T03` | `保存模板固定段并生成独立写作快照` | `[feat]` | `TODO` | `E12-T02` | - | [T03](./active/E12-multi-body-regions-fullstack/T03-feat-master-projection.md) |
| `E12-T04` | `保留正文归属并验证双端 ODXML 往返` | `[feat]` | `TODO` | `E12-T02` | - | [T04](./active/E12-multi-body-regions-fullstack/T04-feat-odxml-roundtrip.md) |
| `E12-T05` | `校验文档包、固定资源与原子保存` | `[feat]` | `TODO` | `E12-T03`, `E12-T04` | - | [T05](./active/E12-multi-body-regions-fullstack/T05-feat-document-package.md) |
| `E12-T06` | `用旧版实测拒读、文件保全与单正文兼容` | `[spike]` | `TODO` | `E12-T05` | - | [T06](./active/E12-multi-body-regions-fullstack/T06-spike-reader-compatibility.md) |
| `E12-T07` | `贯通打开、另存、自动保存与崩溃恢复` | `[feat]` | `TODO` | `E12-T06` | - | [T07](./active/E12-multi-body-regions-fullstack/T07-feat-save-recovery.md) |
| `E12-T08` | `守住正文编辑、源码、撤销和资源边界` | `[feat]` | `TODO` | `E12-T07` | - | [T08](./active/E12-multi-body-regions-fullstack/T08-feat-edit-transactions.md) |
| `E12-T09` | `逐条审阅时重新校验正文归属和剩余提案` | `[feat]` | `TODO` | `E12-T08` | - | [T09](./active/E12-multi-body-regions-fullstack/T09-feat-review-targets.md) |
| `E12-T10` | `按原顺序生成 Word 正文、固定段和分节` | `[feat]` | `TODO` | `E12-T05` | - | [T10](./active/E12-multi-body-regions-fullstack/T10-feat-word-assembly.md) |
| `E12-T11` | `统一标题编号、交叉引用和目录定位` | `[feat]` | `TODO` | `E12-T10` | - | [T11](./active/E12-multi-body-regions-fullstack/T11-feat-numbering-contents.md) |
| `E12-T12` | `验证 Word 预览、普通导出、PDF 与打印` | `[feat]` | `TODO` | `E12-T08`, `E12-T11` | - | [T12](./active/E12-multi-body-regions-fullstack/T12-feat-preview-export.md) |
| `E12-T13` | `按正文归属对齐修订并保护中间固定内容` | `[feat]` | `TODO` | `E12-T09`, `E12-T11` | - | [T13](./active/E12-multi-body-regions-fullstack/T13-feat-tracked-export.md) |
| `E12-T14` | `让 Agent 识别可写目标，拒绝越界或过期批次` | `[feat]` | `TODO` | `E12-T09`, `E12-T12`, `E12-T13` | - | [T14](./active/E12-multi-body-regions-fullstack/T14-feat-agent-targets.md) |
| `E12-T15` | `在连续文档中标明固定段，支持导航、复制和字数统计` | `[feat]` | `TODO` | `E12-T09`, `E12-T12` | - | [T15](./active/E12-multi-body-regions-fullstack/T15-feat-continuous-writer.md) |
| `E12-T16` | `从已验证模板创建独立文档并安全处理升级` | `[feat]` | `TODO` | `E12-T06`, `E12-T14`, `E12-T15` | - | [T16](./active/E12-multi-body-regions-fullstack/T16-feat-detached-creation.md) |
| `E12-T17` | `固化跨端、旧版兼容与跨固定段回归用例` | `[test]` | `TODO` | `E12-T16` | - | [T17](./active/E12-multi-body-regions-fullstack/T17-test-workflow-regression.md) |
| `E12-T18` | `实机验收脱离原稿写作、Agent 和 Word 修订` | `[spike]` | `TODO` | `E12-T17` | - | [T18](./active/E12-multi-body-regions-fullstack/T18-spike-desktop-acceptance.md) |
| `E05` | **`按需补齐文档表达能力`** · `根据 E13 实测缺口拆分编号、表格、图文等任务，近似预览独立评估` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |

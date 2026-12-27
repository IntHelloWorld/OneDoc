# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E14` | **`当前主线 · 四份文档的制模与写作 MVP`** · `验证固定、填写、写作、模板复用、AI 协作与 Word 导出` | Epic | `TODO` | `E13` | - | [EPIC.md](./active/E14-direct-template-authoring/EPIC.md) |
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
| `E14-T14` | `按需编辑页面、页眉页脚、编号与目录` | `[feat]` | `DONE` | `E14-T13` | `b4988f0 [feat] Preserve independent Word stories when editing direct page settings` | [T14](./active/E14-direct-template-authoring/T14-feat-page-settings.md) |
| `E14-T15` | `保留完整示例，隔离正式文档与写作 Agent` | `[feat]` | `DONE` | `E14-T11`, `E14-T12`, `E14-T13` | `7d426bd [feat] Isolate Studio proofs and private references from writing tools` | [T15](./active/E14-direct-template-authoring/T15-feat-examples.md) |
| `E14-T16` | `切换完整示例和新建文档的 Word 真实预览` | `[feat]` | `DONE` | `E14-T14`, `E14-T15` | `2558491 [feat] Switch between complete and starting Word proofs in Studio` | [T16](./active/E14-direct-template-authoring/T16-feat-word-proof.md) |
| `E14-T17` | `在固定表格中开放指定单元格填写` | `[feat]` | `DONE` | `E14-T12`, `E14-T16` | `899933f [feat] Set and enforce fill permissions for fixed form cells` | [T17](./active/E14-direct-template-authoring/T17-feat-form-cells.md) |
| `E14-T18` | `按指定样板行新增数据行，保留表头与固定列` | `[feat]` | `DONE` | `E14-T17` | `54cc729 [feat] Append independent rows from an approved fixed table pattern` | [T18](./active/E14-direct-template-authoring/T18-feat-repeat-rows.md) |
| `E14-T19` | `提取可复用表格样式，以新数据从零建表` | `[feat]` | `DONE` | `E14-T13`, `E14-T16` | `62e3173 [feat] Capture reusable table layouts and build fresh tables from new data` | [T19](./active/E14-direct-template-authoring/T19-feat-new-tables.md) |
| `E14-T20` | `让写作 Agent 按模板权限填写、增行和生成新表` | `[feat]` | `DONE` | `E14-T18`, `E14-T19` | `9b810bf [feat] Review permitted Agent field and table actions as one batch` | [T20](./active/E14-direct-template-authoring/T20-feat-agent-writing.md) |
| `E14-T21` | `验证固定段落前后独立写作，按专项契约接入` | `[feat]` | `DONE` | `E14-T02`, `E14-T11`, `E14-T20`, `E12` | `3aa5004 [feat] Review fixed interior ranges in the Studio paragraph strip` | [T21](./active/E14-direct-template-authoring/T21-feat-interior-locks.md) |
| `E14-T25` | `定义原生固定区与局部编辑的边界和兼容规则` | `[docs]` | `DONE` | `E14-T21` | `339adc7 [docs] Define selective Word conversion and native fixed regions in Studio` | [T25](./active/E14-direct-template-authoring/T25-docs-hybrid-contract.md) |
| `E14-T26` | `在原稿页面先选可写区，明确确认其余内容固定` | `[feat]` | `DONE` | `E14-T25` | `cf1947a [fix] Enforce reference-only sessions and strict native bookmark pairing` | [T26](./active/E14-direct-template-authoring/T26-feat-source-range.md) |
| `E14-T27` | `保留两端原生结构，仅转换选区并完成独立保存与导出` | `[feat]` | `DONE` | `E14-T26` | `5fd0862 [feat] Keep native Word edges around a confirmed editable span through detached writing` | [T27](./active/E14-direct-template-authoring/T27-feat-native-slot.md) |
| `E14-T32` | `核查六份原稿原生保留范围及嵌入对象安全边界` | `[spike]` | `DONE` | `E14-T25` | `Spike / Go for passive spans, reject embedded objects` | [T32](./active/E14-direct-template-authoring/T32-spike-native-safety.md) |
| `E14-T33` | `保留单节固定版式、页眉页脚和实时页码` | `[feat]` | `DONE` | `E14-T27`, `E14-T32` | `6297c94 [feat] Preserve native paragraph and table formatting with live Word page footers` | [T33](./active/E14-direct-template-authoring/T33-feat-native-page.md) |
| `E14-T34` | `一次校验并分别转换多个可写区，跳过中间的固定原文` | `[feat]` | `DONE` | `E14-T27` | `cd8bbdc [feat] Convert ordered Word writing spans atomically against one checked source` | [T34](./active/E14-direct-template-authoring/T34-feat-ordered-spans.md) |
| `E14-T28` | `用红头文件和论文跑通首版，核准科技报告与申请书的安全输入` | `[feat]` | `DONE` | `E14-T33` | `9948fac [feat] Preserve checked Word content in report and proposal templates` | [T28](./active/E14-direct-template-authoring/T28-feat-native-sections.md) |
| `E14-T29` | `在多个写作区之间保留固定原文，支持撤销和独立保存` | `[feat]` | `DONE` | `E14-T34` | `ef1c0da [feat] Author separate writing regions around fixed Word content` | [T29](./active/E14-direct-template-authoring/T29-feat-hybrid-regions.md) |
| `E14-T30` | `开放固定文字和表格中指定单元格的基础填写` | `[feat]` | `TODO` | `E14-T29` | - | [T30](./active/E14-direct-template-authoring/T30-feat-native-fields.md) |
| `E14-T31` | `区分初始内容与仅供制模的示例，核对新建文档效果` | `[feat]` | `TODO` | `E14-T30` | - | [T31](./active/E14-direct-template-authoring/T31-feat-hybrid-proofs.md) |
| `E14-T35` | `整合固定、填写和写作交互，完成四份模板的人工制模与复用` | `[feat]` | `TODO` | `E14-T28`, `E14-T31` | - | [T35](./active/E14-direct-template-authoring/T35-feat-studio-workflow.md) |
| `E14-T36` | `用自然语言完成填写、分区写作、审阅和 Word 导出` | `[spike]` | `TODO` | `E14-T35` | - | [T36](./active/E14-direct-template-authoring/T36-spike-ai-writing.md) |
| `E14-T23` | `回归模板复用、权限保护、示例隔离和独立导出` | `[test]` | `TODO` | `E14-T36` | - | [T23](./active/E14-direct-template-authoring/T23-test-workflow-regression.md) |
| `E14-T24` | `验收四份文档的制模、人工与 AI 写作及 Word 导出` | `[spike]` | `TODO` | `E14-T23` | - | [T24](./active/E14-direct-template-authoring/T24-spike-desktop-acceptance.md) |
| `E15` | **`MVP 后续 · 长文档性能专项`** · `保留原 E14-T22 成果，暂缓实施` | Epic | `TODO` | `E14` | - | [EPIC.md](./active/E15-long-document-performance/EPIC.md) |
| `E15-T01` | `原 E14-T22 · 待两份原稿可安全编辑后复测重排、定位与内存` | `[perf]` | `BLOCKED` | `E14` | `Codex / task/E14-T22-long-documents` | [T01](./active/E15-long-document-performance/T01-perf-long-documents.md) |
| `E05` | **`按需补齐文档表达能力`** · `根据 E13、E14 实测缺口拆分编号、表格、图文等任务，近似预览独立评估` | Epic | `TODO` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E05-T01` | `保留行内格式显式关闭与继承的区别` | `[fix]` | `DONE` | `E04` | `9494076 [fix] Preserve explicit emphasis resets through direct Word authoring and ODXML` | [T01](./active/E05-rich-content-and-fallback/T01-fix-emphasis-resets.md) |
| `E05-T02` | `保留单元格的段落间距和首选宽度` | `[feat]` | `DONE` | `E04` | `cf1be87 [feat] Preserve Word table spacing, physical widths and text contrast during direct authoring` | [T02](./active/E05-rich-content-and-fallback/T02-feat-cell-spacing.md) |
| `E05-T03` | `按节校验原稿中的页眉页脚归属和引用` | `[fix]` | `DONE` | `E08` | `0f51ff4 [fix] Validate direct Word headers and footers within their source sections` | [T03](./active/E05-rich-content-and-fallback/T03-fix-section-stories.md) |
| `E05-T04` | `保留段落底边框及其线宽、间距和颜色` | `[feat]` | `DONE` | `E04` | `6c01b8e [feat] Preserve measured paragraph bottom borders in direct Word templates` | [T04](./active/E05-rich-content-and-fallback/T04-feat-paragraph-borders.md) |
| `E05-T05` | `独立保留各单元格的段落对齐方式` | `[fix]` | `DONE` | `E05-T02` | `7c6164d [fix] Preserve inherited cell alignment and contrast independently of table placement` | [T05](./active/E05-rich-content-and-fallback/T05-fix-cell-alignment.md) |
| `E05-T06` | `从已固定的原稿继承制模默认字体、颜色及排版` | `[fix]` | `DONE` | `E14-T09` | `ef452d9 [fix] Seed direct Studio body typography from the pinned DOCX source` | [T06](./active/E05-rich-content-and-fallback/T06-fix-source-typography.md) |
| `E05-T07` | `保留原稿表格样式继承和直接覆盖` | `[feat]` | `DONE` | `E05-T05` | `a741315 [feat] Resolve native table styles and preserve row placement in direct drafts` | [T07](./active/E05-rich-content-and-fallback/T07-feat-table-style.md) |
| `E05-T08` | `保留高亮显式关闭与继承的区别` | `[feat]` | `DONE` | `E05-T01` | `3e2780b [feat] Preserve explicit highlight resets on text and paragraph marks` | [T08](./active/E05-rich-content-and-fallback/T08-feat-highlight-reset.md) |
| `E05-T09` | `保留按百分之一行设置的段前和段后间距` | `[feat]` | `DONE` | `E05-T04` | `974a4bf [feat] Preserve line-based paragraph spacing through direct Word authoring` | [T09](./active/E05-rich-content-and-fallback/T09-feat-line-spacing.md) |
| `E05-T10` | `完整容纳长文档的独立段落版式` | `[feat]` | `DONE` | `E05-T04` | `3a47215 [feat] Retain up to 512 distinct paragraph layouts in long templates` | [T10](./active/E05-rich-content-and-fallback/T10-feat-paragraph-capacity.md) |
| `E05-T11` | `分别保留普通文字与复杂文字的粗体和斜体` | `[feat]` | `DONE` | `E05-T01` | `8ee3102 [feat] Preserve independent Word script emphasis and reject unintended inherited formatting` | [T11](./active/E05-rich-content-and-fallback/T11-feat-script-emphasis.md) |
| `E05-T12` | `规范化同格式相邻文本并保留空白与标记边界` | `[fix]` | `DONE` | `E05-T07` | `9ba820e [fix] Join adjacent equivalent text runs before direct Word projection` | [T12](./active/E05-rich-content-and-fallback/T12-fix-equivalent-runs.md) |
| `E05-T13` | `保留无边框两种原生语义并核对单元格边线交点` | `[fix]` | `DONE` | `E05-T07`, `E05-T12` | `ed6ec0e [fix] Preserve distinct Word border suppression values on tables and cells` | [T13](./active/E05-rich-content-and-fallback/T13-fix-table-border-none.md) |

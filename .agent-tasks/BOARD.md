# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E13` | **`当前主线 · 高保真样式工作室`** · `从 DOCX 手动制模，脱离原件复用，六份同内容导出在 Word 中逐页一致` | Epic | `TODO` | `E11` | - | [EPIC.md](./active/E13-manual-style-studio/EPIC.md) |
| `E13-T01` | `建立 Word 逐页对比工具，校验本机样本` | `[test]` | `DONE` | `E11` | `64e43db [test] compare full Word renders against verified local DOCX inputs` | [T01](./active/E13-manual-style-studio/T01-test-word-comparison.md) |
| `E13-T02` | `实测初始制模流程，保留原始基线和阻塞点` | `[spike]` | `DONE` | `E13-T01` | `Spike / Go for T03, No-Go for fidelity` | [T02](./active/E13-manual-style-studio/T02-spike-baseline.md) |
| `E13-T03` | `手动起稿、四区工作台与草稿撤销` | `[feat]` | `DONE` | `E13-T02` | `33294b0 [feat] start manual template drafts with isolated history and reference previews` | [T03](./active/E13-manual-style-studio/T03-feat-workbench.md) |
| `E13-T04` | `范文定位、手动划区与固定版面保留` | `[feat]` | `DONE` | `E13-T03` | `e5ee9be [feat] select and adjust manual Word regions from source blocks and PDF anchors` | [T04](./active/E13-manual-style-studio/T04-feat-zoning.md) |
| `E13-T05` | `查看原文的实际排版属性，对照模板设置` | `[feat]` | `DONE` | `E13-T04` | `4d2537e [feat] inspect original Word formatting beside a chosen template role` | [T05](./active/E13-manual-style-studio/T05-feat-format-inspector.md) |
| `E13-T06` | `手动配置排版并刷新 Word 对照预览` | `[feat]` | `DONE` | `E13-T05` | `83f6356 [feat] edit template roles and refresh explicit full-document Word previews` | [T06](./active/E13-manual-style-studio/T06-feat-style-preview.md) |
| `E13-T07` | `配置段落、表格与页眉页脚填写项，支持重划和撤销` | `[feat]` | `DONE` | `E13-T04` | `b778866 [feat] stage reversible template fields in isolated Word and library drafts` | [T07](./active/E13-manual-style-studio/T07-feat-field-editor.md) |
| `E13-T08` | `保存净版模板，脱离原件新建文档并导出` | `[feat]` | `DONE` | `E13-T06`, `E13-T07` | `cce6e5b [feat] deliver clean Studio templates and pin independent document exports` | [T08](./active/E13-manual-style-studio/T08-feat-template-delivery.md) |
| `E13-T09` | `红头公文制模验收，验证直接格式与版记` | `[spike]` | `DONE` | `E13-T08` | `Spike / Go for T10` | [T09](./active/E13-manual-style-studio/T09-spike-redhead.md) |
| `E13-T14` | `保留正文所在原分节的页眉页脚继承与页码` | `[fix]` | `DONE` | `E13-T09` | `24a25e4 [fix] preserve inherited Word stories within a manually selected section` | [T14](./active/E13-manual-style-studio/T14-fix-native-story-inheritance.md) |
| `E13-T15` | `按原分节起点计算目录页码` | `[fix]` | `DONE` | `E13-T09` | `32e1b00 [fix] measure printed contents pages from the native section restart` | [T15](./active/E13-manual-style-studio/T15-fix-toc-page-origin.md) |
| `E13-T16` | `保留目录格式、固定标题和可跳转的页码引用` | `[feat]` | `DONE` | `E13-T09` | `5e0ced2 [feat] rebuild linked Word contents from retained and editable headings` | [T16](./active/E13-manual-style-studio/T16-feat-linked-native-toc.md) |
| `E13-T17` | `保留原生标题编号的悬挂缩进与段落间距` | `[fix]` | `DONE` | `E13-T09` | `9c1db62 [fix] preserve native numbered heading indents until explicitly reset` | [T17](./active/E13-manual-style-studio/T17-fix-numbered-heading-layout.md) |
| `E13-T18` | `评估固定区矢量图与行内公式的安全呈现方式` | `[spike]` | `DONE` | `E13-T09` | `Spike / Go for T19 and T20` | [T18](./active/E13-manual-style-studio/T18-spike-safe-artwork.md) |
| `E13-T19` | `在 Word 模板固定区保留经过校验的原生矢量图` | `[feat]` | `DONE` | `E13-T18` | `370d49e [feat] preserve validated native vector drawings in fixed Word stories` | [T19](./active/E13-manual-style-studio/T19-feat-native-vector-artwork.md) |
| `E13-T20` | `验证行内公式原生编辑与旧版公式预览的保留方式` | `[spike]` | `DONE` | `E13-T18` | `Spike / Go for typed math, No-Go for existing reuse` | [T20](./active/E13-manual-style-studio/T20-spike-inline-equation.md) |
| `E13-T21` | `清理残留的嵌入对象标记并拒绝带有嵌入文件的托管模板` | `[fix]` | `DONE` | `E13-T20` | `d21a0c4 [fix] reject embedded objects before pinning managed Word templates` | [T21](./active/E13-manual-style-studio/T21-fix-embedded-object-boundary.md) |
| `E13-T22` | `明确报告可编辑正文中旧版公式和原生公式的转换损失` | `[fix]` | `DONE` | `E13-T20` | `587003c [fix] surface native and embedded equation losses in the Word conversion review` | [T22](./active/E13-manual-style-studio/T22-fix-equation-loss-warning.md) |
| `E13-T23` | `为正文增加可保存、可编辑的行内原生公式` | `[feat]` | `DONE` | `E13-T22` | `c779934 [feat] edit inline Office Math through ODXML and native Word conversion` | [T23](./active/E13-manual-style-studio/T23-feat-inline-office-math.md) |
| `E13-T24` | `按经确认的导出方式处理旧版 MathType 行内公式` | `[feat]` | `DONE` | `E13-T23` | `f7c568f [feat] convert supported inline MathType equations to native Office Math` | [T24](./active/E13-manual-style-studio/T24-feat-legacy-equation-import.md) |
| `E13-T25` | `为同级标题单独设置段距与原生悬挂缩进` | `[feat]` | `DONE` | `E13-T17` | `31c632c [feat] apply reusable heading layout variants to individual headings` | [T25](./active/E13-manual-style-studio/T25-feat-heading-layout-controls.md) |
| `E13-T26` | `重建跨段目录与原生分页引用` | `[feat]` | `DONE` | `E13-T16` | `26208d6 [feat] rebuild multi-paragraph Word contents and review stale links` | [T26](./active/E13-manual-style-studio/T26-feat-complex-native-contents.md) |
| `E13-T27` | `为冲突的 Word 标题域单独绑定填写项` | `[feat]` | `DONE` | `E13-T26` | `0520dc1 [feat] bind individual Word title results to independent fields` | [T27](./active/E13-manual-style-studio/T27-feat-independent-title-fields.md) |
| `E13-T28` | `复现 Word 刷新后的目录行距与制表位` | `[fix]` | `DONE` | `E13-T26` | `ff3ca2e [fix] honor refreshed Word contents spacing and tab stops` | [T28](./active/E13-manual-style-studio/T28-fix-native-contents-spacing.md) |
| `E13-T29` | `按完整图文稿复核正文分页和公式位置` | `[spike]` | `DONE` | `E13-T26` | `Spike / No-Go for illustrated replay` | [T29](./active/E13-manual-style-studio/T29-spike-illustrated-body-layout.md) |
| `E13-T36` | `将 Word 验收清单与对比工具统一为六份 DOCX` | `[test]` | `DONE` | `E13-T01` | `a980d85 [test] require six DOCX files for Word acceptance` | [T36](./active/E13-manual-style-studio/T36-test-word-corpus.md) |
| `E13-T10` | `学术报告和课程论文制模验收，验证封面、目录和复用` | `[spike]` | `DONE` | `E13-T09`, `E13-T14`, `E13-T15`, `E13-T16`, `E13-T17`, `E13-T25`, `E13-T36` | `Spike / Go for T11 on retained cases` | [T10](./active/E13-manual-style-studio/T10-spike-academic.md) |
| `E13-T37` | `修复无填充表头在 Word 中导出白字` | `[fix]` | `DONE` | `E13-T10` | `7b767eb [fix] respect header typography when Word table fill is absent` | [T37](./active/E13-manual-style-studio/T37-fix-table-header-ink.md) |
| `E13-T38` | `支持可编辑标题中的局部字形` | `[feat]` | `DONE` | `E13-T10` | `d2dc471 [feat] preserve inline formatting in editable headings` | [T38](./active/E13-manual-style-studio/T38-feat-heading-runs.md) |
| `E13-T39` | `支持正文局部上标` | `[feat]` | `DONE` | `E13-T10` | `f75750a [feat] keep superscript text editable across Word and OneDoc` | [T39](./active/E13-manual-style-studio/T39-feat-script-position.md) |
| `E13-T40` | `保留可编辑表格的跨格、错列与多段单元格` | `[feat]` | `DONE` | `E13-T10` | `479e160 [fix] reject lossy grid replacements and empty grid input` | [T40](./active/E13-manual-style-studio/T40-feat-table-grid.md) |
| `E13-T41` | `保留正文表格的宽度、行高、边框与底纹` | `[feat]` | `DONE` | `E13-T40` | `ff6356d [feat] define reusable Word table layouts with absolute column widths` | [T41](./active/E13-manual-style-studio/T41-feat-table-layout.md) |
| `E13-T42` | `保留正文图片的显式尺寸、裁剪和浮动布局` | `[feat]` | `DONE` | `E13-T10` | `8e1ec97 [fix] preserve legacy Word picture scaling and reserve shape identifiers` | [T42](./active/E13-manual-style-studio/T42-feat-picture-layout.md) |
| `E13-T43` | `安全支持旧绘图的静态预览与绕排` | `[feat]` | `DONE` | `E13-T10` | `84029f5 [feat] import and place passive line drawings in editable paragraphs` | [T43](./active/E13-manual-style-studio/T43-feat-passive-artwork.md) |
| `E13-T44` | `支持局部字体与中西文标点字形选择` | `[feat]` | `DONE` | `E13-T39` | `1611d32 [feat] preserve explicit font slots and spacing in editable runs` | [T44](./active/E13-manual-style-studio/T44-feat-inline-fonts.md) |
| `E13-T45` | `支持可复用的正文段落版式与精确行距` | `[feat]` | `DONE` | `E13-T39` | `4da29a4 [feat] apply reusable paragraph layouts to body text and headings` | [T45](./active/E13-manual-style-studio/T45-feat-paragraph-layout.md) |
| `E13-T46` | `消除紧凑表格后多余的行高` | `[fix]` | `DONE` | `E13-T45` | `0bc0d41 [fix] remove compact table separator height before body text` | [T46](./active/E13-manual-style-studio/T46-fix-table-separator.md) |
| `E13-T47` | `支持表格单元格结束标记独立加粗` | `[feat]` | `DONE` | `E13-T46` | `a252deb [feat] control final cell mark weight without changing table text` | [T47](./active/E13-manual-style-studio/T47-feat-cell-end-marks.md) |
| `E13-T11` | `技术报告与复杂表单验收，验证合并单元格、底纹和图形` | `[spike]` | `DONE` | `E13-T10`, `E13-T37`, `E13-T38`, `E13-T39`, `E13-T40`, `E13-T41`, `E13-T42`, `E13-T43`, `E13-T44`, `E13-T45`, `E13-T46`, `E13-T47` | `Spike / Go for T12` | [T11](./active/E13-manual-style-studio/T11-spike-forms.md) |
| `E13-T48` | `保留两个原生分节符之间的页眉页脚链接和连续页码` | `[fix]` | `DONE` | `E13-T11` | `3aff319 [fix] retain numbering and linked stories between native section breaks` | [T48](./active/E13-manual-style-studio/T48-fix-linked-sections.md) |
| `E13-T49` | `保留原生文档的纯色页面背景` | `[fix]` | `DONE` | `E13-T11` | `b8e197d [fix] preserve validated solid page colors in Word templates` | [T49](./active/E13-manual-style-studio/T49-fix-solid-background.md) |
| `E13-T50` | `明确区分导出留白与恢复模板占位符` | `[feat]` | `DONE` | `E13-T11` | `bef94dd [feat] distinguish intentional blank fields from template defaults` | [T50](./active/E13-manual-style-studio/T50-feat-intentional-blank.md) |
| `E13-T51` | `为段落标记设置独立粗细并给分页符指定版式` | `[feat]` | `DONE` | `E13-T47` | `5b99cdd [feat] style paragraph marks and standalone page breaks independently` | [T51](./active/E13-manual-style-studio/T51-feat-paragraph-break-marks.md) |
| `E13-T12` | `标书与申报书制模验收，验证长文档与跨节排版` | `[spike]` | `DONE` | `E13-T11`, `E13-T48`, `E13-T49`, `E13-T50`, `E13-T51` | `Spike / Go for T13` | [T12](./active/E13-manual-style-studio/T12-spike-tender-proposal.md) |
| `E13-T52` | `预览更新时等待还原位置的可见页绘制完成` | `[fix]` | `DONE` | `E13-T12` | `9938090 [fix] keep the current PDF visible until the restored viewport has painted` | [T52](./active/E13-manual-style-studio/T52-fix-painted-viewport.md) |
| `E13-T13` | `跨层回归与六份 DOCX 的 Word 一致性复验` | `[test]` | `DONE` | `E13-T12`, `E13-T52` | `4fa2b4a [test] exercise manual template authoring and detached Word delivery` | [T13](./active/E13-manual-style-studio/T13-test-workflow-regression.md) |
| `E05` | **`按需补齐文档表达能力`** · `根据 E13 实测缺口拆分编号、表格、图文等任务，近似预览独立评估` | Epic | `PLANNING` | `E02-T01`, `E02-T06`, `E03`, `E04`, `E08` | - | [EPIC.md](./active/E05-rich-content-and-fallback/EPIC.md) |
| `E12` | **`多正文区全栈升级`** · `真实制模需要多个独立可写区时再展开，先评审专项 ADR` | Epic | `PLANNING` | `E11` | - | [EPIC.md](./active/E12-multi-body-regions-fullstack/EPIC.md) |

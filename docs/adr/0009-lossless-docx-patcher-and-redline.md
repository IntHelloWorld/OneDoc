# ADR-0009：外部 `.docx` 字节保留式无损修订与 AST 红线导出

- **Status**: Accepted（2026-11）
- **关联规范**：[STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) · [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)

---

## 背景

[ADR-0001](./0001-ooxml-deterministic-compiler.md) 确立了“语义 AST + 确定性编译”作为新编文档的主路线，但真实办公场景中用户经常需要审校外部发来的合同、标书或公文 `.docx`。此类存量 `.docx` 往往包含复杂的主题配色、页眉页脚徽标、SmartArt、目录域、浮动图形甚至宏：如果强行先逆向导入 OneDoc AST 再全量重新编译输出，必然造成不支持元素的静默丢失，无法满足法务与公文审校对“原件零破坏”的底线要求。

与此同时，对于 OneDoc 原生 `.od` 文档的 AI 修订审阅，用户不仅需要在画布内看块级 Diff，还需要导出标准 Word 修订痕迹（Track Changes）`.docx` 发送给协作者在 Microsoft Word / WPS 中逐条接受或拒绝。

## 决策

1. **外部 `.docx` 实行“只读隔离 + 字节保留式外科修订”（`inspect_docx_paragraphs` + `patch_docx`）**：
   - 前端与 Agent 强制将工作区外部 `.docx` 视为只读文件（`od_*` 工具显式拒绝改写，必须经用户显式操作才会转换为 `.od`）；
   - `docx_patcher` 经 [zip_guard.rs](../../src-tauri/src/common/zip_guard.rs) 安全读入源 `.docx`，扫描 `word/document.xml` 中各 `<w:p>` 的原始字节起止偏移，仅重写命中操作的段落切片并直接拼接回原 XML；所有未修改的 ZIP 条目（主题、媒体、SmartArt、页眉页脚、关系等）**逐字节原样复制**到独立输出副本（默认 `_patched.docx`）；
   - 支持 5 种 `DocxPatchOperation`（`replace_paragraph`、`find_replace`、`insert_after`、`delete_paragraph`、`add_comment`），默认以 Word 原生 `<w:ins>` / `<w:del>` Track Changes 写入（CJK 感知 token LCS，DP 上限 `400_000` 防超长段性能雪崩）；
   - 固化两条 OOXML 完整性守卫：① `insert_after` 克隆 `<w:pPr>` 时**必须剥离 `<w:sectPr>`** 防误分裂分节；② 硬删除表格单元格 `<w:tc>` 内唯一段落时**必须保留空 `<w:p>` 占位**并报 warning，防止 Word 拒开损坏文件。
2. **原生 `.od` AST 红线对比导出（`export_docx_redline`）**：
   - 分别编译 `base_doc` 与 `proposed_doc` 为内存 `.docx`（按 **OD-3 B** 接受可选 `od_path: Option<String>` 加载 `.od` 内嵌图片），按 `DocBlock` 与 `w:body` 顶层元素的精确顺序映射 + 块 ID / CJK Bigram Dice 对齐生成带 Word 原生修订痕迹的对比 `.docx`。

## 权衡与后果

- **优点**：外部复杂 `.docx` 审校实现真正的样式与资产零损，同时为原生 `.od` 文档提供可直接交付 Word/WPS 审阅的标准红线稿。
- **代价与红线**：`export_docx_redline` 强依赖 `docx_compiler` 对 `w:body` 顶层元素的确定性发射顺序（尤其是表格后空距段与首节融合逻辑），因此 `docx_compiler` 的发射顺序属于不可破坏契约，由 G2 + G4 黄金测试共同锁定。

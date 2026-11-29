# ADR-0004：前后端同构的确定性多级标题编号

- **Status**: Accepted（Amended — 2026-11 · 执行方向 **OD-1 B**）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-004

---

### 背景
Microsoft Word 的 `w:numbering` 自动多级列表 XML 结构极为脆弱，一旦在不同机器的 Word / WPS 之间打开，或与中文“一、 / （一） / 第X章”混用时，极易出现编号丢失、缩进错位或编号重启异常。

### 决策
- 在 `StyleProfile.numbering` 中显式声明四级编号模板（支持 `{zh1}` 中文数字与 `{n1}` 阿拉伯数字占位符）。
- 前端 [style/cssMapper.ts](../../src/lib/style/cssMapper.ts) 与后端 [docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs) 实现**完全一致的计数状态机与防重复前缀守卫**（若标题文本已带相同前缀则不再重复拼接），在编译阶段将真实编号文字写入标题段落，同时保留 `<w:outlineLvl>` 以确保 Word 导航窗格与自动目录（TOC）完全可用。
- 在 System Prompt（[agent/index.ts](../../src/lib/agent/index.ts)）中明确要求 Agent 在 `heading.text` 中仅输出纯标题文字。

### 权衡与后果
- **优点**：OneDoc 预览与 Word / WPS 打开的标题编号 100% 一致，彻底消除中式公文/标书编号错乱；切换样式模板时，所有标题瞬间在“1.1 / 一、（一） / 第一章”之间无损重构。
- **局限**：如果用户导出后在 Word 内手动拖拽章节顺序，需在 Word 中手动调整文本编号（或重新导回 OneDoc 编译）。

---

## 修订记录（Amendment）

- **2026-11（OD-1 B Rust 原生编号引擎落地）**：
  1. 编号状态机在原有 4 级计数基础上新增了 `schemeId`、`suffix`（`"none" | "space"`）、免编号标题名单 `unnumberedTitles`、H1 免编号子树传播（`inUnnumberedH1`）、4 位年份/小数/词组防误拆剥离以及正文过期交叉引用检测（完整规格见 [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)）。
  2. **按已拍板方向 OD-1 B**，Rust L1 原生编号引擎 [src-tauri/src/numbering/mod.rs](../../src-tauri/src/numbering/mod.rs)（`numerals` / `parser` / `plan` / `cross_ref`）已直接接入 `docx_compiler/` 并删除旧死代码 `format_heading_number`，由 5 组共享黄金夹具 `src-tauri/tests/fixtures/numbering/*.json`（[numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs)）锁死跨端等价性。
  3. 前端 `src/lib/tauri/documentApi.ts` 中的临时前置注入 `prepareDocForCompile` 已随 TS [src/lib/numbering/index.ts](../../src/lib/numbering/index.ts) 对齐彻底移除，实现真正的前后端原生同构。

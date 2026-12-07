# E03-T03：`[feat]` `FieldCacheHints` 目录真实页码闭环与去更新域弹窗

- **子任务 ID**：`E03-T03`
- **所属主任务**：[E03-layout-map-and-sync](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E03-T01`, `E02-T06`

---

## 1. 目标与背景

在保留 `OneDoc` 纯 Rust 确定性 `.docx` 打包路线（绝不通过 Word `SaveAs` 污染包结构）的前提下，通过有界（最多 2 轮）的“编译预览版 → 真值渲染测页 → 提取 `od*` 书签真实页码 → 回灌 `FieldCacheHints` 编译最终版”闭环，写出使用 `TOC 1..4` 样式的真实目录页码，并在收敛成功时省略 `w:updateFields="true"` 与 `w:dirty="true"`，消除 Word 打开时的“是否更新域”弹窗。

---

## 2. 涉及文件与符号

- `src-tauri/src/models/document.rs` & `src/types/document.ts`：`FieldCacheHints { heading_pages: BTreeMap<String, usize>, total_pages: Option<usize>, converged: bool }`（Zero-`null`）；`src-tauri/tests/ipc_contract.rs`
- `src-tauri/src/pdf_reader.rs`：`extract_pdf_bookmark_pages(pdf_bytes: &[u8]) -> Result<(BTreeMap<String, usize>, usize), String>`（基于 `lopdf` 读取 `/Outlines` + `/Names/Dests` 映射为 1-based 物理页码）
- `src-tauri/src/docx_compiler/{style_builder.rs,body_emitter.rs,media_renderer.rs,ooxml_patch.rs,builtin_shell.rs,native_shell.rs,mod.rs}`：`TOC1..TOC4` 样式生成/探测注入、`FieldCacheHints` 页码消费、`converged` 时省略 `w:updateFields="true"`（并在 `NativeShell` 剥离既有 `<w:updateFields>`）及 `w:dirty="true"`
- `src-tauri/src/render_service/toc_converge.rs`（新建 L3 模块）：`converge_toc_hints_for_export`（最多 2 轮收敛，处理 `IndependentPage` 封面独立编页与 `SectionBreak.page_number_start` 偏移）
- `src-tauri/src/commands/document.rs`：`export_docx` 含 `Toc` 时调用 `RenderServiceManager::converge_toc_hints_for_export` 再纯 Rust 确定性导出
- `src-tauri/src/docx_compiler/tests/toc_hints_tests.rs`、`src-tauri/src/render_service/tests/toc_converge_tests.rs`、`pdf_reader.rs` 单测
- `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}`

---

## 3. 详细技术规格

1. **`FieldCacheHints` 模型与 Zero-`null` 契约**：
   - `total_pages: Option<usize>` 使用 `#[serde(default, skip_serializing_if = "Option::is_none")]`，与 TS `totalPages?: number` 对齐。
2. **Rust 轻量 PDF 书签测页（`pdf_reader.rs`）**：
   - 遍历 `lopdf` Catalog `/Outlines` 链表（支持 PDFDocEncoding 与 UTF-16BE `0xFE 0xFF` `/Title`）及 Catalog `/Dests`、`/Names/Dests` 名称树，提取所有小写 `od*` 书签对应的 1-based 物理页码与总页数。
3. **样式与域缓存回填（`docx_compiler`）**：
   - `BuiltinShell` 写出 `TOC1..TOC4`（`w:name="toc 1".."toc 4"`）；`NativeShell` 优先复用母版中匹配 `toc 1..4` / `TOC1..TOC4` 的现有样式，缺失级别在 `need_toc_styles == true` 时按正文投影补全，非 TOC 文档保持 `styles.xml` 原样字节不变。
   - `emit_toc_block` 按 `heading_pages.get(&block_id)` 写入真实页码（无提示时回落 `approx_page`）；当 `converged == true` 时省略 `w:dirty="true"`，并在 `settings.xml` 省略/移除 `w:updateFields`。
   - 无参数/默认导出路径保持 `field_cache_hints: None`，确保既有 G2 Golden 32 元素测试 100% 兼容。
4. **2 轮收敛闭环与确定性导出（`render_service/toc_converge.rs` + `commands/document.rs`）**：
   - 无 `DocBlock::Toc`、无可用引擎或引擎已熔断时立即返回 `None`（绝不阻塞导出）。
   - Round 1 用 `BookmarkInjectionMode::Preview` + `hints=None` 渲染测页；若所有目标标题与预估页码完全一致则 1 轮提前收敛（`converged = true`）；否则用 Round 1 页码执行 Round 2，前后一致即 `converged = true`，最多 2 轮封顶。
   - 最终导出使用 `BookmarkInjectionMode::Disabled`，同输入字节 SHA-256 100% 确定性。

---

## 4. 验收标准与验证命令

- [ ] `pdf_reader`、`docx_compiler/tests/toc_hints_tests.rs`、`render_service/tests/toc_converge_tests.rs` 与 `ipc_contract.rs` 全部通过。
- [ ] G2/G4 及 16 个 ODXML 夹具零回归；导出字节零 `od*` 书签且两次重复导出 SHA-256 一致。
- [ ] `docs/specs/{STYLE_AND_OOXML.md,IPC_AND_SIDECAR_RPC.md}` 同步完成。
- [ ] `npm run verify` 全绿（Tier 0；含 TOC 实机导出弹窗验证纳入 `E03` Tier 2）。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`coordinator fcf0af85 / swarm:t03-author`
- **Claimed At**：`2026-12-07T17:50:00+08:00`
- **Branch / Base SHA / Worktree**：`task/e03-t03-feat-field-cache-hints-toc-convergence` / `9265c7e` / `swarm share`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (`12c1083`)
- **Blocker**：`-`
- **Next First Action**：Implement `FieldCacheHints`, `pdf_reader::extract_pdf_bookmark_pages`, `docx_compiler` `TOC1..TOC4` & hint/dirty/updateFields control, `render_service/toc_converge.rs` 2-round loop, `export_docx` integration, tests, Word 16.0 TOC check, and specs; pass `npm run verify` + reviewer approval.
- **Decisions**：Wait for Word 16.0 TOC open/update-fields empirical verification; fallback gracefully to `None` when TOC absent or render engine unavailable; always compile final deliverable deterministically with `BookmarkInjectionMode::Disabled`.

## 6. 进度日志（追加写）

- `2026-12-07`：展开 `E03` 创建任务规格。

# E08-T03：`[fix]` 整包 CAS 乐观锁、pin fail-fast、净化补强与标题纲要白名单

- **子任务 ID**：`E08-T03`
- **所属主任务**：[E08-odtpl-and-template-studio-core](./EPIC.md)
- **PR 类型**：`[fix]`
- **前置依赖**：`E08-T02`

---

## 1. 目标与背景

多模型源码核查发现 4 处现有后端隐蔽风险与契约缺口：
1. `compute_shell_hash` 跳过 `customXml/*`，`commit_dotx_upgrade_inner` 仅校验会话基础壳且吞掉 `pin_dotx_snapshot` 错误，`resolve_od_dotx_write_mode` 凭相同 `shellHash` 返回 `InheritExisting` 导致纯角色映射/字段元数据升级漏嵌；
2. `xml_sanitize.rs` 尚未剥离 `w:docVars` 与固定区 `w:vanish` 隐藏文字，`xml_meta.rs` 还会透传第三方 `docProps/custom.xml` 属性；
3. `template_pkg/payload_limits.rs::validate_template_skeleton` 仍允许模板初始纲要携带正文段落与正文表格（当前处于内部开发期，按用户拍板可直接全局收紧）。

本任务在纯后端层一次性修补上述并发一致性与数据安全边界。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/`：
  - `package.rs` & `snapshot_pin.rs`（新增按模板 ID 串行锁与整包 SHA-256 / `templateRevision` 计算与磁盘 CAS 比对 helper）
  - `xml_sanitize.rs` & `xml_meta.rs`（补强 `w:docVars`、`w:vanish` 与第三方 `docProps/custom.xml` 净化规则）
  - `payload_limits.rs`（全局收紧 `validate_template_skeleton` 为仅允许 `DocBlock::Heading` 标题纲要或空大纲；`validate_template_snippets` 继续复用 `validate_blocks_pure_text_table` 允许纯文本/表格片段）
  - `tests.rs` / `pin_and_payload_tests.rs`（同步更新 `test_single_custom_xml_skeleton_snippets_roundtrip_and_image_rejection`）
- `src-tauri/src/commands/template_ops.rs` & `src-tauri/src/commands/style.rs`（`commit_dotx_upgrade_inner`、`save_document_as_dotx_template_inner`、`update_dotx_template_payload_inner`、`update_dotx_heading_numbering_mode`、`resolve_od_dotx_write_mode`）
- `src-tauri/src/models/style.rs`（如有新增 revision 字段遵循 Zero-`null` `skip_serializing_if`）
- `docs/specs/STYLE_AND_OOXML.md`（同步净化与修订令牌规范）

---

## 3. 详细技术规格

1. **按模板 ID 串行化与整包 CAS 乐观锁**：
   - 保留 `shellHash` 作为壳物理结构指纹不变；新增基于整包字节 SHA-256（或覆盖 `shellHash` + 规范化受管 `customXml` 的 `templateRevision`）的并发写入令牌；
   - 所有修改模板库的写入口（升级提交、payload 更新、编号模式切换、Mode A 保存等）按 `template_id` 获取进程内互斥锁，并在临界区内读取磁盘当前模板计算实际摘要比对 `expected_revision`；若外部或另一会话已改写该模板则拒绝覆盖并提示差异重审；
   - 删除 `commit_dotx_upgrade_inner` 中的 `let _ = template_pkg::pin_dotx_snapshot(...)`，改为错误上抛 fail-fast。
2. **修复纯元数据升级漏嵌入问题**：
   - 修复 `commands/style.rs::resolve_od_dotx_write_mode`：当显式指定更新目标模板修订版本（即使 `shellHash` 与当前 `.od` 内嵌壳相同，但受管 `customXml` 中的 `role_map`/`fields`/`skeleton` 等已更新）时，嵌入经用户确认的精确候选字节，不再错误返回 `InheritExisting`。
3. **固定区与模板属性净化补强**：
   - `xml_sanitize.rs` 在 `word/settings.xml` 剥除 `<w:docVars>`；对固定区（`prefix_xml`/`suffix_xml`/页眉页脚）中的 `<w:vanish>` 隐藏文字按安全白名单策略剥除并输出结构化诊断告警；
   - 模板净化产出阶段（`xml_meta.rs`）默认清除无关第三方 `docProps/custom.xml` 客户残留属性，仅保留托管身份属性与经字段扫描确认的必需属性，确保旧 `.od` 交付导出链路原有行为不退化。
4. **全局收紧标题纲要白名单（`U2` 用户已拍板：无旧 `.od` 骨架读兼容）**：
   - 将 `template_pkg/payload_limits.rs::validate_template_skeleton` 收紧为穷尽 `match DocBlock` 白名单：仅允许 `DocBlock::Heading`（及空大纲 `[]`），全局拒绝 `Paragraph`、`Table`、`Image` 及其他非标题块进入 `skeleton`（涵盖所有导入、读取与写出路径，开发期不留旧骨架兼容垫片）；
   - `validate_template_snippets` 保持 `validate_blocks_pure_text_table`，继续允许用户手动添加的纯文本/表格常用片段（仍拒绝 `Image`）；
   - 同步更新 `pin_and_payload_tests.rs::test_single_custom_xml_skeleton_snippets_roundtrip_and_image_rejection`：使 `skeleton` 仅用 `Heading` 测试往返，并断言 `Paragraph`/`Table` 被 `validate_template_skeleton` 明确拒绝，同时保留 `snippets` 纯文本/表格往返与 `Image` 拒绝断言。

---

## 4. 验收标准与验证命令

- [x] 新增覆盖以下场景的 Rust 单元测试并通过：
  - 并发会话同时修改纯元数据（`shellHash` 相同）时第二个提交被整包 CAS 拒绝；
  - `pin_dotx_snapshot` 失败时 `commit_dotx_upgrade_inner` 报错终止且库文件未被覆写；
  - 同 `shellHash` 仅修改 `role_map` 后，确认升级 `.od` 时 `resolve_od_dotx_write_mode` 返回 `Embed(exact_bytes)`；
  - 含 `w:docVars`、固定区 `w:vanish` 与第三方客户 `custom.xml` 属性的样本文档净化后无客户敏感残留；
  - `validate_template_skeleton` 全局放行 `Heading` 与空大纲 `[]`，明确拒绝 `Paragraph`/`Table`/`Image` 等非标题块；`validate_template_snippets` 仍支持纯文本/表格片段往返并拒绝 `Image`。
- [x] 运行以下验证全绿（Tier 0）：
  - `npm run verify`

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `dea3ccd` (landed `--ff-only`) / `-`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` (at `dea3ccd`, Tier 0)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E08-T04`.
- **Decisions**：Added per-ID mutex lock & whole-package `templateRevision` SHA-256 CAS (`cas_lock.rs`) across all library write/delete entrypoints; propagated `pin_dotx_snapshot` errors fail-fast before library overwrites; added `_pinned/rev/` exact-revision index & fixed `resolve_od_dotx_write_mode` to embed pure-metadata upgrades when `shellHash` is unchanged; stripped `w:docVars`, non-whitelisted fixed-zone `w:vanish` (including nested `txbxContent`, `hidden_vanish_stripped` diagnostic without secret leakage), and unrelated third-party `docProps/custom.xml` props while scrubbing retained values & keeping legacy `.od` deliverable export compatibility; restricted `validate_template_skeleton` globally to `DocBlock::Heading` / `[]` (`U2`).

## 6. 进度日志（追加写）

- `2026-12-07`：根据多模型架构评审终稿拆建任务规格。
- `2026-12-07`：按用户确认将 `U2` 调整为全局收紧 `validate_template_skeleton`（不保留旧骨架读兼容，同步更新 `pin_and_payload_tests.rs`）。
- `2026-12-07`：完成 `E08-T03` 实现（`dea3ccd`）并经独立审查 `APPROVE` 合入 `main`；全量 `npm run verify`（Tier 0：`verify:fe`、`test:rust` 181+18、`check:rust` 0 warnings、`INV-1`–`INV-8`）全部通过。

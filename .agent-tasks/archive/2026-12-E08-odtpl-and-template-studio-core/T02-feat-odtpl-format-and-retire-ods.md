# E08-T02：`[feat]` 统一 `.odtpl` 格式、退役 `.ods`（56→50）与双 ZIP 预算/严校验

- **子任务 ID**：`E08-T02`
- **所属主任务**：[E08-odtpl-and-template-studio-core](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E08-T01`

---

## 1. 目标与背景

彻底消除 `.ods` 与 `.dotx` 并行双轨状态，将对外模板格式收口为唯一的 `.odtpl`，清理 6 个 `.ods` 遗留命令与迁移代码，同时修补两项现网输入边界漏洞：`validate_template_dotx_bytes` 对普通 `.docx` 误放行，以及 `import_dotx_template_inner` 在裁剪正文前对源 `.docx` 误用 `8 MiB` 产物上限。

---

## 2. 涉及文件与符号

- **Rust 后端**：
  - `src-tauri/src/style_store/`（删除 `ods_codec.rs`、`store.rs`；保留并精简 `mod.rs`、`overrides.rs`、`presets.rs`、`validation.rs`、`tests.rs`）
  - `src-tauri/src/template_pkg/`（删除 `migrate.rs`；更新 `package.rs` 严格 `.odtpl` 入口校验与 `sanitizer.rs` 源稿/产物双 ZIP 预算）
  - `src-tauri/src/commands/style.rs` & `commands/mod.rs` & `lib.rs`（移除 6 个 `.ods` 命令 `list/save/delete_installed_style`、`export/import_style_ods`、`migrate_legacy_styles`，总命令数 `56 → 50`；`import_dotx_template_inner` 与导出入口接入新预算与 `.odtpl` 扩展名）
- **前端 & 契约文档**：
  - `src/lib/tauri/styleApi.ts`、`src/store/slices/{styleSlice.ts,workspaceSlice.ts}`、`src/store/services/styleLibraryService.ts`、`src/components/titlebar/TitleBar.tsx`、`src/components/docx/{DocxConvertModal.tsx,StyleRoleMappingModal.tsx}`、`src/components/style-studio/`
  - `AGENTS.md`、`docs/architecture/OVERVIEW.md`、`docs/specs/STYLE_AND_OOXML.md`、`docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/INDEX.md`（同步命令数 56→50、`INV-1`/`INV-5`/`INV-6`）

---

## 3. 详细技术规格

1. **退役 `.ods` 链路与停读不删盘**：
   - 删除 `style_store/{ods_codec.rs,store.rs}`、`template_pkg/migrate.rs`（含 `list_dotx_templates_inner` 对 `migrate_ods_dir_to_dotx` 的调用）、`OdStyleFile` 及 6 个 `.ods` IPC 命令；
   - 删除前端 `STORAGE_CUSTOM_STYLES_KEY` / `STORAGE_LEGACY_MIGRATED_KEY` 迁移逻辑、`StyleStudioHeader` 导入/导出 `.ods` 按钮、`StyleRoleMappingModal`「同步安装 `.ods`」勾选项及 `installEmbedded` 的 `.ods` 回写分支；
   - 停止读取 `<app_data_dir>/styles/*.ods`，**绝不删除**用户磁盘遗留 `.ods` 文件；
   - **不可触碰红线**：保留 `style_store/{validation.rs,overrides.rs,presets.rs}`、`common/crypto.rs::compute_style_hash`、`.od` 内部 `style.json`/`overrides.json`/`template.dotx`、本机内部 `<app_data_dir>/templates/<id>.dotx`（含 `_pinned/`）以及只读 `BUILTIN_STYLE_PRESETS`（导出/分享时通过 `build_builtin_shell_seed` 动态合成 `.odtpl`）。
2. **`.odtpl` 严格受管元数据校验与源/产双预算**：
   - 打开/导入 `.odtpl` 文件时禁用宽松 `validate_template_dotx_bytes`（仅检查 `styles.xml` 会误放行普通 `.docx`），强制通过 `xml_meta.rs::scan_custom_xml_strict` / `read_dotx_entry_from_bytes` 校验存在**恰好一个**受支持的受管 `customXml`（校验 `meta_version`、ID、`profile`、载荷与实算 `shellHash`）；缺失受管项时返回明确错误并引导走「从 Word 制作模板」，哈希漂移包进入审查流程而非直接入库；
   - 统一导出/分享文件选择框为 `.odtpl`（旧库 `.dotx` 导出分享前须通过新格式审查）；导入统一接受 `.doc`/`.docx`/`.dotx`/`.dot`/`.odtpl`；
   - 拆分 **源稿预算**（输入源 `.docx`/`.dotx` 磁盘上限初值 `32 MiB` 配合独立归档条目数、单条目及累计解压上限防 ZIP 炸弹，按需读取固定区依赖）与 **产物预算**（净化裁剪后的最终 `.odtpl` 严格维持 `MAX_DOTX_ARCHIVE_BYTES = 8 MiB` 与 `MAX_DOTX_ENTRIES = 64`）。
3. **SSOT 文档同步**：
   - 执行 `node scripts/verify-docs.mjs --write` 同步 `IPC_AND_SIDECAR_RPC.md` 50 条命令清单，同步更新 `STYLE_AND_OOXML.md`、`OVERVIEW.md`（`localStorage` 键清单 `INV-6`）与 `AGENTS.md`。

---

## 4. 验收标准与验证命令

- [x] 新增/更新 Rust 与 TS 单元测试验证：
  - 历史 `.od`（含内嵌 `template.dotx` 与无壳文档）打开、编辑、导出零回归；
  - 改名为 `.odtpl` 的普通 `.docx` 被 `.odtpl` 打开入口明确拒绝；
  - 「源 `.docx` 15–20 MiB 但净化壳 `<= 8 MiB` 可导入」与「源包体积小但解压超限/超条目被 ZIP 守卫拒绝」两条边界全绿；
  - `TitleBar` 与 `DocxConvertModal` 模板列表已包含全部库模板（不再漏展示原生母版）。
- [x] 全文件物理行数 `<= 800`，Rust/TS 50==50 IPC 对等。
- [x] 运行以下验证全绿（Tier 1）：
  - `npm run verify`（含 `INV-1`–`INV-8`）
  - Tier 1 WebView2 CDP 验证：核对模板导入/分享对话框扩展名及无残留 `.ods` 报错或控制台异常。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-`
- **Claimed At**：`-`
- **Branch / Base SHA / Worktree**：`main` / `38b4797` (`df7dca6` + `38b4797` landed `--ff-only`) / `-`
- **Modified / Uncommitted**：`-`
- **Last Green Command**：`npm run verify` + Tier 1 WebView2 CDP acceptance (`report.md`, 0 console errors)
- **Blocker**：`-`
- **Next First Action**：Proceed to `E08-T03`.
- **Decisions**：Retired `.ods` codecs/migration and 6 legacy IPC commands (`56 -> 50`); enforced managed `.odtpl` customXml validation & builtin ID remapping; separated 32 MiB source Word limits (`512` entries, `20 MiB`/entry, `64 MiB` total) from `8 MiB / 64 entries` `.odtpl` deliverable limits; unified frontend template library on `.odtpl` (`7` `localStorage` keys) and stopped reading `<app_data_dir>/styles/*.ods` without deleting user disk files.

## 6. 进度日志（追加写）

- `2026-12-07`：根据多模型架构评审终稿拆建任务规格。
- `2026-12-07`：完成 `E08-T02` 前后端实施（`df7dca6`、`38b4797`）并经独立审查 `APPROVE` 后合入 `main`；全量 `npm run verify`（含 `INV-1`–`INV-8`）与 Tier 1 WebView2 CDP 实机验收通过（零控制台报错，证据归档于 `.agent-acceptance/2026-12-07-E08-T02/report.md`）。

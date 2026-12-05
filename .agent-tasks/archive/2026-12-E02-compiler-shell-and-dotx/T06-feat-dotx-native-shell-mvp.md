# E02-T06：L1 `template_pkg`、`.dotx` 模板库与安全 `NativeShell` MVP

- **子任务 ID**：`E02-T06`
- **所属主任务**：[E02-compiler-shell-and-dotx](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E02-T01`, `E02-T03`, `E02-T04`, `E02-T05`
- **预估体量**：~1,150–1,450 行 Rust + ~250 行 TS/UI 适配

---

## 1. 目标与背景

落地模板架构最核心的跃迁：**让真实外部 `.docx`/`.dotx` 母版能安全、原样地被 OneDoc 作为标准 `.dotx` 模板收编与编译复用**（MVP 阶段聚焦样式表、主题、编号、字体表、设置、页眉页脚/Logo/水印、基底 `sectPr` 与 `docGrid`；正文前后缀插槽与 `DOCPROPERTY` 字段在 M2 `E04` 阶段接力扩展，既有 `docx_inspector` 解析缺陷已提前在 `E02-T03` 独立修完）。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/`（新建 **L1 模块**，零 `tauri` 依赖，在 `src-tauri/src/lib.rs` 声明为 `pub mod`）：
  - `mod.rs` / `package.rs`：`.dotx` 模板包读写、`<app_data_dir>/templates/*.dotx` 目录管理、`customXml`（及按 `E02-T05` 结论配置的 `docProps/custom.xml` 兜底标识）编解码、`compute_style_hash`（算 `profile`）+ `shellHash`（算规范化 shell 部件）。
  - `sanitizer.rs`：严格**白名单清理器**（边界与剥离规则见 [EPIC.md](./EPIC.md) 第 3 节）：
    - 边界拒收 `.dotm`/`.docm`；限额 `<= 8 MiB`、条目 `<= 64`；
    - 白名单保留 `styles`/`numbering`/`theme`/`fontTable`（剥离 `.odttf` 并提取字体名写入 `fonts[]`）/清理后的 `settings`/`header*`/`footer*`/`common::image` 校验过的 `media/*`/末节 `sectPr`；
    - 彻底剥离 `vbaProject`/ActiveX/OLE/`w:object`/`w:control`/`altChunk`/`subDoc`/`DDE*`/`LINK`/`INCLUDEPICTURE`/`INCLUDETEXT`/`file:`/UNC 外链/未清理批注修订。
  - `migrate.rs`：保留 `.ods` v1 一次性迁移，将现有 `<app_data_dir>/styles/*.ods` 自动合成 `BuiltinShell` `.dotx` 写入 `templates/`（不破坏旧文件读兼容）。
- `src-tauri/src/docx_inspector/double_numbering.rs`：
  - 在绑定模板时检测母版标题样式（含 `basedOn` 继承链）是否已带 `w:numPr`，存在时向前端返回明确选择提示（采用 `native` 或抑制），严禁静默出现“第1章 第1章”双重编号（既有解析修复已由 `E02-T03` 完成）。
- `src-tauri/src/docx_compiler/`：
  - `body_emitter.rs`：支持 **`EmissionMode::StyleRef`**——当挂载 `NativeShell` 时，段落与默认 run 仅引用解析出的 `styleId`（`<w:pStyle>`），不再用全量直接 `pPr`/`rPr` 覆盖母版 `styles.xml`（仅输出显式 AST 增量如加粗/变色/手动对齐）。
  - `assembler.rs`：移植微软 Open-Xml-PowerTools `DocumentBuilder` 的重映射清单：
    - 保留 shell 的 `w:document` 根元素命名空间（`w14`/`w15`/`mc:Ignorable`）与 `body` 属性；
    - OneDoc 自增资源隔离命名：`rIdOd{n}`、`odHeader{n}.xml`、`media/od_{hash}`；
    - 扫描全包（含页眉页脚）最大 `docPr` id 与 bookmark id 并整体偏移；
    - 保留 shell 全部 `numbering.xml` 定义，OneDoc 自带列表从 `max+1` 追加且保证 `w:abstractNum` 插在首个 `w:num` 之前；
    - **投影差分样式补丁**：`effective_profile - snapshot_profile` 求差，仅针对修改的指针按 OOXML schema 顺序 upsert 对应样式的 `pPr`/`rPr`，未改动的 `snapToGrid`/`kinsoku` 等属性字节保留；
    - 合并 `settings.xml`（保留原生设定并补全缺失必需项）。
- `src-tauri/src/od_format/container.rs`：支持在 `.od` ZIP 中以 `BTreeMap` 固定顺序与固定时间戳 `2026-01-01T00:00:00` 写入并读取可选的 `template.dotx`（同时保持无 `NativeShell` 时的现有 `.od` 字节确定性与 64 MiB/1024 条目限额）。
- `src-tauri/src/commands/style.rs` & `lib.rs` & `src/lib/tauri/` & Style Studio：接入 `.dotx` 模板导入、列表展示、应用到 `.od` 及冲突升级检测（含 `shellHash` 变更提示）。
- `docs/architecture/OVERVIEW.md`、`docs/specs/STYLE_AND_OOXML.md`、`docs/specs/OD_FORMAT_AND_ODXML.md`、`docs/specs/IPC_AND_SIDECAR_RPC.md`：按 Code-to-Doc 表同步更新。

---

## 3. 详细技术规格

1. **`.dotx` Content-Type 转换**：编译生成可打开的 `.docx` 时，`assembler` 必须确保 `[Content_Types].xml` 中主文档类型为 `wordprocessingml.document.main+xml`（而非 `template.main+xml`），移除 `attachedTemplate` 及其外部关系。
2. **空白模板导入衔接**：复用 `E02-T03` 修复后的 `analyze_docx_styles`，当来源为 `.dotx` 或正文中角色样本不足时，按规范化 `w:name`（`Title`/`Subtitle`/`heading 1..4`/`Quote`/`Caption`/`Normal`/`Table Normal`）准确构建初始投影与 `roleMap`。
3. **测试矩阵**：
   - 安全边界单测：注入 `.docm`、VBA、ActiveX、DDE 域、UNC 外链、`..` 路径、>8MiB shell 时全部显式拦截或清理干净。
   - 重映射单测：带页眉 Logo（`docPr id=1`、`rId1..10`）与复杂多级编号的母版接入后，`assembler` 输出不出现重复 `id` 或错乱编号。
   - 差分补丁单测：仅改 `h1` 字号时，`styles.xml` 中 `Normal` 及 `h1` 的 `snapToGrid`/`kinsoku` 原样保留。
4. **`E02-T05` 实测回填约束（Word 16.0 & WPS 12.1）**：
   - **Namespace 扫描发现 `customXml`**：WPS 会剥离 `customXml/itemPropsN.xml` 的 `<ds:schemaRef>` 为空 `<ds:schemaRefs/>` 并去掉 XML 声明中的 `encoding="UTF-8"`；`template_pkg` 必须直接扫描所有 `customXml/item*.xml` 按根元素命名空间 `urn:onedoc:template:v1` 匹配。
   - **`docProps/custom.xml` 副通道与 `shellHash` 变更重解析**：Co-write `onedocTemplateId`/`shellHash`/`onedocMetaVersion` 并保留 WPS 第三方属性（`KSOProductBuildVer`/`ICV`，`pid` 从 `max+1` 分配）；由于 Word 与 WPS 均会在保存时重映射 `w:styleId`，当 `shellHash` 变更时必须重新运行 `docx_inspector`（按规范化 `w:name` 解析）刷新 `roleMap` 与 `snapshot_profile` 后再与既有一体元数据合并。
   - **规范化 `shellHash` 与导出剥离**：`shellHash` 计算排除易变节点（`customXml/*`、`docProps/*`、`w:rsids`、`w14:docId`、`w15:docId`、`w14:paraId`、`_GoBack`）；`sanitizer.rs` 容忍或剥离 `wpsCustomData`/`mc:AlternateContent`；`assembler.rs` 导出 `.docx` 时剥离 `attachedTemplate`、`settings.xml.rels` 与内部 `urn:onedoc:template:v1` `customXml`。

---

## 4. 红线与同步要求

- **L1 隔离红线**：`template_pkg` 严禁依赖 `tauri` 或向上依赖 `docx_compiler`/`docx_inspector`。
- **G2/G4 向后兼容**：未绑定 `NativeShell` 的传统 `BuiltinShell` 导出路径行为保持不变；所有 16 个 profile-less ODXML Golden fixtures 必须继续 100% 通过。
- **同步文档**：运行 `node scripts/verify-docs.mjs --write` 并补全 `OVERVIEW.md`（模块列表含 `render_service` 与 `template_pkg`）、`STYLE_AND_OOXML.md`、`OD_FORMAT_AND_ODXML.md`、`IPC_AND_SIDECAR_RPC.md`。

---

## 5. 验收标准与验证命令

- [x] 支持将真实企业/公文/学术 `.dotx`/`.docx` 导入为本机模板并保留主题、样式、页眉 Logo、水印、`docGrid`（`template_pkg` + `NativeShell` + `doc_parts`/`ooxml_patch` 自动化单测通过；Tier 2 桌面与 Microsoft Word 16.0 实机导出验收通过）。
- [x] 在 Style Studio 微调其中 `Body` 字号并应用，只差分修改对应节点，未破坏母版其余高级设置。
- [x] 保存 `.od` 再重开，内嵌 `template.dotx` 保持字节确定性，跨机迁移可正常导出与真值预览。
- [x] 运行以下命令全绿：
  - `npm run verify`（已在 `be52cf9` 全绿通过）

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:compiler-ir`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T13:31:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e02-t06-feat-dotx-native-shell-mvp`, landed `be52cf9`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `be52cf9` (`typecheck`, `test:fe` 28/209, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles` 178, `vite build`, `test:rust` 145+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (Tier 2 desktop & Word 16.0 .dotx export acceptance PASS after P0 fix 818264c; E02 archived to archive/2026-12-E02-compiler-shell-and-dotx)
- **Decisions**：由原 `E02-T05` 重编号为 `E02-T06`（已剥离 3 处 `docx_inspector` 既有修复至 `E02-T03`）；已于 `2026-12-05` 回填并落地 `E02-T05` 实测双保险编码/恢复与 `wpsCustomData`/导出隔离规范；新增 L1 `template_pkg/`（18 Rust `pub mod`s、`52 == 52` IPC）、`double_numbering` 检测、`StyleRef` 发射、schema 排序 `ct_settings_order`、`.od` 内嵌 `template.dotx` 及 `render_service`/近似预览 `NativeShell` 打通。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建，待 `E02-T01`、`E02-T03`、`E02-T04`、`E02-T05` 完成后解锁。
- `2026-12-05`：按 `E02-T05` 实测结论回填 `customXml` 命名空间直扫、`docProps/custom.xml` 协同、`shellHash` 归一化及 `assembler` 导出剥离条款。
- `2026-12-05`：完成 `E02-T06` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`be52cf9 [feat] implement dotx native template packaging and StyleRef NativeShell compiler`。
- `2026-12-06`：完成 `E02` Tier 2 Windows 桌面全链路与 Microsoft Word 16.0 实机导出验收（发现并修复 `.dotx` `word/settings.xml` 悬空 `footnotePr`/`endnotePr` 引用缺陷 `818264c` 后复验全绿；结论见本地 `.agent-acceptance/2026-12-05-E01-E02/report.md`，UI 布局与工作区选择器修复 `b440635` 复验见 `.agent-acceptance/2026-12-05-ui-layout-fix/report.md`），随 `E02` 归档至 `archive/2026-12-E02-compiler-shell-and-dotx`。

# E02：编译器 Shell IR 重构与标准 `.dotx` 母版 MVP（M1 Template Track）

- **主任务 ID**：`E02`
- **所属里程碑**：M1
- **前置依赖**：无（可与 `E01` 并行启动；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与用户价值

1. 将当前从零拼装 6 个硬编码 XML 的 `docx_compiler/` 纯结构拆分为 **`body_emitter` + `builtin_shell` + `assembler`**（`E02-T01`），再于 `E02-T02` 引入 `EmissionLedger` 并根治 `redline.rs` 启发式切片与孤立部件 Bug。
2. 独立修复 `docx_inspector` 三处既有缺陷（空 `.dotx` 漏析、`tblStylePr` 跳过、`atLeast`→`exact` 与规范化 `w:name` 匹配，`E02-T03`），并补齐基线 OOXML 规范（`compat=15`、`lang zh-CN`、`theme1.xml`、`fontTable.xml`、`docGrid`、国标公文奇偶页码，`E02-T04`）。
3. 落地**标准 `.dotx` 模板库（`<app_data_dir>/templates/*.dotx`）与安全 `NativeShell` 导入 MVP**：支持用户直接从真实参考 `.docx`/`.dotx` 提取并保留完整样式表、主题、页眉页脚（含 Logo/水印）、文档网格与编号系统，并通过 `EmissionMode::StyleRef` + RFC 6901 投影差分补丁实现非破坏性样式调整。

---

## 2. 子任务依赖图与拆解表

```text
T01 [refactor] 编译器拆 Shell IR ──┬─► T02 [fix] 引入 EmissionLedger + redline 并集部件
                                  │
                                  └─► T04 [feat] 基线 OOXML 补齐 & 国标页码 ──┐
T03 [fix] inspector 三处既有缺陷 ──────────────────────────────────────────┼─► T06 [feat] template_pkg + .dotx + NativeShell MVP
T05 [spike] Word/WPS .dotx customXml 保留实测 ──────────────────────────────┘
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E02-T01` | `[refactor]` | 无 | 纯结构拆分 `docx_compiler` 为 `body_emitter` / `builtin_shell` / `assembler`（零行为变化） | [T01-refactor-compiler-shell-ir.md](./T01-refactor-compiler-shell-ir.md) |
| `E02-T02` | `[fix]` | `E02-T01` | 引入 `EmissionLedger`，`redline.rs` 改用 Ledger 定位与 `base ∪ proposed` 并集部件并补回归测试 | [T02-fix-redline-ledger.md](./T02-fix-redline-ledger.md) |
| `E02-T03` | `[fix]` | 无 | 修复 `docx_inspector` 三处既有缺陷（空 `.dotx` 漏析、`tblStylePr` 跳过、`atLeast`→`exact` + `w:name`） | [T03-fix-inspector-style-bugs.md](./T03-fix-inspector-style-bugs.md) |
| `E02-T04` | `[feat]` | `E02-T01` | 补齐基线 OOXML（`compat=15`、`lang zh-CN`、`theme`、`fontTable`、`docGrid`）及 `gov` 奇偶页码 | [T04-feat-baseline-ooxml.md](./T04-feat-baseline-ooxml.md) |
| `E02-T05` | `[spike]` | 无 | 实测 Microsoft Word 与 WPS 编辑/另存 `.dotx` 时对 `customXml` 的保留与回退机制（非 PR） | [T05-spike-dotx-customxml.md](./T05-spike-dotx-customxml.md) |
| `E02-T06` | `[feat]` | `E02-T01`, `E02-T03`, `E02-T04`, `E02-T05` | 新增 L1 `template_pkg`、`.dotx` 库、白名单 `NativeShell`、`StyleRef` 发射与投影差分补丁 | [T06-feat-dotx-native-shell-mvp.md](./T06-feat-dotx-native-shell-mvp.md) |

---

## 3. 跨边界红线与归档标准

- **通用工程红线**：Rust 5 层 DAG、纯 Rust 依赖约束、Zero-`null` IPC DTO、16 份 profile-less ODXML 黄金夹具、`compute_style_hash`（Canonical JSON + SHA-256）与 Code-to-Doc 同步规则遵循 `AGENTS.md`。
- **统一管线（`Shell IR + Projection`）**：所有导出走 `DocBlock[] -> body_emitter (BodyFragment / EmissionLedger) -> assembler (Shell + Fragment + 字段/差分补丁/fieldCacheHints/预览书签) -> .docx`。`StyleProfile` 仅作可编辑投影，`NativeShell` 按规范化 `w:name` 解析并用 `effective - snapshot` 差分 upsert，未改 `snapToGrid`/`kinsoku` 字节原样保留。
- **标准 `.dotx` + 原生字段**：模板库统一为 `<app_data_dir>/templates/*.dotx`（OneDoc 元数据存 `customXml/`；Word/WPS 直接充当模板编辑器；`.od` 内嵌单个 `template.dotx`，遵循 `2026-01-01T00:00:00` 确定性 `BTreeMap` 与 64 MiB/1024 条目限额）；字段用 `docProps/core.xml` + `docProps/custom.xml` + `DOCPROPERTY` 域。
- **白名单安全清理边界（`template_pkg::sanitizer`）**：边界拒收 `.docm`/`.dotm`，Shell 上限 `<= 8 MiB` & `<= 64` 条目；仅放行 `styles`/`numbering`/`theme`/`fontTable`（剥 `.odttf` 改入 `fonts[]`）/清理后 `settings`/`header*`/`footer*`/`common::image` 校验过的 `media/*`/`prefix`/`suffix`/`sectPr`/OneDoc `customXml`；彻底剥除 `vbaProject`/ActiveX/OLE/`glossary`/`comments`/`people`/`webSettings`/`attachedTemplate`/`w:object`/`w:control`/`altChunk`/`subDoc`/`DDE*`/`LINK`/`INCLUDEPICTURE`/`INCLUDETEXT`/`file:`/UNC 外链。
- **严格 `[refactor]` 隔离**：`E02-T01` 严禁引入未使用的 `EmissionLedger` 或任何行为/XML 变更——重构前后 4 套内置预设编译产出必须字节级一致，G2/G4 测试零改动通过。
- **Rust 5 层 DAG 红线**：新建 `template_pkg` 必须位于 **L1**（零 `tauri` 依赖，禁止依赖 `docx_compiler`/`docx_inspector`）；`docx_compiler` 依然严禁依赖 `od_format`。
- **模板 Non-Goals**：不引入 Pandoc（GPL/丢封面）、`docxtemplater`/`docx-templates`（RCE/依赖 node）、`docx-rs`（不能透传未知 XML）；不把封面/页眉/`docGrid`/边框塞进 ODXML，严禁用户或 Agent 直接写 OOXML/XPath，M1/M2 不新增第 16 个 Agent 工具，不自动将 `.odttf` 嵌入字体再分发。
- **归档退出条件**：`T01`–`T06` 在 `BOARD.md` 全部达到 `DONE`（含 Commit SHA 记录与 `T05-spike-dotx-customxml.md` 实测裁决落盘），`npm run verify` 全绿，实测导入一份带自定义页眉、Logo、`docGrid` 及空壳样式的真实 `.docx`/`.dotx` 模板并用 OneDoc 内容编译导出后，在 Microsoft Word 中版式完整保留；归档时整目录移至 `archive/<YYYY-MM>-E02-compiler-shell-and-dotx/`。

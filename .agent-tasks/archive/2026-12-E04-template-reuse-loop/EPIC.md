# E04：`.dotx` 模板复用闭环（原生固定区、文档字段、受控升级与 `.doc` 兼容）（M2 Template Reuse Track）

- **主任务 ID**：`E04`
- **所属里程碑**：M2
- **前置依赖**：`E01-T05`、`E02-T06`（均已归档至 `archive/`；动态状态与认领以 [BOARD.md](../../BOARD.md) 为唯一 SSOT）

---

## 1. 目标与用户价值

在 `E02` 打通 `.dotx` 样式表、主题、页眉页脚与网格保留的基础上，构建直观可靠、经得起 Word 16.0 与 WPS 12.1 真实业务重模板检验的模板复用闭环：
1. **清晰的三元用户模型**（不对用户暴露 `prefix`/`suffix`/`skeleton`/`snippets` 术语）：
   - **Word 原生固定区**（整页封面、半页公文红头、文末签署栏或独立封底）：版式沿用 Word 原设计，在 OneDoc 画布中锁定版式、开放字段表单；需要拖拽图形或重排表格时回 Word/WPS 编辑。
   - **OneDoc 可编辑正文**：复用 `E02-T06` 已落地的 `EmissionMode::StyleRef` 沿用模板原生段落与标题样式自由编辑。
   - **文档字段**：统一由左侧/侧栏表单与全文属性绑定，一处填写、多区域同步显示。
2. **单插槽 + 分页/分节边界装配（不用物理“页”当存储对象）**：
   - 仅识别直接位于 `w:body` 下的**唯一正文插槽**（独占段落 `{{body}}`、块级 `w:sdt/w:sdtPr/w:tag[@w:val="od:body"]`，或导入选定顶层边界并落盘标记）；
   - 由编译器根据插槽两侧是否存在分页符/非连续分节符，自动按节规划“独立成页”或“随正文流动”，自然兼容整页封面、半页公文红头与文末紧随签署栏。
3. **Word/WPS 模板往返与受控升级**：
   - 文档钉死已接受的嵌入模板快照；通过“编辑副本 → 保存后显式重读 → 差异确认升级”的事务避免未确认悄悄换壳；
   - 骨架（新建时的初始正文）与纯文表片段统一收敛进**单个有版本的 OneDoc `customXml` item**。
4. **历史 `.doc`/`.dot` 模板兼容导入与打开**：
   - 复用现有 `render_service` 隔离 Office/LibreOffice worker，以**魔数分流 + 剥除 `Zone.Identifier` 隔离转 `.docx` + 全量安全净化**的方式兼容国内政企与高校大量存量 `.doc`/`.dot` 母版（明确不做 `.doc` 导出写出）。

### 明确范围裁剪（移出 `E04`，留待按需独立立项）
- **移出 `<p role="...">`（含瘦身版）**：`StyleRef + roleMap` 已覆盖核心正文角色；`role` 解决的是自由正文内反复新增专属用途段落而非固定封面复用，移入 `E05` 按需候选项。
- **延后正文内联 `<od-field/>`**、`TextRun` 动态域扩展与热点点击定位（依赖 `E03 LayoutMap`）。
- **延后正文中间固定原生页**：单插槽模型不支持正文中间插入原生孤岛，后续须另立多插槽/逻辑锚点 ADR。
- **延后带图片段（`snippets` 内嵌 `assets/*`）跨模板资产随行**：`E04` 片段限文本、表格等纯块内容，含图片段显式提示不支持并拒绝。

---

## 2. 子任务依赖图与拆解表

```text
(E01-T05 + E02-T06) ─► T01 [spike] Word 16.0 & WPS 12.1 重型模板双宿主实测裁决
                         │
                         ├─► T02 [feat] L1 固定区保留净化、单插槽提取、字段扫描与 shellHash v2
                         │      │
                         │      ▼
                         │   T03 [feat] 单插槽节装配、part 级 rId/ID 盘点、字段输出与 Redline 区域归属
                         │      │
                         │      ▼
                         │   T04 [feat] .od 文档级 <od-fields>、表单、AI/Diff 保护与固定区预览闭环（MVP）
                         │      │
                         │      ▼
                         │   T05 [feat] 快照钉死、编辑副本显式重读升级、单 item 骨架与文本/表片段
                         │
                         └─► T06 [feat] 历史 .doc/.dot 魔数分流与 render_service 隔离转 .docx 兼容
```

| 子任务 ID | 类型 | 前置依赖 | 摘要 | 详细规格 |
| :--- | :---: | :--- | :--- | :--- |
| `E04-T01` | `[spike]` | `E01-T05`, `E02-T06` | Word 16.0 & WPS 12.1 重型真模板双宿主实测（插槽、字段 A/B、单 item、热重载、`.doc` 转换） | [T01-spike-word-wps-template-loop.md](./T01-spike-word-wps-template-loop.md) |
| `E04-T02` | `[feat]` | `E04-T01` | L1 `template_pkg` 保留净化前后固定区、单插槽、全容器字段扫描、SmartArt/旧域分析与 `shellHash` v2 | [T02-feat-l1-fixed-zones-and-shell-hash-v2.md](./T02-feat-l1-fixed-zones-and-shell-hash-v2.md) |
| `E04-T03` | `[feat]` | `E04-T02` | 编译器节计划、part 级 `rId` 与全包 ID 盘点、字段输出与 Redline 区域所有权隔离 | [T03-feat-slot-compiler-and-redline-zones.md](./T03-feat-slot-compiler-and-redline-zones.md) |
| `E04-T04` | `[feat]` | `E04-T03` | `.od` 文档级 `<od-fields>` 编解码、撤销/AI/Diff 保护、`DocumentFieldsForm` 与固定区预览（MVP） | [T04-feat-od-document-fields-and-mvp-ui.md](./T04-feat-od-document-fields-and-mvp-ui.md) |
| `E04-T05` | `[feat]` | `E04-T04` | 快照钉死、编辑副本显式重读差异升级、单 item 版本化骨架与纯文表片段、按模板新建/安全另存 | [T05-feat-pinned-upgrade-skeleton-and-snippets.md](./T05-feat-pinned-upgrade-skeleton-and-snippets.md) |
| `E04-T06` | `[feat]` | `E04-T01` | 历史 `.doc`/`.dot` 魔数分流、`Zone.Identifier` 剥离与 `render_service` 隔离转 `.docx` 兼容导入/打开 | [T06-feat-legacy-doc-import-compat.md](./T06-feat-legacy-doc-import-compat.md) |

---

## 3. 跨边界红线、P0 阻断门与归档标准

### 通用工程红线
- **Agent 工具与块锁定**：复用现有 **13 个 Agent 工具**（不新增工具）；保持 **13 个 `DocBlock`**（`INV-3`）与 Rust 穷尽 `match` / TS `assertNever`；`<od-fields>` 挂于 `DocDocument` 根级元数据而非新块类型。
- **Golden 与风格哈希保护**：保持现有 **16 对块级 ODXML Golden 夹具**（`01`–`16`）与 `compute_style_hash`、`BuiltinShell` G2/G4 编译顺序字节级不变；文档级字段测试使用独立成对夹具并同步更新两端测试发现规则。
- **架构与安全分层**：`template_pkg` 严守 **L1**（零 `tauri` 依赖、不得反向调用 L2 `od_format`/`docx_inspector` 或前端 `imagePolicy`）；保持纯 Rust 零 C/C++ 依赖；Zero-`null` IPC DTO（当前 50 条命令，如有新增须同步 `INV-1`）；严守 `INV-6`（不新增未受控 `localStorage` 键）；保持单一文件 `<= 800` 物理行上限。

### P0 阻断门（任一未过禁止放行）
1. **固定区丢失**：原模板封面、红头、签署栏或字段标记在入库、重开、刷新任一环节被覆写为空 `<w:p/>` 或静默丢失。
2. **宿主损坏 / 串节 / 悬空引用**：Word 16.0 或 WPS 12.1 提示修复，或出现悬空关系、残留无效脚注/旧目录页码、页眉串节、对象 ID 冲突、Logo 丢失。
3. **Redline 错位**：修订导出误改封面、丢失后置区、重复签署栏，或破坏未绑定 `NativeShell` 的传统发射顺序。
4. **字段旧值残留**：任一承诺支持的 story（正文/表格/页眉页脚）或 `mc:AlternateContent` Choice/Fallback 分支仍显示旧字段值（静态填充版不得顶替原生 `DOCPROPERTY` 验收）。
5. **文档级状态丢失**：表单字段经过 `.od` 保存重开、撤销、崩溃恢复、AI 行编辑、`PendingDiff` 接受/拒绝或“仅填字段无正文块”场景后丢失。
6. **未确认静默换壳**：用户未点击确认升级前，预览、保存或导出悄悄切换成库中新版（`resolve_native_shell_bytes` 必须钉死已接受快照）。
7. **指纹漏报 / 元数据泄漏**：`shellHash` v2 漏报固定区正文/有效空白/插槽/关系变更，或模板内部身份键（`onedocTemplateId`/`shellHash`/`customXml`）/客户实值泄漏到非目标成品。
8. **安全越界**：绕开 `.dotx`（8 MiB / 64 条目）或 `.od`（64 MiB / 1024 条目）净化限额、自动拉取外链资源，或 `.doc` 转换绕过隔离/禁宏边界。

### 归档退出条件
- `T01`–`T06` 在 `BOARD.md` 均达 `DONE`，`npm run verify` 全绿；
- 使用本地 `.agent-acceptance/2026-12-06-E04-T0-samples/` 中的重型真实样本（杭州市财政局公开招标示范文本、北大国家重点研发计划申报书、湖南省研究生创新项目技术报告 `.doc`/`.docx`、红头公文、高校多节 `.dotx` 母版）完成 Tier 2 Windows 桌面与 Microsoft Word 16.0 / WPS 12.1 全流程实机验收；
- 归档时整目录 `git mv` 至 `archive/<YYYY-MM>-E04-template-reuse-loop/`。

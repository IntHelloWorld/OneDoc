# E04-T05：`[feat]` 快照钉死、编辑副本显式重读升级、单 item 骨架与纯文表片段

- **子任务 ID**：`E04-T05`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E04-T04`

---

## 1. 目标与背景

完成 `.dotx` 模板在 OneDoc 与 Word/WPS 之间安全往返编辑的工程闭环：修复目前绑库模板可能绕过用户确认悄悄换壳的优先级缺陷，建立显式可控的“编辑副本 → 重读比对 → 确认升级”事务，并在**单一受管 OneDoc `customXml` item** 内落地模板骨架（按模板新建的初始正文）与纯文表片段复用。

---

## 2. 涉及文件与符号

- `src-tauri/src/template_pkg/`:
  - `package.rs`（`resolve_native_shell_bytes`、`write_sanitized_dotx_bytes`）；
  - `xml_meta.rs`（`urn:onedoc:template:v2` 单一 item 扩展负载读写与版本号校验）。
- `src-tauri/src/docx_inspector/dotx_recover.rs`（`import_or_refresh_dotx_package` 恢复与差异报告）；
- `src-tauri/src/commands/style.rs`（`resolve_od_dotx_write_mode`、`list_dotx_templates_inner` 与模板重读/按模板新建/另存为模板命令）；
- `src/store/services/styleHelpers.ts`（`computeTemplateUpgradeBanner` 扩展字段 schema 与骨架差异）；
- `src/lib/tauri/` & 前端模板管理/新建/片段弹窗；
- `docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/specs/STYLE_AND_OOXML.md`、`docs/architecture/OVERVIEW.md`。

---

## 3. 详细技术规格

1. **修复存储优先级与快照钉死（P0 必改）**：
   - 修改 `resolve_native_shell_bytes` 与 `resolve_od_dotx_write_mode`：已绑定模板的 `.od` 文档（含新建未保存选择模板的文档）**钉死于当前已接受的嵌入快照或对应检验过的版本**；绝不允许仅仅因为传了 `native_template_id` 就绕过 `.od` 内嵌快照偷偷拿本机库新版去预览或导出；
   - `list_dotx_templates_inner` 与候选差异比较解耦，避免列表扫描时对绑定文档产生非预期覆盖副作用。
2. **显式“编辑副本 → 重读 → 差异确认”热重载事务**：
   - 用户点击“在 Word/WPS 中编辑固定区与样式”时**导出为 `.docx` 独立编辑副本**（`T01` D 已证实 Windows `.dotx` 默认动词为 `New`/`new` 会新建 `Document1`，而 `.docx` 默认为 `Open`/`open` 原地编辑；若使用 `.dotx` 必须走显式 `open` 动词或 COM `Documents.Open`）；
   - 用户保存后主动点击**“重新读取”**（如后续挂接 `notify` 仅作去抖提示横幅，**绝不自动提交**）：重读时检查 `~$...` 锁文件与 `ERROR_SHARING_VIOLATION` 占用锁并校验副本 `SHA-256`/`mtime` 是否确实变更（`T01` D 证实另存改名后原副本哈希与时间戳不变），对稳定字节执行净化与 Step B 重检（遭遇文件锁或半写入 ZIP 报错并保留旧版）；
   - 向用户展示详细差异（固定区/样式变更、字段 schema 增删改名、骨架变更及受影响的已填字段值）；
   - 用户点击“确认升级”时验证文档与候选快照未再次变动，**用刚才审阅过的确定字节提交替换**（取消或失败时 100% 保持原快照、不丢已填字段值、绝不覆盖已编辑正文）；确保预览、保存、导出与 Redline 全流程严格使用同一选定版本。
3. **单一受管 `customXml` item 携带版本化 `skeleton` 与纯文表 `snippets`**：
   - 将模板初始骨架（对外叫“新建时的初始内容”）与常用片段（对外叫“常用内容”）统一纳入唯一的 `urn:onedoc:template:v2` `customXml` payload（不创建 `customXml/skeleton.xml` 或 `customXml/snippets/*.xml` 多目录）；
   - 实施严格体积与数量封顶：**片段 `<= 64` 条、单条 `<= 256 KiB`、单 item 扩展负载总量 `<= 2 MiB`**（整体仍受 `.dotx` 8 MiB / 64 条目限额管控）；
   - 已识别为 OneDoc 内部模板（例如 `docProps/custom.xml` 含 OneDoc 身份键）但 `customXml` payload 丢失、损坏（`T01` C3 实证 Word 拒开 / WPS 保存静默丢弃）、重复或版本号未知时**显式报错并保底原件**，绝不当作普通外部模板静默重建覆盖；
   - **首版边界**：骨架与片段仅限文本与表格等受控纯块内容，**显式拒绝含图片（`assets/*`）的片段**（不伪造可移植素材路径）；
   - 实现“按模板新建文档”（仅新建时复制骨架为可编辑块，后续模板升级不重写已写正文）与“另存为模板”（默认仅抽结构、剥除客户业务实值与敏感正文并提供导出前结构预览）。
4. **文档与 IPC 同步**：如有新增模板操作/重读 IPC 命令，同步 Rust `generate_handler!`、TS `invoke()` 封装与 `node scripts/verify-docs.mjs --write`（`INV-1`）。

---

## 4. 验收标准与验证命令

- [x] 单元测试与集成测试覆盖：未点确认升级前修改库模板不影响已绑定 `.od` 的预览/保存/导出（`pin_and_payload_tests.rs`、`template_ops_tests.rs`、`templateEditLoop.test.ts`）；重读时遭遇占用锁/损坏文件完整回退旧版（`dotx_diff_and_guard_tests.rs`、`dotx_shell_tests.rs`）；单 item 2 MiB 上限与含图片段拒收生效（`payload_limits.rs`、`templatePayload.test.ts`）；“另存为模板”默认剥离客户字段值。
- [x] 运行以下验证与桌面验收全绿（**Tier 1**）：
  - `npm run verify`（exit `0` on `c92e27d`：`49` FE files / `298` tests, `33` Sidecar + RPC smoke, `53` integration, `0` DAG cycles, `<=800L`, `vite build`, `175` Rust unit + `18` Golden/integration = `193` passed, `fmt` + `clippy -D warnings`, `check:docs` `INV-1..8` across `56` Tauri commands）
  - Isolated WebView2 CDP verification on `target/release/onedoc.exe` (`--remote-debugging-port=9230`, `.agent-acceptance/2026-12-06-E04-T05/`): `0` console/page/IPC errors, `5` screenshots (`01`–`05`), single-`customXml` check, `~$` lock rejection, cancel/confirm upgrade, pinned `v1` `.od` export check, and zero-leak save-as-template verified.

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`-` (`DONE` @ `c92e27d`)
- **Claimed At**：`2026-12-06T21:10:00+08:00`
- **Branch / Base SHA / Worktree**：`main` @ `c92e27d`（fast-forward landed & pushed）
- **Modified / Uncommitted**：clean
- **Last Green Command**：`npm run verify` + isolated WebView2 CDP Tier 1 suite (`.agent-acceptance/2026-12-06-E04-T05/run_tier1.mjs`, exit `0`)
- **Blocker**：-
- **Next First Action**：`E04` pre-archival **Tier 2** acceptance (heavy real samples + Word 16.0 / WPS 12.1 + 12-step smoke checklist) & archive.
- **Decisions**：全量片段与骨架收纳在单个 OneDoc `customXml` item（`<= 64` snippets、`<= 256 KiB` / 条、`<= 2 MiB` 扩展总荷载、`DocBlock::Image` 穷尽拒绝）；`list_dotx_templates_inner` 严格只读不自动回写；`resolve_native_shell_bytes_pinned` 按 `.od` 内嵌 -> `_pinned` -> 本机库（hash 不符快速失败）钉死；按 `T01` 裁决编辑副本采用 `.docx`，重读校验 `~$` 占用锁/`ERROR_SHARING_VIOLATION` 与 `SHA-256`/`mtime` 变化，并在 `docProps/custom.xml` 标明 OneDoc 归属但 `customXml` 缺失/损坏/版本未知时快速失败报错。

## 6. 进度日志（追加写）

- `2026-12-06`：根据多模型评审与重型样本实测需求拆建任务规格。
- `2026-12-06T21:10:00+08:00`：认领并启动 `E04-T05` 实施（基于 `main` @ `73bf98c`，由 Swarm `t05-author` 在独立 `share` 工作树 `task/E04-T05-pinned-upgrade-skeleton-and-snippets` 开发）。
- `2026-12-06T22:21:00+08:00`：`DONE` — `c92e27d feat(template): add snapshot pinning, edit-copy diff transaction, and template reuse payload` 已合入 `main` 并推送 `origin/main`（`t05-reviewer` 独立复审 `[PASS]`，主仓 `npm run verify` 全绿；隔离 WebView2 CDP Tier 1 实机验收全绿并留存 `.agent-acceptance/2026-12-06-E04-T05/` 报告与 `01`–`05` 截图，覆盖单 `customXml/item1.xml` 初始纲要与常用内容保存、按模板新建与片段插入、`~$` 占用锁拦截、编辑副本热重载 Diff 取消/确认升级、旧文档 `v1` 钉死隔离导出及安全另存为模板去客户字段与正文剥离）。
- `2026-12-06T23:04:00+08:00`：Epic `E04` 归档前 Tier 2 桌面全链路与重型样本验收 `PASS`——实测中先后定位并合入 `4a236b0`（修复 `.dotx` 清洗与 `shellHash` 属性实体双重转义及先钉死后写盘事务顺序）与 `551bab8`（前置 `DocumentCanvas` `useEffect` 修复 `.od -> .doc/.pdf` 切换 Hook 顺序报错），基于最新 `target\release\onedoc.exe`（`551bab8`）完成全部 7 份重型真实样本（杭州政府采购招投标 `75` 页、北大重点研发申报书 `34` 页、湖南 `.doc` 老格式 `14` 页、红头、西工大、川大）导入导出、12 步功能/弹窗/合规定检/`walkthrough.webm` 走查（`0` 报错）及 Microsoft Word `16.0` / WPS Office `12.0` 双宿主 COM 只读打开与 `Fields.Update()` 零泄露校验，文字结论与索引见 `.agent-acceptance/2026-12-06-E04/report.md`。

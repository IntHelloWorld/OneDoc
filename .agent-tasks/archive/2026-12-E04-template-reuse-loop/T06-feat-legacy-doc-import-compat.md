# E04-T06：`[feat]` 历史 `.doc`/`.dot` 魔数分流与 `render_service` 隔离转 `.docx` 兼容导入/打开

- **子任务 ID**：`E04-T06`
- **所属主任务**：[E04-template-reuse-loop](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E04-T01`

---

## 1. 目标与背景

国内政企、高校与科研院所（如《国家重点研发计划项目申报书》、高校技术报告模板等）大量官方原件仍是 Word 97–2003 二进制 `.doc` / `.dot` 格式，或将 `.docx` 直接以 `.doc` 后缀分发。在不引入任何 C/C++ 解析库的前提下，复用现有隔离 `render_service` 底座，实现安全、无弹窗的 `.doc`/`.dot` 模板导入与文档只读/转 `.od` 兼容打开（明确不做 `.doc` 导出写出）。

---

## 2. 涉及文件与符号

- `src-tauri/src/render_service/`:
  - `protocol.rs`（新增 `WorkerOp::ConvertDocToDocx` 请求与响应契约）；
  - `com_win.rs`（复用同一安全 STA COM 会话，增加 `convert_doc_to_docx`：`Documents.Open` + `SaveAs2(outPath, 16)` 主调用与 `SaveAs(outPath, 16)` 回退，按 `T01` Track E 双宿主实测定案）；
  - `worker.rs`（增加 LibreOffice headless `--convert-to docx` 分支及进程超时强杀）；
  - `manager.rs` & `pipeline.rs`（封装带哈希缓存与错误分类的 `.doc` 转 `.docx` 调用入口）。
- `src-tauri/src/commands/`:
  - `style.rs`（`import_dotx_template` 放开 `.doc`/`.dot` 入口并接入转换）；
  - `docx.rs` & `document.rs`（`analyze_docx_styles`、`import_docx_to_ast_with_mapping`、只读文档打开支持 `.doc`）；
  - `src-tauri/src/workspace/rules.rs`（工作区文件识别与规则）；
  - `src/lib/pathUtils.ts` & 前端文件选择器 / 导入入口。
- SSOT 文档：`docs/architecture/OVERVIEW.md`、`docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/specs/STYLE_AND_OOXML.md`。

---

## 3. 详细技术规格

1. **魔数分流（不迷信文件扩展名，严查文件首部字节）**：
   - 仅读取文件首部字节（`T01` Track E 已证实真 `.doc` 内嵌主题 ZIP 流会导致全文件扫描 `is_zipfile` 误判为 `true`）：
     - **`50 4B 03 04`（披着 `.doc` 后缀的 OOXML ZIP）**：零开销直通现有 `.docx`/`.dotx` 解析与净化路径，无需本地安装 Office；
     - **`D0 CF 11 E0`（真 OLE2 二进制 `.doc`/`.dot`）**：仅当扩展名为 `.doc`/`.dot` 时进入隔离转换通道；**`.docx`/`.dotx` 呈 `D0 CF 11 E0` 魔数时继续按 `[ENCRYPTED_DOCX]` 拒收**（保持 E01 加密文档拦截）；
     - 其他未知格式：边界立即报错拒收。
2. **原始字节剥离 `Zone.Identifier` 与进程隔离防弹窗（已验证痛点）**：
   - 必须通过 `fs::read` + `fs::write` 将原始字节**重新写入** `<app_data_dir>/render-cache/tmp/<uuid>.doc` 干净临时副本（**禁止使用会保留 Windows NTFS `Zone.Identifier` 备用流的 `fs::copy`**），绝不修改用户源文件；
   - 沿用现有 `render_service` 安全防线：独立 worker 子进程、`AutomationSecurity=3`（强制禁宏）、`REJECT_PASSWORD_SENTINEL`（密码保护文档立即拒收不弹框）、超时强杀与 PID 清理；
   - 无可用 Word / WPS / LibreOffice 时，返回清晰中文提示引导用户手动另存为 `.docx` 后再导入。
3. **安全边界与入口集成**：
   - **模板导入（`import_dotx_template`）**：`.doc`/`.dot` 转换产出的临时 `.docx` 必须完整走一遍 `template_pkg` 安全净化（剥离 VBA/OLE/ActiveX/外链，严守 `<= 8 MiB` / `<= 64` 条目限额）与 `E04-T02` 固定区/插槽提取，最终落盘为标准 `.dotx` 模板，后续编辑预览全程零额外转换开销；
   - **工作区打开与转 `.od`（`workspace` + `import_docx_to_ast_with_mapping`）**：按源文件哈希将转换结果缓存于 `<app_data_dir>/render-cache/`，支持工作区直接预览与导入为 `.od`；
   - **Non-Goal**：不提供导出或保存回 `.doc` 的能力。

---

## 4. 验收标准与验证命令

- [x] 单元测试覆盖：ZIP 伪装 `.doc` 零 Office 直通、未知魔数拒收、加密/超限文档拦截、纯 Rust 零 C/C++ 依赖检查。
- [x] 使用 `.agent-acceptance/2026-12-06-E04-T0-samples/` 中的 `user-01-hunan-grad-tech-report.doc` 等真 `.doc` 模板完成测试：成功无弹窗转换并通过 `template_pkg` 净化、保留多节/表格/底纹/图片结构。
- [x] 运行以下验证与桌面验收全绿（**Tier 1**）：
  - `npm run verify`
  - `npm run tauri dev` WebView2 CDP 验证在前端选择 `.doc` 模板导入入库与工作区打开 `.doc` 文档交互流程。

---

## 5. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`- (swarm:t06-author, landed on main)`
- **Claimed At**：`2026-12-06T17:47:30+08:00`
- **Branch / Base SHA / Worktree**：`main` @ `c750354` (rebased onto `fe0b4cb`, merged `--ff-only`, task branch deleted)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` (`c750354`) + Tier 1 WebView2 CDP acceptance + `npm run check:docs`
- **Blocker**：-
- **Next First Action**：None (`E04-T06` DONE).
- **Decisions**：仅做导入/打开期一次性隔离转 `.docx`，绝不引入 C/C++ 解析库，绝不支持写回 `.doc`；按 `T01` Track E 裁决强制首字节魔数分流（防 OLE2 内嵌 ZIP 流误判且保留 `.docx` `[ENCRYPTED_DOCX]` 拦截）、使用 `fs::read`+`fs::write` 剥离 `Zone.Identifier`（禁用 `fs::copy`），COM 转换采用 `SaveAs2(outPath, 16)` 为主、`SaveAs(outPath, 16)` 为回退并必过 `template_pkg` 净化。

## 6. 进度日志（追加写）

- `2026-12-06`：根据用户真实 `.doc` 样本诉求及 `render_service` 架构可行性评估建立任务规格。
- `2026-12-06`：完成历史 `.doc`/`.dot` 首字节魔数分流、`Zone.Identifier` ADS 原始字节剥离、`render_service` 隔离 `ConvertDocToDocx`（`SaveAs2(16)`/`SaveAs(16)`/LibreOffice）与工作区/导入/转换全链路接入；通过独立代码评审、`npm run verify`（156 Rust 单元测试 + 16 Golden/契约 + 全量前端/Sidecar/文档门禁）及 Tier 1 WebView2 CDP 实机验收（含 `Zone.Identifier` 的 `user-01-hunan-grad-tech-report.doc` 14 页真值预览 `9458ms`、`.doc`→`.dotx` 入库 `134ms` 并在样式工作室核验后清理、`.doc`→`.od` 转换 `266ms` 产出 `187` 块、零 console/页面错误），已落地 `main`（`c750354 [feat] support legacy .doc/.dot magic routing and isolated conversion`）。

# E01-T01：加固 `pdf_exporter/engines.rs` 安全性与引擎优先级

- **子任务 ID**：`E01-T01`
- **所属主任务**：[E01-truth-preview-foundation](./EPIC.md)
- **PR 类型**：`[fix]`
- **前置依赖**：无
- **预估体量**：~250 行 Rust 改动

---

## 1. 目标与背景

当前 `src-tauri/src/pdf_exporter/engines.rs` 存在 4 个严重隐患，直接危及用户正在编辑的 Word 文档安全与 PDF 导出/预览保真度：
1. **引擎优先级排反**：`export_pdf` 先尝试 `try_libreoffice_pdf` 再尝试 `try_word_com_pdf`，导致装有 Microsoft Word 的 Windows 机器反而用 LibreOffice 出图。
2. **数据丢失高危隐患**：`try_word_com_pdf` 在 `$word = New-Object -ComObject Word.Application` 未隔离现有进程，并在 `finally` 中无条件执行 `$word.Quit($false)`，在部分 Office/C2R 配置下可能直接不保存关闭用户正在编辑的 Word 文档。
3. **无超时与宏防护**：`.status()` 永久阻塞（遇到首次激活、许可协议、受保护视图或加密文档密码框时进程死锁），且未设置 `AutomationSecurity = 3 (msoAutomationSecurityForceDisable)`。
4. **LibreOffice 冷启慢 & `reg.exe` 子进程依赖**：`try_libreoffice_pdf` 每次新建临时 `profile` 目录导致首启耗时数秒；注册表探测依赖外部 `reg.exe` 子进程。

---

## 2. 涉及文件与符号

- `src-tauri/Cargo.toml`：新增纯 Rust 依赖 `winreg`（校验无 C/C++ 编译依赖）。
- `src-tauri/src/pdf_exporter/engines.rs`：
  - `export_pdf`（调整引擎尝试顺序为 Word COM → LibreOffice → Headless Browser）
  - `try_word_com_pdf`（注册表探测改用 `winreg`；新增独立进程/共享实例保护、禁用宏、超时强杀、空密码拒弹框）
  - `try_libreoffice_pdf`（改用持久化 profile 目录与超时控制）
  - `find_headless_browser` / `has_word`（使用 `winreg` 检测默认 `.docx` 关联与安装路径）
- `src-tauri/src/pdf_exporter/tests.rs`：补充超时的 mock/边界单测、注册表检测单测及引擎优先级校验。
- `docs/architecture/OVERVIEW.md`：若在 `Cargo.toml` 基线列表列出 `winreg`，同步文档清单。

---

## 3. 详细技术规格

1. **调整引擎顺序**：`export_pdf` 优先级改为 `try_word_com_pdf` → `try_libreoffice_pdf` → `try_headless_browser_pdf`。
2. **Word COM 安全护栏（PowerShell 过渡层安全补丁）**：
   - 在脚本中创建前记录已存在的 `WINWORD.EXE` PID 集合，设置 `$word.AutomationSecurity = 3`、`DisplayAlerts = 0`、`Visible = $false`。
   - **共享实例保护**：若检测已有实例被复用或 `$word.Documents.Count -gt 0`（在 `Open` 前校验），立即退出且**严禁**调用 `$word.Quit($false)`；仅关闭脚本自己打开的只读文档对象 `$doc.Close($false)`，且仅当确认是本次新建进程时才调用 `$word.Quit($false)`。
   - `Documents.Open` 显式传只读参数并传入空 `PasswordDocument` 防止加密文档弹密码框挂起。
   - Rust 侧使用 `spawn()` + 轮询/超时看门狗（例如导出超时 30s），超时后 kill 子进程与本次新建的 `WINWORD.EXE` PID（绝不误杀用户已有进程）。
3. **LibreOffice 持久 Profile**：
   - 将 `-env:UserInstallation` 指向稳定目录（例如 `<temp_dir>/onedoc_lo_profile` 或 `<app_data_dir>/lo-profile`），不再每次生成 `Uuid::new_v4()`，并加入进程超时限制（如 45s）。
4. **引入 `winreg`**：替换 `hidden_program("reg")` 调用，使用纯 Rust 读取 `HKCR\Word.Application` 与 `HKCR\.docx` 默认 ProgID。

---

## 4. 红线与同步要求

- 本任务为纯粹的 `[fix]` PR，不引入常驻 worker 或 `pdf.js` 等新架构（留待 `T03`/`T04`/`T05`）。
- 严格遵守 `ADR-0002`：执行 `cargo tree -p onedoc` 确认 `winreg` 不引入任何 C/C++ 构建脚本或 native sys crate。
- 严格维护 `export_pdf` 的 `PdfExportResult` 零-`null` IPC DTO 结构不变。

---

## 5. 验收标准与验证命令

- [ ] `try_word_com_pdf` 具有明确超时机制、禁用宏配置与非自建实例 `Quit` 防护。
- [ ] `export_pdf` 优先使用 Word，回退 LibreOffice，最后 Edge/Chrome。
- [ ] `try_libreoffice_pdf` 使用持久化 profile 目录并具备超时回收。
- [ ] 运行以下命令全部通过：
  - `npm run test:rust`
  - `npm run check:rust`
  - `npm run check:docs`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:engines-fix`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e01-t01-fix-engines-safety`, landed `a2802ec`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `a2802ec` (`typecheck`, `test:fe`, `test:sidecar`, `test:integration`, `check:cycles`, `vite build`, `test:rust` 107+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E01-T01` DONE; unblocks `E01-T04` once `E01-T03` completes)
- **Decisions**：Added pure-Rust `winreg` (`windows-sys`/`windows-link` only, ADR-0002 verified); reordered `export_pdf` to Word COM -> LibreOffice -> Headless Browser; enforced pre-PID snapshot, `AutomationSecurity=3`, `Documents.Count==0` shared-instance guard, empty `PasswordDocument`, 30s/45s/30s watchdogs, and persistent LO profile.

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建（状态以 `BOARD.md` 为唯一 SSOT）。
- `2026-12-05`：完成 `E01-T01` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`a2802ec [fix] harden pdf_exporter engines safety, timeouts, priority, and winreg`。

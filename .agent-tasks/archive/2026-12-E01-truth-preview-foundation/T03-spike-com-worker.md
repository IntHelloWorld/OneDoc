# E01-T03：`[spike]` 3 天限时验证纯 Rust `windows` crate 自重启 COM Worker

- **子任务 ID**：`E01-T03`
- **所属主任务**：[E01-truth-preview-foundation](./EPIC.md)
- **类型**：`[spike]`（**非 PR** 限时实验与决策门；唯一持久产物直接写入本文件的 `实测结论与裁决` 与 `Handoff -> Decisions`，不直接合入业务代码 PR）
- **前置依赖**：无
- **时间盒上限**：3 个工作日

---

## 1. 目标与核心问题

验证是否可以**直接跳过 PowerShell**，在 Windows 下用纯 Rust `windows` crate 实现主程序自重启侧车 `onedoc.exe --render-worker`，从而：
- 完全避开政企 Windows EDR / 360 / 火绒对“隐藏 `powershell.exe` 拉起 Office COM”的拦截及 Constrained Language Mode (CLM) 限制；
- 天然复用主程序签名与打包体积，避免额外 `externalBin` C# 工具链。

**决策门槛（Go / No-Go）**：如果纯 Rust COM `IDispatch` 实现超过 **3 个工作日**仍无法在 Microsoft Word（与 WPS 若本机有装）稳定跑通导出 + 看门狗隔离，**立即停止死磕，启动 Plan B**：fork Apache-2.0 开源的 `OfficeToPDF`（C#，跑在 Win10/11 系统自带 .NET Framework 4.8 上），仅在 `Main` 增加 stdin JSONL 常驻循环，并立一份独立 ADR 记录双工具链权衡。

---

## 2. 重点验证项（逐条实测打勾）

1. **Crate 与编译验证**：
   - 验证 `windows` crate（`Win32_System_Com`, `Win32_System_Ole`, `Win32_System_Variant`, `Win32_UI_WindowsAndMessaging`）与 `wincom` crate 的可用性：
     - 只链接 `windows-targets` 预编译导入库，**零 C/C++/CMake 编译**，符合 `ADR-0002`。
     - 对比使用 `wincom` 与手写 ~200 行 `IDispatch::GetIDsOfNames`/`Invoke` + `VARIANT` RAII 封装的复杂度。
2. **STA 线程与消息泵 + 忙重试**：
   - 验证独立 STA 线程初始化（`CoInitializeEx(COINIT_APARTMENTTHREADED)`）与 Win32 消息泵配合。
   - 验证 `CoRegisterMessageFilter` 捕获 Word 忙时返回的 `RPC_E_CALL_REJECTED` / `SERVERCALL_RETRYLATER` 并自动退避重试。
3. **进程归属与用户实例防抢占（核心安全项）**：
   - 验证创建实例后设置 `Application.Caption = "onedoc-<uuid>"` → `FindWindowW("OpusApp", caption)` → `GetWindowThreadProcessId` 是否能 100% 精准拿回刚启动的 `WINWORD.EXE` PID。
   - 验证在用户桌面已经打开一个正在编辑（未保存）的 Word 窗口时，worker 创建新实例（或拒绝复用 `Documents.Count > 0` 的共享实例）并导出结束后，**用户已打开的 Word 文档毫发无损**。
4. **弹窗抑制与导出参数（移植自 `OfficeToPDF` 配方）**：
   - 验证 `AutomationSecurity = 3`（禁用宏）、`DisplayAlerts = 0`、只读打开 + `AddToRecentFiles = false` + `Visible = false` + 空 `PasswordDocument` 遇到加密文档时立即报错而非弹出密码框。
   - 验证 `ExportAsFixedFormat` 参数：`OutputFileName`、`ExportFormat = wdExportFormatPDF (17)`、`OptimizeFor = wdExportOptimizeForOnScreen (1)`、`CreateBookmarks = wdExportCreateWordBookmarks (2)`、`Item = wdExportDocumentWithMarkup (7)` / `wdExportDocumentContent (0)`、`BitmapMissingFonts = true`。
5. **性能基准 & WPS 实测**：
   - 测量冷启动耗时、热态连续渲染 5 份 `.docx`（短文档/带图/长表格/带目录）的平均单次耗时与内存占用。
   - 若测试机安装有 WPS Office，顺带测试 `KWps.Application` ProgID 下的 `ExportAsFixedFormat` 行为差异。

---

## 3. 产出物

- 将完整实验数据、延迟测量表格、遇到的边界坑、以及**最终 Go（纯 Rust COM）或 Plan B（`OfficeToPDF` JSONL fork）明确裁决**直接写入本文件下方 `## 5. 实测结论与裁决` 与 `Handoff -> Decisions`，完成后同步修订 `E01-T04` 及 `E01` `EPIC.md`（若改走 Plan B）。
- 如决定走 Plan B，同步起草对应 ADR 计划项。

---

## 4. 验收标准

- [x] 在 Windows 真机完成上述 5 项实测，结论完整记录于本文件下方 `实测结论与裁决`。
- [x] 明确给出 `E01-T04` 采用「纯 Rust `windows` crate」还是「Plan B `OfficeToPDF` fork」的拍板结论，并完成下游规格回填。
- [x] 本次 Spike 结束前清理所有临时实验代码（或仅留经确认的实验结论），确保受追踪仓库保持干净且 `npm run verify` 正常。

---

## 5. 实测结论与裁决（Spike 完成后填写）

- **结论状态**：已完成（2026-12-05 Windows 真机实测，board `#29`）
- **最终方案裁决**：**GO — 纯 Rust `windows` crate (`0.62.2`) 自重启 `onedoc.exe --render-worker`**（拒绝 Plan B `OfficeToPDF` C#/.NET fork，并拒绝 `wincom 0.3.0`）
- **Word / WPS 实测摘要**：
  1. **Crate 与 ADR-0002 验证**：`windows = "0.62.2"` + `windows-core` + `windows-implement`（三者均已存在于 `src-tauri/Cargo.lock`）仅依赖 `windows-link v0.2.1`（`raw-dylib`），`cargo tree -e normal,build` 确认 **0 个 C/C++/CMake/`*-sys` 编译依赖**。手写 ~260 行 `ComVariant` + `DispObj` + `StaGuard` 优于 `wincom 0.3.0`（后者会引入旧版 `winreg 0.52`/`windows-sys 0.48`、丢弃 `pExcepInfo` 错误描述、缺 `DISP_E_PARAMNOTFOUND` 且无 `IMessageFilter`）。
  2. **STA + `CoRegisterMessageFilter`**：`CoInitializeEx(COINIT_APARTMENTTHREADED)` + `PeekMessageW` 消息泵 + `#[implement(IMessageFilter)]`（位于 `windows::Win32::Media::Audio::CoRegisterMessageFilter`，`HTASK` 位于 `Win32::Media`）在跨 STA 忙时测试中成功捕获 2 次 `SERVERCALL_RETRYLATER` 并退避重试（`150ms`）后成功返回。
  3. **进程归属与用户实例隔离**：在桌面存在未保存用户文档（`Docs=1, Saved=False`）的条件下，`CoCreateInstance(CLSCTX_LOCAL_SERVER)` 均成功拉起独立服务进程，未触碰用户文档。Word 16.0 可通过 `Caption="onedoc-..."` → `FindWindowW("OpusApp", caption)` → `GetWindowThreadProcessId` 100% 精确拿回新建 `WINWORD.EXE` PID（`Quit(byref 0)` 到进程退出耗时 `2.39–3.29s`）；**WPS 12.1 (`KWps.Application`) 窗体标题固定为 `"WPS Office"`（忽略 `Caption`）** 且派生 `/prometheus` + `/from_prome` 进程树，必须通过启动前后 `Toolhelp32Snapshot` 进程树差分跟踪新建 WPS PID（禁止误杀用户已有 `wps.exe`）。
  4. **弹窗抑制与密码陷阱（重大修正）**：**原规格传入空 `PasswordDocument=""` 会在 Word 16.0 上弹出可见模态 `"密码"` 对话框并挂死（2,263ms 即弹窗阻塞）！** 必须改为传入非空哨兵串 `"__onedoc_reject_pw__"`（`PasswordDocument` 与 `WritePasswordDocument`），配合前置 8 字节 OLE2 加密头校验（`D0 CF 11 E0 A1 B1 1A E1` vs ZIP `50 4B 03 04`），实测在 **38ms（Word `0x800A1520`）/ 45ms（WPS `0x80004004`）** 内无 UI 快速报错。此外，Word 强杀崩溃后会对崩溃路径触发 `Resiliency` `NUIDialog` 绕过 `DisplayAlerts=0`，Worker 打开文件必须总是复制为全新 UUID 临时文件。14 参 `ExportAsFixedFormat` 在 Word 与 WPS 下对 `final (Item=0)` 与 `all (Item=7)` 均稳定产出合法 `%PDF-1.7`。
  5. **性能基准（Release `--render-worker` JSONL 子进程，5 份 `.docx` 含短文/插图/7 页长表/3 页目录）**：
     - **Microsoft Word 16.0 (`WINWORD.EXE`)**：冷启+初始化 `1,244ms`（首渲染总耗时 `1,517ms`），热态 5 篇平均 **`468.2 ms`**（单页 `104–182ms`，7 页长表 `1,577ms`，目录 `347ms`），峰值 RSS `262.7 MiB`。
     - **WPS 12.1.0.29690 (`KWps.Application`)**：冷启+初始化 `971ms`（首渲染总耗时 `1,430ms`），热态 5 篇平均 **`232.4 ms`**（单页 `92–98ms`，7 页长表 `647ms`，目录 `227ms`），进程树峰值 RSS 合计 `224.8 MiB`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (`swarm:office-spikes`, non-PR spike completed)
- **Claimed At**：`2026-12-05T12:35:49+08:00`
- **Branch / Base SHA / Worktree**：spike (non-PR, `%TEMP%\onedoc_com_spike` cleaned, `git status` clean)
- **Modified / Uncommitted**：-
- **Last Green Command**：Release `--render-worker` live COM benchmarks against Word 16.0 & WPS 12.1 (`#29`)
- **Blocker**：-
- **Next First Action**：None (`E01-T03` DONE; conclusions backfilled into `T04-feat-render-worker-service.md`, unlocking `E01-T04`)
- **Decisions**：GO on pure-Rust `windows = "0.62.2"` custom ~260L `IDispatch`/STA/`IMessageFilter` worker; reject Plan B and `wincom 0.3.0`; replace empty `PasswordDocument=""` with sentinel `"__onedoc_reject_pw__"` + OLE2 magic-byte preflight; always open fresh UUID temp `.docx` copy to evade Word Resiliency crash dialog; track WPS PIDs via pre/post `Toolhelp32Snapshot` diff.

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建（非 PR Spike，结论将直接写入本文件）。
- `2026-12-05`：完成纯 Rust `windows 0.62.2` COM Worker 全 5 项真机验证（board `#29`），拍板 GO 方案并修正密码哨兵、Resiliency 临时副本与 WPS 进程树追踪约束，同步回填 `T04-feat-render-worker-service.md`。

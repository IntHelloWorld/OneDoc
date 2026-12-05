# E01-T04：生产化 `--render-worker` 常驻进程、`RenderService` 队列与缓存

- **子任务 ID**：`E01-T04`
- **所属主任务**：[E01-truth-preview-foundation](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：`E01-T01`, `E01-T03`
- **预估体量**：~600–750 行 Rust + ~120 行 TS IPC Bridge

---

## 1. 目标与背景

将 `E01-T03` 验证通过的渲染后端接入 OneDoc 桌面端生产主链路，构建高可靠、可取消、有界缓存的真值渲染调度中心 `render_service`，并通过 Tauri IPC 暴露给前端预览表面。

---

## 2. 涉及文件与符号

- `src-tauri/src/main.rs`：在 `onedoc_lib::run()` 之前优先检查命令行参数 `--render-worker`，命中时直接进入 worker JSONL stdio 事件循环（不初始化 Tauri/WebView2）。
- `src-tauri/Cargo.toml`：按 `E01-T03` 结论添加纯 Rust `windows = "0.62"`（`windows-core` + `windows-implement`，手写 `com.rs` `ComVariant`/`DispObj`/`StaGuard` 包装，拒绝 `wincom` 与 Plan B）。
- `src-tauri/src/render_service/`（新建 L3/L1 模块，在 `src-tauri/src/lib.rs` 声明并纳入 `RunEvent::Exit` 同步停机清理）：
  - `mod.rs` / `manager.rs`：单池（pool size = 1）常驻 worker 生命周期管理、任务优先级队列（**同一 `docKey` 仅保留最新任务，丢弃未开始旧任务**）、超时看门狗（超时强杀 worker 与对应 `wordPid` 并自动拉起一次；连续失败熔断并标记“需要用户在 Word 中打开一次/降级近似”）。
  - `worker.rs`（或 `com_worker.rs`）：实现 JSONL stdio 协议（参照 `pi_sidecar/` 模式）：
    - 请求：`{ id, op: "render", docxPath, pdfPath, markup: "final" | "all", fields: "none" | "toc", timeoutMs }`
    - 响应：`{ id, ok, pages?, ms, engine, engineVersion?, wordPid?, error? }`
  - `cache.rs`：磁盘缓存 `<app_data_dir>/render-cache/`（LRU 淘汰上限如 256 MiB / 200 项），Key = `SHA-256(docx_bytes) + ":" + engine_id + ":" + engine_version + ":" + font_fingerprint + ":" + markup + ":" + fields`。
  - `engines.rs`（与 `pdf_exporter` 协作）：使用 `winreg` 读取 `HKCR\.docx` 默认打开程序（Word / WPS）→ LibreOffice 持久 profile → None，返回当前可用引擎与真值判定。
- `src-tauri/src/commands/` & `src-tauri/src/lib.rs`：新增 **3 个 Tauri IPC 命令**（43 → 46）：
  1. `render_docx_pdf`（接受 `.od` AST+Style 编译或外部 `.docx` 路径，遵守 `One DOCX` 原则先走 `docx_compiler` 产生唯一字节再落盘渲染，返回缓存的本地 PDF 文件路径、引擎元数据、耗时、是否缓存命中；**禁止返回巨型 PDF base64**）
  2. `cancel_render`
  3. `get_render_engines`
  - 另加 1 个进度/状态事件 `onedoc://render-progress`（参考 `pi_sidecar/events.rs` 防抖与 `instanceId` 隔离）。
- `src/lib/tauri/`：新增对应 TypeScript `invoke()` 封装与类型定义（遵守 zero-`null` 规范）。
- `docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/architecture/OVERVIEW.md`：更新命令索引（运行 `node scripts/verify-docs.mjs --write`）、模块列表（16 → 17）、事件表及持久化目录 `<app_data_dir>/render-cache/`。

---

## 3. 详细技术规格

1. **严格隔离外部 `.docx` 与 `.od` 域策略**：
   - `.od` 编译出的文档在有 Word 引擎时按 `fields` 参数决定是否刷新 TOC 域；
   - 外部只读 `.docx` 默认传 `fields: "none"`（**绝不擅自刷新外部文件域**，确保显示其缓存值，与用户直接双击用 Word 打开看到的一模一样）。
2. **安全与崩溃恢复**：
   - `Application.Quit` 只允许在确认自建 `wordPid` 时调用。
   - 若 Tauri 退出（`RunEvent::Exit`），必须在退出回调中同步关闭 worker 并确认孤儿 `WINWORD.EXE`（按跟踪的 PID）已回收。
   - 缓存读写全部走 `common::fs_io::atomic_write`，防止并发渲染读到半截 PDF。
3. **缓存键统一**：复用 `common::crypto` 纯 Rust SHA-256。
4. **`E01-T03` 实测回填安全护栏（必选实现）**：
   - **禁止传入空 `PasswordDocument=""`**：对 `PasswordDocument` 与 `WritePasswordDocument` 传入非空哨兵串 `"__onedoc_reject_pw__"`，并在调用 COM `Open` 前先检查文件前 8 字节是否为 OLE2 加密头（`D0 CF 11 E0 A1 B1 1A E1`），防止触发 Word 模态密码弹框挂死。
   - **规避 Word `Resiliency` 崩溃弹窗**：强杀 `WINWORD.EXE` 后 Word 会记住上次崩溃路径并在下次打开时弹 `NUIDialog`，因此Worker 每次渲染都必须复制为全新 UUID 临时 `.docx` 路径再 `Open`。
   - **双引擎 PID 隔离与优雅退出**：Word 通过 `Caption` + `FindWindowW("OpusApp", caption)` + `GetWindowThreadProcessId` 定位 PID；WPS 忽略 `Caption` 且派生 `/prometheus` + `/from_prome` 进程树，必须通过启动前后 `Toolhelp32Snapshot` 差分精准追踪本次拉起的 WPS PID（绝不触碰用户已有 `wps.exe`）。调用 `Quit(wdDoNotSaveChanges=0)` 后预留 `3.5–4.0s` 优雅退出等待再执行看门狗强杀；`CoRegisterMessageFilter` 位于 `windows::Win32::Media::Audio`（`HTASK` 位于 `Win32::Media`）。

---

## 4. 红线与同步要求

- **Strict 46 == 46 Parity**：`src-tauri/src/lib.rs` `generate_handler!` 与 `src/lib/tauri/*.ts` `invoke()` 双向完全相等。
- **DAG 分层**：`render_service` 若位于 L3，可调用 `docx_compiler` / `common` / `od_format` 加载资源；绝不反向被 L0–L2 依赖。
- **零-`null` DTO**：新返回结构体所有 `Option<T>` 必须标注 `#[serde(default, skip_serializing_if = "Option::is_none")]`。

---

## 5. 验收标准与验证命令

- [x] 冷启与热态连续队列测试：快速连续提交 10 次变更，仅渲染首尾有效版本，不产生僵尸 `WINWORD.EXE`。
- [x] 超时看门狗测试：模拟挂起后在超时窗口内自动强杀并可降级或恢复。
- [x] 磁盘缓存命中测试：相同输入第二次秒级返回（`cached: true`）。
- [x] 执行全栈验证全部通过：
  - `node scripts/verify-docs.mjs --write`
  - `npm run verify`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:inspector-fix`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:50:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e01-t04-feat-render-worker-service`, landed `bb5ad21`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `bb5ad21` (`typecheck`, `test:fe` 25/194, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles` 171, `vite build`, `test:rust` 130+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E01-T04` DONE; unblocks `E01-T05`)
- **Decisions**：采用纯 Rust `windows 0.62.2` 自研 `IDispatch`/STA/`IMessageFilter` 包装（拒绝 `wincom` 与 Plan B）；落地密码哨兵 `"__onedoc_reject_pw__"`、OLE2 预检、UUID 临时副本避开 Resiliency、WPS `Toolhelp32Snapshot` 进程树差分、暖态 `office_pids` 跨渲染保留与 `RunEvent::Exit` 优雅关闭/兜底回收、`46 == 46` IPC 契约及 `<app_data_dir>/render-cache/` 磁盘缓存。

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建，待 `E01-T01`、`E01-T03` 完成后解锁。
- `2026-12-05`：按 `E01-T03` 实测 GO 结论（board `#29`）解锁并回填 COM 安全护栏约束。
- `2026-12-05`：完成 `E01-T04` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`bb5ad21 [feat] add --render-worker COM daemon, render_service queue/cache, and 3 render IPCs`。

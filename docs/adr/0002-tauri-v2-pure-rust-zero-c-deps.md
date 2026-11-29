# ADR-0002：桌面端选型 Tauri v2 (Rust)，并严守“纯 Rust 零 C/C++ 编译依赖”纪律

- **Status**: Accepted（Amended — 2026-11）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-002

---

### 背景
OneDoc 明确追求“秒开启动、低内存驻留、毫秒级大文档编译”。同时，当前 Windows 构建宿主机环境存在特定约束：**仅安装了 VC 14.0（VS 2015）工具链与 Windows Kits 8.1/10.0.10240**，缺少现代 VS 2022/CMake C++ 编译环境。

### 决策
1. **选择 Tauri v2 而非 Electron**：复用系统原生 WebView2（Windows 148.x Chromium 内核）/ WKWebView，避免每次捆绑 120MB+ Chromium 与 V8 实例，空闲内存保持在 30–50MB 级别。
2. **Rust 后端严禁引入需编译 C/C++/CMake 的 Crate**：
   - 不使用 `rusqlite`、`ring`、`aws-lc-rs`、`openssl-sys` 等依赖原生 C 构建的库。
   - 统一采用纯 Rust 生态：`zip`（`default-features = false, features = ["deflate"]`）、`quick-xml`、`walkdir`、`tokio`、`reqwest`（`default-features = false, features = ["json", "stream", "native-tls"]`，直接调用 Windows 原生 `schannel`）。

### 权衡与后果
- **优点**：打包体积精简（约 10–20MB 量级，调试版 `onedoc.exe` 约 18MB），在老旧/精简 MSVC 宿主机上也可一次链接通过；`zip + quick-xml` 编译百页 `.docx` 仅需数十毫秒。
- **代价**：若未来需要本地全文检索引擎（Phase 2），应选用纯 Rust 存储方案（如 `tantivy` 或纯 Rust 内存倒排索引）而非绑定 C 库的 `rusqlite` FTS5。

---

## 修订记录（Amendment）

- **2026-11（Phase 1–2 / OD-2 A 落地现状）**：
  1. **移除 `reqwest` 与 `llm_proxy.rs`（OD-2 A）**：随着所有桌面端模型通信全面迁至 Pi Agent Sidecar（[ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md)），Phase 1–2 已删除 `llm_proxy.rs`、6 个零调用旧命令及 `reqwest`/`futures-util` 依赖。
  2. **当前纯 Rust 依赖清单（[Cargo.toml](../../src-tauri/Cargo.toml)）**：`tauri`、`tauri-plugin-dialog`、`serde`、`serde_json`、`zip`（`default-features = false, features = ["deflate"]`）、`quick-xml`、`lopdf`、`walkdir`、`base64`、`uuid`、`tokio`、`notify`，外加 `common::crypto` 自研纯 Rust FIPS 180-4 SHA-256，严格维持零 C/C++/CMake 依赖。
  3. **本地全文检索已纯 Rust 实现**：`workspace_search.rs` 基于 `walkdir` 与既有 `.od`/`.docx`/`.pdf` 纯 Rust 提取器实现跨格式检索，无需引入 C 绑定的 SQLite FTS5。
  4. **Clippy 零告警门禁**：Phase 2 末已移除过渡期 `check-clippy-ratchet.mjs`，升级为 `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` 零告警门禁。

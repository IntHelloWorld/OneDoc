# ADR-0002: Tauri v2 (Rust) Desktop Shell with Zero C/C++ Build Dependencies

- **Status:** Accepted (Amended — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-002

---

## Context

OneDoc targets instant startup, low idle memory consumption, and millisecond-scale compilation of large documents. Simultaneously, target Windows build hosts carry a specific constraint: **only VC 14.0 (VS 2015) build tools and Windows Kits 8.1 / 10.0.10240 are available**, without a modern VS 2022 / CMake C++ native build environment.

## Decision

1. **Choose Tauri v2 over Electron:** Reuse the OS-native WebView2 (Chromium on Windows) / WKWebView rather than bundling 120MB+ Chromium and V8 instances, keeping idle memory around 30–50MB.
2. **Prohibit Rust crates that compile C, C++, or CMake code:**
   - Do not use `rusqlite`, `ring`, `aws-lc-rs`, `openssl-sys`, or similar C-dependent crates.
   - Standardize on pure-Rust crates: `zip` (`default-features = false, features = ["deflate"]`), `quick-xml`, `walkdir`, `tokio`, and `reqwest` (`default-features = false, features = ["json", "stream", "native-tls"]`, leveraging Windows `schannel`).

## Consequences

- **Benefits:** Compact binary footprint (~10–20MB installers; debug `onedoc.exe` ~18MB) that links cleanly even on minimal/legacy MSVC toolchains; `zip + quick-xml` compiles 100-page `.docx` output in tens of milliseconds.
- **Trade-offs:** Any future local full-text search index (Phase 2) must adopt a pure-Rust engine (such as `tantivy` or an in-memory pure-Rust index) rather than C-bound `rusqlite` FTS5.

---

## Amendments

- **2026-11 (Live Architecture):**
  1. **Removed `reqwest` and `llm_proxy.rs`:** Once desktop model communication moved entirely into the Pi Agent Sidecar ([ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md)), `llm_proxy.rs`, its unused IPC commands, and `reqwest`/`futures-util` were deleted.
  2. **Current pure-Rust dependency baseline ([Cargo.toml](../../src-tauri/Cargo.toml)):** `tauri`, `tauri-plugin-dialog`, `serde`, `serde_json`, `zip` (`default-features = false, features = ["deflate"]`), `quick-xml`, `lopdf`, `walkdir`, `base64`, `uuid`, `tokio`, and `notify`, paired with `common::crypto` in-house pure-Rust FIPS 180-4 SHA-256—maintaining zero C/C++/CMake dependencies.
  3. **Pure-Rust workspace search shipped:** [workspace/search.rs](../../src-tauri/src/workspace/search.rs) implements cross-format search via `walkdir` and pure-Rust `.od`/`.docx`/`.pdf` extractors with no C SQLite dependency.
  4. **Zero-warning Clippy gate:** Enforced via `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`.

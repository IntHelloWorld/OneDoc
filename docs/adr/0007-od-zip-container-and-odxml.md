# ADR-0007：`.od` ZIP 容器、受限 XHTML（ODXML）与 OD-4 B 原生崩溃恢复

- **Status**: Accepted（2026-11）
- **关联规范**：[OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) · [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md)

---

## 背景

OneDoc 早期原型曾采用平铺 JSON（`.onedoc.json`）或纯 Markdown 存储文档，随着文档体量与排版复杂度提升，暴露出四类结构性瓶颈：
1. **图片载荷膨胀**：Base64 图片直接内联进单一文本文件会导致 JSON/Markdown 动辄数兆，既拖慢编辑器解析，也极易污染 AI Agent 的上下文窗口；
2. **样式与正文耦合缺失快照**：若文档仅存 `styleProfileId` 而不携带模板快照与局部微调，换机打开或升级全局模板后版式会发生不可控漂移；
3. **LLM 编辑 JSON 语法脆弱**：JSON 对转义字符、逗号与深层嵌套极其敏感，且不适合按行/按章节精确做 MultiEdit；
4. **崩溃恢复受限 `localStorage`**：浏览器 `localStorage` 存在 ~5 MiB 配额上限且同步阻塞主线程，大文档或含多图草稿极易写入失败或丢失。

## 决策

1. **采用 `.od` 标准 ZIP 单文件容器**：每个 `.od` 文件是无密码 DEFLATE ZIP，固定包含 4 个顶层元数据/源码条目（`manifest.json`、`doc.xml`、`style.json`、`overrides.json`）与内容寻址的二进制图片目录 `assets/<sha256前16位>.<ext>`，单条解压上限 `20 MiB`、总量 `64 MiB`、条目数 `1024`（经 [zip_guard.rs](../../src-tauri/src/common/zip_guard.rs) 防 Zip-Slip 与解压炸弹）。
2. **正文采用受限 XHTML（ODXML）并彻底剥离视觉属性**：`doc.xml` 仅承载 13 种语义 `DocBlock` 标签，禁止写入 `style`/`font`/`class`/`id` 等表现层或运行时属性；贯彻**读宽写严**（解析边界宽容清洗并输出告警，写盘严格按 Rust 规范化输出，且自动编号开启时不落盘 `<num>`）；由无 profile 16 组跨端黄金夹具（`src-tauri/tests/fixtures/odxml/`）锁定 Rust 与 TS 编解码一致性。
3. **磁盘持久化以 Rust 原子写盘为唯一权威**：`write_od_file` / `create_od_file` 统一通过同目录临时文件 + `sync_all()` + 原子替换落盘，自动执行资产内容去重与未引用 `assets/*` 垃圾回收。
4. **OD-4 B 原生磁盘崩溃恢复（[recovery.rs](../../src-tauri/src/recovery.rs)）**：废除 `localStorage` 恢复草稿方案，改为由 Rust 原生托管于 `<app_data_dir>/recovery/{path|doc}_<sha256前32hex>.json`（`save_recovery_draft` / `load_recovery_draft` / `clear_recovery_draft`），支持 `20 MiB` XML 上限、Windows 路径键归一化与损坏 JSON 快速失败，不保留 `localStorage` 双轨静默回退。

## 权衡与后果

- **优点**：单文件便携分享（图片与模板快照全自包含）、Agent 仅操作纯净可读的受限 XHTML（零 Base64 噪音）、大文档崩溃恢复彻底摆脱浏览器存储配额限制。
- **代价**：Rust 与 TS 两侧需共同维护 ODXML 编解码器与 `DocBlock` 变体定义，因此必须通过 16 组双端黄金夹具、`verify-docs` INV-3 及编译期穷举（Rust 禁 `_ =>`、TS `assertNever`）持续锁死，防止双端语义漂移。

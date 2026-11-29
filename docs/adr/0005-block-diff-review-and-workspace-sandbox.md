# ADR-0005：块级 Diff 审阅队列与本地工作区安全边界

- **Status**: Accepted（Partially Superseded by [ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md) & [ADR-0010](./0010-security-boundaries-and-image-policy.md) — 2026-11）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-005

---

### 决策
1. **块级 Diff 审阅（[docDiff.ts](../../src/lib/docDiff.ts)）**：Agent 调用 `replace_document` 或 `upsert_blocks` 修改非空文档时，不直接覆盖用户当前正文，而是生成 `PendingDiff` 队列并在 `PagedPreview` 中渲染红删绿增对比块，用户可逐块 `接受/拒绝` 或一键批量应用。
2. **工作区安全沙箱（[workspace/mod.rs](../../src-tauri/src/workspace/mod.rs)）**：`delete_workspace_file` 在执行删除前强制对 `workspace_root` 与 `file_path` 调用 `fs::canonicalize`，确认目标路径前缀严格位于工作区内，防止路径穿越误删系统文件。
3. **LLM 密钥与流式取消（`llm_proxy.rs`）**：桌面端所有模型请求默认通过 Rust 原生代理发出（绕开浏览器 CORS 限制），并通过 `StreamRegistry` 维护 `oneshot::Sender` 实现毫秒级中断生成。

---

## 修订记录（Amendment）

- **2026-11（Phase 1–2 演进与部分替代说明）**：
  1. **块级 Diff 审阅延续并升级**：旧工具 `replace_document` / `upsert_blocks` 已演进为 `.od` 语义五件套（`od_edit` / `od_write`，见 [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)），仍坚持非空文档经 `PendingDiff` 可视化审阅，新增 `reconcileBlockIds` ID 稳定化与 `numbering_batch` 编号批量折叠项。
  2. **工作区安全边界扩展并显式登记范围外基线**：`delete_workspace_file` 的 `canonicalize` 约束继续生效；并补充了 ZIP 防护、图片白名单及 `read_local_image_data_uri` 隔离，同时将尚未收紧的已知局限正式登记在 [ADR-0010](./0010-security-boundaries-and-image-policy.md)。
  3. **第 3 条（`llm_proxy.rs`）已由 [ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md) 与 OD-2 A 彻底替代并删除**：`llm_proxy.rs` 及 `llm_chat_stream` / `llm_cancel_stream` / `llm_test_connection` 已于 Phase 1 移除，桌面端全部模型请求与毫秒级中止（`abort` RPC + `AbortSignal`）均由 Pi Agent Sidecar 托管。

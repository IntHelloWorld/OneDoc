# ADR-0005: Block-Level Diff Review Queue & Workspace Security Boundaries

- **Status:** Accepted (Partially Superseded by [ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md) & [ADR-0010](./0010-security-boundaries-and-image-policy.md) — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-005

---

## Context

Allowing an AI Agent to mutate an open manuscript directly, execute unrestricted file deletions, or rely on browser-origin requests subject to CORS restrictions creates unacceptable risks of silent content loss, workspace path traversal, and failed model calls.

## Decision

1. **Block-level Diff review ([docDiff.ts](../../src/lib/docDiff.ts)):** When the Agent calls `replace_document` or `upsert_blocks` on a non-empty document, edits stage into a `PendingDiff` queue and render red-delete / green-insert comparison cards in `PagedPreview` so users can accept or reject hunks individually or in bulk.
2. **Workspace delete sandbox ([workspace/mod.rs](../../src-tauri/src/workspace/mod.rs)):** `delete_workspace_file` MUST call `fs::canonicalize` on both `workspace_root` and `file_path` and verify the target resides strictly inside the workspace root, preventing path-traversal deletions.
3. **LLM keys & stream cancellation (`llm_proxy.rs`):** All desktop LLM requests route through a Rust native proxy (bypassing WebView CORS restrictions) with `oneshot::Sender` cancellation via `StreamRegistry` for millisecond-level aborts.

## Consequences

- **Benefits:** Prevents accidental AI overwrites of authored text, blocks destructive out-of-workspace file deletion, and keeps desktop model streaming reliable.
- **Trade-offs:** Requires maintaining explicit Diff state synchronization and host-side request mediation.

---

## Amendments

- **2026-11 (Live Architecture & Partial Supersession):**
  1. **Block-level Diff review evolved:** Legacy tools `replace_document` and `upsert_blocks` evolved into the `.od` semantic tool suite (`od_edit` and `od_write`; see [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)), preserving `PendingDiff` visual review while adding `reconcileBlockIds` stability and collapsed `numbering_batch` previews.
  2. **Security boundaries expanded & Known Limitations codified:** `delete_workspace_file` canonicalization remains enforced alongside ZIP limits, image whitelists, and `read_local_image_data_uri` containment, while remaining out-of-scope boundaries are documented in [ADR-0010](./0010-security-boundaries-and-image-policy.md).
  3. **Item 3 (`llm_proxy.rs`) is superseded and removed:** `llm_proxy.rs` and `llm_chat_stream` / `llm_cancel_stream` / `llm_test_connection` were deleted; all desktop model execution and `abort` cancellation now live in the Pi Agent Sidecar ([ADR-0006](./0006-pi-sidecar-and-three-channel-auth.md)).

- **2026-12** The desktop no longer exposes `delete_workspace_file`. The containment requirement in item 2 still applies to any future workspace deletion command.

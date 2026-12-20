# E14-T10 · [feat] Enforce protection across writing paths

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T04` · `task/E14-T10-write-guards`

## Outcome and scope

Implement shared mutation validation for protected material and declared exceptions under the approved single-body contract. Use the document identity and current revision. Treat fixed structure, local formatting, anchored objects and positions in document order as protected while allowing normal pagination.

Cover document editing, paste, delete, replace-all, source changes, Agent writes, batch edits, diff acceptance and persistence. Validate the resulting change, including operations that move or remove boundaries. Reject mixed invalid changes atomically and preserve the original draft. Do not rely on toolbar visibility or Agent prompts.

## Acceptance

- Test an external replacement between open and autosave, Save As or recovery. Under the native write guard reject incompatible or stale destinations without changing their bytes.
- Test positive edits on either legal boundary, a permitted value change and protected content adjacent to duplicate text. Reject restyling, deleting a containing table, crossing a lock, changing bindings and accepting a stale proposal. Audit save and reload for bypasses.
- Check legacy documents and ordinary free writing for unchanged behavior. Add contract tests proving rejected Agent operations return structured errors with no mutation or unintended history.

Run `npm run verify`. Tier 0 applies to internal validation only. For any change to live editing, review or end-to-end IPC behavior, also run Tier 1 in `npm run tauri dev`. Exercise a rejected paste, batch replacement and stale Agent diff alongside allowed writes. Keep screenshots, transition frames and error logs local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — List mutation entry points in the document store, source reconciliation and Agent executors and identify where each final change is validated.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T10.

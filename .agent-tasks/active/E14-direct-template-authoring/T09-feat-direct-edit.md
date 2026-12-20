# E14-T09 · [feat] Edit the selected content on the page

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T08` · `task/E14-T09-direct-edit`

## Outcome and scope

Provide contextual actions for an insertion point, a text run, paragraph or object. Use a focused editor bound to the selected logical target. Support text changes, inserting and deleting paragraphs, inserting or replacing pictures and basic insertion, editing and removal of tables using existing validated document operations.

Preserve unrelated formatting, breaks, assets, captions and anchors. Commit one user operation per undo step. Keep local typing responsive and request a fresh page on commit. Cancel must discard pending input. Constrain actions to supported selections and the authoring draft.

## Acceptance

- Reproduce a second space hitting its neighbor and a centered picture whose caret is in the margin. A drawn symbol alone cannot authorize a write. Offer the verified owning paragraph and let the author explicitly place the caret in the focused editor.
- With repeated text and Chinese input, edit one occurrence, undo and redo, then insert enough earlier content to move the target to another page. Reject the old hit, remap and select the same logical content again.
- Test image replacement, table cell editing, object removal and undo after reflow. Persist and reopen the result, inspect actual Word output and confirm safety diagnostics for unsupported objects.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace the inline editor, table grid operations and asset history through a single isolated draft edit.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T09.

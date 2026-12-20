# E12-T08 · [feat] Keep editing, source reconciliation and history inside the chosen span

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T07` · `task/E12-T08-edit-transactions`

## Outcome and scope

Route editor transactions through the ownership validator. Resolve insertions in `documentSlice.ts` and `templateEditService.ts` against the intended owner, including empty starts and both sides of a fixed range. Check paste, cut, deletion, move, replace-all, snippets, asynchronous media insertion, declared field values and source round trips. Validate intent before normalization and the final result before publication.

Update history and asset retention in the [Store](../../../docs/architecture/FRONTEND_AND_STATE.md). Keep typing coalescence local to one owner. Restore document, fields, selection and asset reachability together. Preserve identity while invalidating obsolete edit tokens after undo and redo.

## Acceptance

- Edit both sides within the normal coalescing window. One undo reverts only the second side. Redo, reopen and recover without shifting the caret into a protected paragraph or losing an image still referenced by history.
- Accept within-span reorder, valid source changes and new independent copies. Reject a cross-lock move, edit spanning a lock, mixed replacement, protected style change, field rebinding or delayed paste after a switch. Include identical text around the lock.
- For each failure compare content, selection, dirty state, revisions, undo/redo, pending review, persisted bytes and asset inventory. Verify errors explain the boundary and allow correction of invalid source without committing it.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Inventory every Store insertion and document replacement path, including defaults that currently insert before the suffix. Start with a rapid two-side undo test.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T08.

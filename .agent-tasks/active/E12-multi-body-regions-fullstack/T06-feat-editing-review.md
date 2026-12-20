# E12-T06 · [feat] Validate edits, undo and proposed changes against the same writing boundaries

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T05` · `task/E12-T06-editing-review`

## Outcome and scope

Route editing and review through the T02 ownership validator. Resolve insertions in `documentSlice.ts` and `templateEditService.ts` against the intended owner, including empty starts and both sides of a lock. Cover paste, cut, deletion, move, replace-all, snippets, asynchronous media insertion, declared fields and source round trips. Validate intent before normalization and the final result before publication.

Keep typing coalescence local to one owner. Restore the document, fields, selection and asset reachability together. Preserve identity while invalidating obsolete edit tokens after undo and redo.

In `docDiff.ts` and `diffSlice.ts`, bind each proposal to the trusted document, snapshot, ownership and revision. Distinguish the committed base from a pending proposal. Check blocks, title and fields together. Revalidate both the selected result and the remaining proposal before publishing either. Never infer a target from the nearest matching paragraph.

Document history and review in [Frontend and State](../../../docs/architecture/FRONTEND_AND_STATE.md). Exercise the review UI with synthetic proposals via `applyAgentProposal`. T10 covers live Agent execution.

## Acceptance

### Editing and history

- Edit both sides within the normal coalescing window. One undo reverts only the second side. Redo, reopen and recover without shifting the caret into a protected paragraph or losing an image still referenced by history.
- Accept within-span reorder, valid source changes and new independent copies. Reject a cross-lock move, edit spanning a lock, mixed replacement, protected style change, field rebinding or delayed paste after a switch. Include identical text around the lock.
- For each failure compare content, selection, dirty state, revisions, undo/redo, pending review, persisted bytes and asset inventory. Verify errors explain the boundary and allow correction of invalid source without committing it.

### Reviewing changes

- Propose distinct legal changes to duplicate paragraphs on opposite sides. Accept one, reject the other, undo and reopen. Repeat with accept-all, reject-all, a linked field and a second proposal built on the first.
- Attempt a cross-lock replacement, a split that breaks a linked operation and a stale accept after undo to equal text, disk replacement, reflow with a changed revision or file switch. Refuse the entire invalid action with no change to the remaining review, selection, history or assets.
- Exercise the review controls and verify the displayed destination agrees with the applied block. Preserve ordinary unprotected review behavior.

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

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T08.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T09.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T06 in the revised plan.

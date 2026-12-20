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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T19:04:31+08:00`
- **Branch / Base SHA / Worktree** — `main` / `8398dd5` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `8398dd5`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Replay confirmed actions against a native session baseline. Restore the logical target on automatic remap only. Text input stays local. New and replacement PNG or JPEG files must pass bounded decode in the picker and replay.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T09.
- `2026-12-20` — Landed `8398dd5 [feat] edit selected template content against fresh Word pages`. The branch and main passed all gates. Desktop checks withheld authority for a second consecutive space and the margin of a centered picture. IME input changed only the second duplicate, survived undo and redo and retained its logical ID after reflow to page two. Confirmed picture replacement, insertion, single-cell edits, object deletion and undo, reset, save and reopen. Word geometry and the resulting media bytes matched. Damaged and unsupported inputs failed explicitly. Local evidence under `.agent-acceptance/2026-12-20-E14-T09/head/` includes 34 lossless screenshots and 1,027 transition frames, with no unexpected errors.

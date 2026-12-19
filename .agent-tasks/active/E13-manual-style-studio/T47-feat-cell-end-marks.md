# E13-T47 · [feat] Style the final paragraph mark independently in editable cells

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T46` · Unblocks `E13-T11`

## Outcome and scope

Support an optional `endMarkBold` flag in table cell styles, including explicit false for inheritance resets. A final paragraph mark may have a different weight from the visible text in a cell.

## Acceptance

Exercise inheritance, strict validation, absence, explicit false and multiple paragraphs. Keep ordinary runs editable and unchanged. Verify with a fresh Word export and unmasked comparison.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T47/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / table cell marks`
- **Claimed At** — `2026-12-19T20:12:09+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t47-cell-end-marks` / `0bc0d41` / isolated grid worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the difference with an independent example.
- **Decisions** — Keep the full page acceptance unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.

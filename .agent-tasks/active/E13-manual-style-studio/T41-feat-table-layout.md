# E13-T41 · [feat] Retain explicit table dimensions and cell styling

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T40` · Unblocks `E13-T11`

## Outcome and scope

Add optional total width, row height and rule, cell margins, borders and shading for authored tables. Preserve the distinction between paragraph and cell fills. Keep existing weighted columns when absolute metrics are absent. Inspect the spacing after every table without changing body emission order.

## Acceptance

Test a narrow table, styled merged cells, blank cells, explicit zero and inherited values. Verify the original grid, last cell edge, row baselines and following paragraphs in Word. Recheck adjacent tables, undo and redline mapping.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T41/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / table layout`
- **Claimed At** — `2026-12-19T18:48:19+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t41-table-layout` / `479e160` / isolated grid worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the T11 observation with a portable example.
- **Decisions** — Preserve the full original comparison and the separate changed-document check.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.

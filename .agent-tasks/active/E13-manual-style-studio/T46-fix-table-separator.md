# E13-T46 · [fix] Avoid extra line height after a compact table

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T45` · Unblocks `E13-T11`

## Outcome and scope

After an explicitly compact grid the existing one-twip separator can move later lines in Word. Preserve body and redline ordering, the original row sizes, separation between adjacent tables and existing default layouts. Confirm the cause in Word before choosing the change.

## Acceptance

Verify the last table row and the following baselines, two adjacent tables, a final table and tracked changes with a synthetic document. Recheck the report after restoring per-run italics in the editable table.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T46/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / compact table separator`
- **Claimed At** — `2026-12-19T19:58:03+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t46-table-separator` / `8e1ec97` / isolated grid worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the difference with an independent example.
- **Decisions** — Keep the full page acceptance unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.

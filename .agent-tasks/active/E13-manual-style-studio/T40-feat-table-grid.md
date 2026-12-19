# E13-T40 · [feat] Represent merged and offset cells on an editable grid

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

Two body tables contain vertical merges. A third uses double-width spans on a staggered grid. Model start and continuation cells, horizontal spans, leading and trailing omissions and cell paragraphs. Use structured editable values with bounded validation and preserve the existing simple table path.

## Acceptance

Test vertical chains, offset rows, invalid overlaps, missing starts, multiple paragraphs, edits and reopen. Check the original physical cell count and all text in Word. Keep fixed native tables independent and preserve the ledger and redline order.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T40/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / editable table grid`
- **Claimed At** — `2026-12-19T18:10:16+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t40-table-grid` / `ea7952f` / isolated grid worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the T11 observation with a portable example.
- **Decisions** — Preserve the full original comparison and the separate changed-document check.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.

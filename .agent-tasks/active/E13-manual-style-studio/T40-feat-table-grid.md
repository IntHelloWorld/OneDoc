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
- **Branch / Base SHA / Worktree** — `main` / `479e160` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` passed on the reviewed task tip and main. Four clean desktop traces. Independent structure and Word checks passed for the grid.
- **Blocker** — None.
- **Next First Action** — T41 handles absolute dimensions, row and cell styling and paragraph spacing. T44 and T45 address text layout.
- **Decisions** — Keep origins editable. Reject invalid continuations and lossy tracked changes. The full technical report remains blocked.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `479e160 [fix] reject lossy grid replacements and empty grid input`. `c35ce54 [feat] preserve editable merged and offset table cells in Word` introduced the grid. Three tables retained 139 physical cells, 144 paragraphs, all text, vertical chains and offsets after undo, save and reload. The letter matched all pages. The report still differs from page 7.

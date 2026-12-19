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
- **Branch / Base SHA / Worktree** — `main` / `ff6356d` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` passed on task and main. Twelve clean desktop traces, detached authoring, undo, reload, all three grids, seven fixed tables and the letter control checked.
- **Blocker** — None.
- **Next First Action** — Continue T45 and T42. Check baselines again after assigning paragraph layouts and direct run fonts.
- **Decisions** — Explicit absolute columns preserve narrow widths. Keep the separator ledger slot for tracked export. Treat Word as authoritative for exact row heights.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `ff6356d [feat] define reusable Word table layouts with absolute column widths`. Source and detached Word exports now have 14 pages with the same footers. The widths, heights, row masks, margins, fills and all 24 rule endpoints agree horizontally. All 15 rules in the second table align vertically. The first table is 7 pixels low and the last 36–41 pixels high. The paragraph following the middle table sits 0.12 pt low. T11 remains blocked with 1,052,308 differing pixels from page 7.

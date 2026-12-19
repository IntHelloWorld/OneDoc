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
- **Branch / Base SHA / Worktree** — `main` / `0bc0d41` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main, a 10-page Word probe, desktop export and Word comparisons.
- **Blocker** — None.
- **Next First Action** — Continue T43 and T47.
- **Decisions** — Preserve the paragraph ledger, ordinary table separators and adjacent-table spacing.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.
- `2026-12-19` — `0bc0d41 [fix] remove compact table separator height before body text`. Word text and grid geometry on page 8 now agree. A single pixel remains at a bold cell mark. The letter control still matches.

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
- **Branch / Base SHA / Worktree** — `main` / `a252deb` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main, real Studio authoring and Word.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — Only the final cell mark changes weight. Leave visible runs unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.
- `2026-12-19` — `a252deb [feat] control final cell mark weight without changing table text`. Explicit cell weight removed the last mark difference in the report. The desktop control, export and reuse checks passed.

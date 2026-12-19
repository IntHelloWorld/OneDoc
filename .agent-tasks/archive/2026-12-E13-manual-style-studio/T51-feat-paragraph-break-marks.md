# E13-T51 · [feat] Retain independent paragraph mark weights and named page break layouts

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T47` · Unblocks `E13-T12`

## Outcome and scope

Word uses the paragraph mark for spacing even when it has a different weight from the last visible run. Let authors choose that weight independently. Allow a standalone page break to select a named paragraph layout, including the mark and break run properties. Preserve the one-block emission order and reject tracked edits that cannot carry this change.

## Acceptance

Test inheritance, explicit false, invalid and dangling references, editor selection, history, persistence, compilation and redline output. Verify the controls on the desktop, run `npm run verify`, update the owning specifications and retain local evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T51/`. Repeat the long document checks before closing T12.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / paragraph marks`
- **Claimed At** — `2026-12-19T20:56:00+08:00`
- **Branch / Base SHA / Worktree** — `main` / `5b99cdd` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — Control paragraph mark weight independently. Require ordinary DOCX export for changes to styled breaks.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.
- `2026-12-19` — `5b99cdd [feat] style paragraph marks and standalone page breaks independently`. Independent review and verification passed.

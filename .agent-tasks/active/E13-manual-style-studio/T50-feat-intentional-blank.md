# E13-T50 · [feat] Let authors leave a fixed field intentionally blank

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T11` · Unblocks `E13-T12`

## Outcome and scope

The clear action in a document restores the template token. Support deliberate blank output with the existing empty ODXML value. Do not suppress required field notices.

## Acceptance

Test the form, undo, persistence and warning, then enter a value, clear, export an actual blank and fill another document from the clean master.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T50/`. Repeat the affected authoring and Word checks before closing T12.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / long documents 50`
- **Claimed At** — `2026-12-19T20:39:54+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t50-intentional-blank` / `bde32b4` / isolated task worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the difference with an independent example.
- **Decisions** — Keep the full page acceptance unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.

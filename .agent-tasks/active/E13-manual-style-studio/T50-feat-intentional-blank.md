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
- **Branch / Base SHA / Worktree** — `main` / `bef94dd` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — An explicit empty value leaves the output blank. Clearing a normal value restores the template token.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.
- `2026-12-19` — `bef94dd [feat] distinguish intentional blank fields from template defaults`. Independent review and verification passed.

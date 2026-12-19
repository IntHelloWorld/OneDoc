# E13-T49 · [fix] Retain solid Word page backgrounds in native templates

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T11` · Unblocks `E13-T12`

## Outcome and scope

Preserve an explicitly authored solid RGB background through extraction, saved templates, reopening and native compilation. Keep the representation closed to arbitrary XML and media.

## Acceptance

Check normal and redline output, absence, invalid inputs, body order and the actual Word render.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T49/`. Repeat the affected authoring and Word checks before closing T12.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / long documents 49`
- **Claimed At** — `2026-12-19T20:39:54+08:00`
- **Branch / Base SHA / Worktree** — `main` / `b8e197d` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — Keep only validated solid RGB values. Omit active background content and relations.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.
- `2026-12-19` — `b8e197d [fix] preserve validated solid page colors in Word templates`. Independent review and verification passed.

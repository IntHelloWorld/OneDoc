# E13-T48 · [fix] Preserve inherited stories and numbering inside a bounded native section

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T11` · Unblocks `E13-T12`

## Outcome and scope

A manually selected complete section between retained boundaries can inherit all six stories and continue page numbering. Preserve those properties. Keep isolation rules for genuine new boundaries, automatic slots, cover sections and stale metadata.

## Acceptance

Reproduce on a synthetic template after saving and reopening. Test explicit overrides, neighboring fixed sections, negative boundary cases and unchanged body ledger.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T48/`. Repeat the affected authoring and Word checks before closing T12.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / long documents 48`
- **Claimed At** — `2026-12-19T20:39:54+08:00`
- **Branch / Base SHA / Worktree** — `main` / `3aff319` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — Keep inherited numbering and linked stories between retained native section breaks.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.
- `2026-12-19` — `3aff319 [fix] retain numbering and linked stories between native section breaks`. Independent review and verification passed.

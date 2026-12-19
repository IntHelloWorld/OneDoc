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
- **Branch / Base SHA / Worktree** — `task/e13-t48-linked-sections` / `bde32b4` / isolated task worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the difference with an independent example.
- **Decisions** — Keep the full page acceptance unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the long document investigation.

# E05-T07 · [feat] Resolve supported native table styles during direct authoring

[E05](./EPIC.md) · Depends on `E05-T05` · `task/E05-T07-table-style`

## Outcome and scope

The five-page original stops at the table style on child 10. Resolve the unconditional base chain and apply per-table and row overrides with the correct precedence. Preserve effective borders, indentation, cell margins and placement. Keep unsupported conditional changes and unrepresentable cell formatting explicit.

## Acceptance

Exercise inherited values, direct overrides, missing and cyclic styles, malformed data and unsupported combinations. Compare a representative detached table against Word and repeat the retained input preflight.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Unclaimed
- **Claimed At** — Pending
- **Branch / Base SHA / Worktree** — Pending
- **Modified / Uncommitted** — None
- **Last Green Command** — Pending
- **Blocker** — None
- **Next First Action** — Reproduce the gap with a synthetic DOCX and check the retained case.
- **Decisions** — Preserve all legacy golden fixtures and reject unsupported combinations explicitly.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.

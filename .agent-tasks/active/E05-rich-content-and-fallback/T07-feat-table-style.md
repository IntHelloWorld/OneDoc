# E05-T07 · [feat] Resolve supported native table styles during direct authoring

[E05](./EPIC.md) · Depends on `E05-T05` · `task/E05-T07-table-style`

## Outcome and scope

The five-page original stops at the table style on child 10. Resolve the unconditional base chain and apply per-table and row overrides with the correct precedence. Preserve effective borders, indentation, cell margins and placement. Keep unsupported conditional changes and unrepresentable cell formatting explicit.

## Acceptance

Exercise inherited values, direct overrides, missing and cyclic styles, malformed data and unsupported combinations. Compare a representative detached table against Word and repeat the retained input preflight.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T11:28:57+08:00
- **Branch / Base SHA / Worktree** — `main` / `a741315` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `a741315`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Resolve the supported unconditional style chain and direct row placement. Retain explicit rejection of unsupported conditional formatting and lossy projections.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `a741315 [feat] Resolve native table styles and preserve row placement in direct drafts`. Tier 1 tablesB exercised the six-row styled table and restored a detached master. The first retained document matched all three pages exactly across paired Word renders. The second advanced from child 10 to the dynamic field at child 19. An explicit-spacing synthetic table still differed by two pixels, while implicit defaults in the minimal ZIP caused row drift. Neither counts as an exact match. A separate isolated table exposed adjacent equivalent spans merging on canonical readback. Evidence stays in `.agent-acceptance/2026-12-27-E05-T07/`.

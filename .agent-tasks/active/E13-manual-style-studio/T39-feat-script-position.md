# E13-T39 · [feat] Allow superscript text in body runs

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

An editable paragraph has three superscript fragments. Support explicit raised text as an inline property with normal text on both sides. Reuse E05 P2 only to the extent needed here. Keep equations separate and preserve existing plain runs.

## Acceptance

Round-trip adjacent and separated fragments across TypeScript, Rust and ODXML. Exercise changes and removal in a real document and check Word baselines. Reject invalid combinations and cover undo.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T39/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / superscript`
- **Claimed At** — `2026-12-19T18:10:16+08:00`
- **Branch / Base SHA / Worktree** — `main` / `f75750a` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` passed on the branch and main, including 666 frontend tests. Review and desktop export passed.
- **Blocker** — None.
- **Next First Action** — Continue T40. Track local font choices and line spacing separately in T44 and T45.
- **Decisions** — Keep raised text distinct from an equation and plain text files literal. Reject lossy tracked changes.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `f75750a [feat] keep superscript text editable across Word and OneDoc`. Three editable digits survived removal, undo, save and reload. Each rises 3.48 pt in both Word renders. The letter matched. Full report placement remains open.

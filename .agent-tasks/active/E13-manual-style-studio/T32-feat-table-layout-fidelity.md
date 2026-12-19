# E13-T32 · [feat] Represent fixed grids and paragraph layout in editable table cells

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T29` · Unblocks `E13-T10`

## Outcome and scope

Even with the verified 2 to 5 weights, the grid expands from 1,800 and 4,500 twips to 2,495 and 6,237. The body uses 16 cell paragraphs instead of 17, different vertical alignment, padding and shading. The last row moves down by 69.60 pt. Support a bounded, author-controlled fixed grid and cell paragraph formatting in the existing table path. Preserve text and color runs, cell boundaries and header semantics.

## Acceptance

Test a fixed-width and a proportional table, top alignment, zero vertical padding, horizontal margins, header behavior, normal and multiple paragraphs per cell, and grid lines. Verify save, reopen, editing and reflow under Word. Measure the first and last row and following paragraph. Reject impossible dimensions or invalid cell structures.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T32/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the specific T10 observation on a minimal example.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.

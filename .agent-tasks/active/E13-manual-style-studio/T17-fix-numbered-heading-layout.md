# E13-T17 · [fix] Preserve native numbered heading geometry

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

Four numbered heading bands moved while ordinary prose and the unnumbered heading matched. Avoid flattening native list or hanging indents to zero when no indent edit was requested. Respect explicit changes. Check different paragraph spacing on two instances at the same level, recording any controls still missing.

## Acceptance

Exercise native numbering at three levels, unnumbered headings, explicit zero and same-level differences. Compare labels, text baselines and the complete pages in Word. Split any new editing capability that is still required.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T17/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:48:59+08:00`
- **Branch / Base SHA / Worktree** — `main` / `9c1db62` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Native desktop exports and three Word comparisons. Both controls stayed exact.
- **Blocker** — None.
- **Next First Action** — Track the two residual geometry differences in T25 and continue linked contents in T16.
- **Decisions** — Native lists inherit default hanging indents. Keep intentional zero when changing from a positive value, and honor explicit per-heading opt-outs. A zero baseline with no net edit inherits the list.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `9c1db62 [fix] preserve native numbered heading indents until explicitly reset`. The first H1 and H3 bands now match. Page five improved from 12,552 differing pixels to 3,454. H2 label x differs by 0.12 pt and the second H1 baseline by 1.32 pt. See `.agent-acceptance/2026-12-19-E13-T17/`.

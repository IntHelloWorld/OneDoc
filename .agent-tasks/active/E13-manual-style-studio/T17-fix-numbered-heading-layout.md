# E13-T17 · [fix] Preserve native numbered heading geometry

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

Four numbered heading bands moved while ordinary prose and the unnumbered heading matched. Avoid flattening native list or hanging indents to zero when no indent edit was requested. Respect explicit changes. Check different paragraph spacing on two instances at the same level, recording any controls still missing.

## Acceptance

Exercise native numbering at three levels, unnumbered headings, explicit zero and same-level differences. Compare labels, text baselines and the complete pages in Word. Split any new editing capability that is still required.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T17/`.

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

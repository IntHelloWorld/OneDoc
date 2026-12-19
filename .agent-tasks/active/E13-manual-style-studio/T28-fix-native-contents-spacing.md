# E13-T28 · [fix] Match rebuilt contents geometry to the native Word refresh

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T26` · Unblocks `E13-T10`

## Outcome and scope

The refreshed reference and exported document have the same live heading list. The first contents baseline on page five is about 2.5 points too high in the export. Inspect which paragraph and run settings Word derives on refresh, including tab stops and leader alignment. Keep the independent section transition, labels, field codes and links intact. Avoid any case-specific coordinates or heading names.

## Acceptance

Verify native refreshed layouts and unchanged short contents with synthetic tests. Measure the first displaced baseline and each row on both contents pages in Word. Isolate unavoidable changes to live page values until body pagination agrees. Recheck every link after the body changes.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T28/`.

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

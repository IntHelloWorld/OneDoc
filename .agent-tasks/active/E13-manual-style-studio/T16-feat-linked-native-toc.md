# E13-T16 · [feat] Rebuild linked native contents across retained and editable headings

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

Include retained outline entries alongside editable headings. Preserve the native title, level styles, leaders and tab stops. Regenerate collision-free bookmarks, internal links and page references from live targets. Preserve strict boundary checks until every retained reference has a proven new target. Never restore deleted text or stale cached rows.

## Acceptance

Test repeated heading labels, target removal, changed titles and depths, page references, adding a new heading and safe handling of unresolved cross-boundary links. Check link destinations and full page layout in Word.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T16/`.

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

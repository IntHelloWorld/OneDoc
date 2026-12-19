# E13-T16 · [feat] Rebuild linked native contents across retained and editable headings

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

Include retained outline entries alongside editable headings. Preserve the native title, level styles, leaders and tab stops. Regenerate collision-free bookmarks, internal links and page references from live targets. Preserve strict boundary checks until every retained reference has a proven new target. Never restore deleted text or stale cached rows.

## Acceptance

Test repeated heading labels, target removal, changed titles and depths, page references, adding a new heading and safe handling of unresolved cross-boundary links. Check link destinations and full page layout in Word.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T16/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:53:07+08:00`
- **Branch / Base SHA / Worktree** — `main` / `5e0ced2` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Four real desktop sessions, Word link and page checks and full-page comparisons on three cases.
- **Blocker** — None.
- **Next First Action** — Rebuild the illustrated case through T26. Apply T25 to the last two heading bands.
- **Decisions** — Regenerate supported single-control contents from live fixed and editable headings. Validate styles and resolve native list numbers. Keep cross-boundary and hidden-text checks. Handle the illustrated multi-paragraph field separately.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `5e0ced2 [feat] rebuild linked Word contents from retained and editable headings`. The entire contents page and first three pages are exact. Added a heading and moved it after 46 new paragraphs. The printed reference changed from 4 to 5, matching its new target in Word. Both controls remained exact. See `.agent-acceptance/2026-12-19-E13-T16/`.

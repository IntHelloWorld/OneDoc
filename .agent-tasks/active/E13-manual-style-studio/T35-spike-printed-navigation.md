# E13-T35 · [spike] Resolve the screen and print page discrepancy in the extended document

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T30`, `E13-T31` · Unblocks `E13-T10`

## Outcome and scope

The original-length replay has 43 correct targets and visible page numbers. In the longer version Word reports 21 pages in the object model but prints 22. The heading for entry 27 immediately precedes a hard break. All 45 saved caches match the printed targets, yet Word displays 19 page numbers one lower than the corresponding printed footer. Identical saved documents reproduce this on the revision before the contents geometry fix. Isolate the cause after the outline and spacing repairs. Do not force a cached page value, change the reference, or suppress live fields.

## Acceptance

Compare Word field results, object-model pages, printed labels, actual clickable destinations and destination footers for both lengths. Include a minimal adjacent heading and break pair with and without keep-next. Retain the before and after evidence. Require 43 of 43 and 45 of 45 visible numbers and links. Split any surviving product defect before closing.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T35/`.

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

# E13-T42 · [feat] Keep picture extents, cropping and floating placement

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

Two original image assets survived but their heights changed. One picture also needs cropping, monochrome treatment, placement and wrapping. Represent explicit size, crop and anchor settings in the editable body. Keep implicit sizing for existing images and honor the image policy.

## Acceptance

Test distorted and intrinsic aspect ratios, invalid extents, explicit crop, overlap and top-and-bottom wrapping. Confirm anchored graphics move with their paragraphs after repagination. Verify both images and their following baselines in Word.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T42/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / picture layout`
- **Claimed At** — `2026-12-19T19:17:17+08:00`
- **Branch / Base SHA / Worktree** — `main` / `8e1ec97` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on the independently reviewed branch and on main. Tier 1 detached reuse and Word placement checks.
- **Blocker** — None.
- **Next First Action** — Continue T43 and T46. Repeat T11 and verify the image scaling against the complete content.
- **Decisions** — Keep exact authored extents, offsets, filters, host text and editable placement. T11 still differs on pages 8 to 11. The second image has a 0.1 pt Word scaling difference to reassess after T43.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `8e1ec97 [fix] preserve legacy Word picture scaling and reserve shape identifiers`. Two images moved from pages 9 and 10 to 11 and 12 with unchanged transforms and following baselines. The letter control remained pixel-identical.

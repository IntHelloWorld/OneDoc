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
- **Branch / Base SHA / Worktree** — `task/e13-t42-picture-layout` / `ff6356d` / isolated grid worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the T11 observation with a portable example.
- **Decisions** — Preserve the full original comparison and the separate changed-document check.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.

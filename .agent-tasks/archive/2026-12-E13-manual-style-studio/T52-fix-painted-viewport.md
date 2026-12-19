# E13-T52 · [fix] Keep the current PDF visible until the restored viewport has painted

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T12` · Unblocks `E13-T13`

## Outcome and scope

A long document in split view can flash while a background replacement restores the active scroll position. The first rendered page may be far from the restored viewport. Wait for its visible pages before exposing the replacement. Keep the existing preview on failure, handle superseded loads safely and release the previous viewer only after the display has switched.

## Acceptance

Add automated tests for a delayed offscreen page, stale events, failure and successful swaps. Check the double buffer on a live scrolled edit using both frame inspection and a visible page probe. Verify `npm run verify` and the owning architecture note. Repeat the final delivery and desktop gate in T13.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / PDF preview`
- **Claimed At** — `2026-12-19T22:00:21+08:00`
- **Branch / Base SHA / Worktree** — `main` / `9938090` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — None.
- **Next First Action** — Repeat as part of T13.
- **Decisions** — Wait for a complete visible viewport, keep background pagination working and drop events from retired PDF viewers.

## 进度日志（追加写）

- `2026-12-19` — Split from T13 after independent review of the recorded frames.
- `2026-12-19` — `9938090 [fix] keep the current PDF visible until the restored viewport has painted`. Independent review and verification passed.
- `2026-12-19` — Tier 1 passed on the committed build. All 2,004 animation samples had painted content across the scrolled refresh. Independent inspection found continuous PDF content and no editor shift across 1,250 captured frames. Background layout, hidden panes, cancellation and early page initialization are covered by regressions.

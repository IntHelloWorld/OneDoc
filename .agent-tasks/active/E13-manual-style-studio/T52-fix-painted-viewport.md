# E13-T52 · [fix] Keep the current PDF visible until the restored viewport has painted

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T12` · Unblocks `E13-T13`

## Outcome and scope

A long document in split view can flash while a background replacement restores the active scroll position. The first rendered page may be far from the restored viewport. Wait for its visible pages before exposing the replacement. Keep the existing preview on failure, handle superseded loads safely and release the previous viewer only after the display has switched.

## Acceptance

Add automated tests for a delayed offscreen page, stale events, failure and successful swaps. Check the double buffer on a live scrolled edit using both frame inspection and a visible page probe. Verify `npm run verify` and the owning architecture note. Repeat the final delivery and desktop gate in T13.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / PDF preview`
- **Claimed At** — `2026-12-19T22:00:21+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t52-painted-viewport` / `4fa2b4a` / isolated task worktree
- **Modified / Uncommitted** — Investigation in progress.
- **Last Green Command** — `npm run verify` on `4fa2b4a`.
- **Blocker** — None.
- **Next First Action** — Verify readiness at the restored location before publishing the standby viewer.
- **Decisions** — Diagnose the same-document refresh separately from first paint and explicit page navigation.

## 进度日志（追加写）

- `2026-12-19` — Split from T13 after independent review of the recorded frames.

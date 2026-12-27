# E14-T39 · [fix] Distinguish a loading template library from an empty one

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T38` · `task/E14-T39-library-loading`

## Outcome and scope

A cold desktop start with the four published masters showed zero local templates and an empty message for about 17 seconds before the entries appeared. A user trying to reopen a saved template needs to know that OneDoc is still reading the library. Use the existing initial load state in the Studio library manager. Keep this small. Leave performance, storage and IPC unchanged.

## Acceptance

- During the initial read, show a visible, accessible loading message without a false count or empty result. After completion, show the actual entries or the appropriate empty or filtered state. Keep search, close, built-ins and ordinary library operations usable. Preserve existing error reporting.
- Add a focused component regression including a delayed list, successful population and a genuinely empty result. Synchronize the frontend reference. Verify targeted checks, a fresh clean full gate, independent review and Tier 1 in a disposable desktop profile. Open the manager immediately on startup and wait without reopening the dialog. Recheck the four template identities. Leave private files outside Git.
- T24 repeats the desktop release checks on the integrated revision.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T03:23:06+08:00
- **Branch / Base SHA / Worktree** — main / 12ecab4 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 12ecab4, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Correct initial feedback only. Keep timing outside the MVP gate.

## 进度日志（追加写）

- `2026-12-28` — Reproduced the misleading empty state during T24 on c338f82. All four masters were intact.
- `2026-12-28` — Landed `12ecab4 [fix] Show initial library loading in Template Studio`. The Studio library shows loading feedback until the first read finishes. A cold start and an in-progress search both populated in the same manager, with all four templates and their authoring data unchanged. See the private results in `.agent-acceptance/2026-12-28-E14-T39/`.

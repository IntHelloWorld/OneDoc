# E14-T35 · [feat] Integrate the three authoring choices and rehearse all four templates

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T28`, `E14-T31` · `task/E14-T35-studio-workflow`

## Outcome and scope

Connect the existing Word canvas, selection, previews, library and creation controls into one understandable path. Make the three actions recognizable in context. The author can keep material fixed, allow a value to be filled or open a region for writing. Give visible feedback on what will change, what stays fixed and why an action is unavailable. Prefer clearer wording and fewer steps over new panels or configuration.

## Acceptance

- Exercise all four MVP cases through the visible interface. Include correcting a mistaken selection, undo and redo, cancelling a dialog and returning after a failed save. Preserve the draft and the previous library entry.
- In the report, fill a detail and edit text around a protected instruction. In the proposal, fill an existing table cell and edit two distinct sections without changing the material between them. Check the two simpler templates still work.
- Save and revise a reusable master. Create and reopen independent documents without the working source, preview and export. Require no XML, internal identifiers, measured offsets or developer actions during the user journey.
- Deliver **MVP-2** with a runnable revision and concise instructions for trying the two forms. Record friction and the smallest changes needed to finish the journey. Defer cosmetic polishing that does not affect completion.

Tier 1. Run focused checks and a fresh `npm run verify`. Exercise the affected workflow in `npm run tauri dev` with an isolated profile, screenshots, transition frames and console and IPC checks. Keep evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T23:27:21+08:00
- **Branch / Base SHA / Worktree** — main / 317c1f8 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 317c1f8, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Guide selection on the existing Word page. A single native area supports prose. Use separate writing regions to add short fields and whole existing origin cells. Keep the previous revision intact after publication errors.

## 进度日志（追加写）

- `2026-12-27` — Added the MVP-2 interaction and manual reuse milestone for the four-document scope.
- `2026-12-28` — Landed `317c1f8 [feat] Guide Word template authors through writing, field and fixed selections`. Tier 1 at `.agent-acceptance/2026-12-27-E14-T35/StudioFourB/` covered the four declared inputs, correction, cancellation, undo and redo, a locked publication, retry, revision, independent creation, reopening and export. All 58 starting pages matched Word exports at 144 dpi. Report and proposal writes changed only the intended hosts and two paragraphs apiece. The post-export minimized development window had a close error and its remaining host required a scoped stop. Retain this for a specific close retest before archival. The clean `PortableFour/` session imported all four packages without the inputs, reproduced the report, reopened and exited normally. The report discovery pilot exceeded the local model context before any proposed change. Resolve it before the full live Agent exercise.

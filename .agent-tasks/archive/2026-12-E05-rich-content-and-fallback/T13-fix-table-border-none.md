# E05-T13 · [fix] Preserve distinct Word table border suppression values

[E05](./EPIC.md) · Depends on `E05-T07`, `E05-T12` · `task/E05-T13-table-border-none`

## Outcome and scope

The second retained table and an independent synthetic table differed by one and two pixels at a rule endpoint. Word rendered them exactly when the original `w:val="none"` values were restored in diagnostic copies. Preserve that choice independently from `nil` through import, layout validation, authoring and export. Maintain the established meaning of existing zero sizes. Reject inconsistent combinations.

## Acceptance

Exercise table and cell edges, inheritance and overrides, legacy values and invalid input. Repeat the two fresh paired Word comparisons using actual independent exports with no post-processing. Require zero changed pixels in both, including the border endpoints. Retain strict evidence for all originals.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T12:32:00+08:00
- **Branch / Base SHA / Worktree** — `main` / `ed6ec0e` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `ed6ec0e`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — A zero width still emits nil by default. Preserve an explicit none independently and reject inconsistent or malformed suppressions. Changing to a positive width removes the setting.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `ed6ec0e [fix] Preserve distinct Word border suppression values on tables and cells`. Tier 1 edgesA toggled only the top edge from none to nil and back. The six restored suppression values were checked after independent export. Fresh stable Word renders matched all three pages of the first original, the one-page explicit-spacing synthetic and the one-page isolated table from the second original with no changed pixels. These were unmodified exports. The full second original still stops on a field. The five unsupported originals produced no template. One Sidecar test hung in the first full run. A new full run passed unchanged. Evidence is local under `.agent-acceptance/2026-12-27-E05-T13/`.
- `2026-12-28` — E05 Tier 2 passed for T01 through T13. Independent review confirmed the landed revisions and the shared 12-step desktop walkthrough on `919ec95`. Only task records changed through `c6f8417`, whose full verification receipt and documentation checks passed again. The archive audit checked all thirteen scoped exports. After a startup timeout, the same WebView2 session loaded and completed a fresh six-row table round trip. The saved master reopened without its source path, created a writing file and exported all six `none` values. Word and WPS each matched their reference with zero changed pixels. The successful segments recorded eight screenshots, 342 frames, 88 IPC observations and no unexpected errors. See `.agent-acceptance/2026-12-28-E05/report.md` for evidence and the shared four-document limits, including the accepted report punctuation difference. The implicit line-spacing differences, older readers' 64-layout limit and the full input with an unsupported field remain documented. P1 through P7 stay conditional. E15 retains the deferred long-document work.

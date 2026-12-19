# E13-T37 · [fix] Keep authored header text visible without a table fill

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

On the detached report, selecting a grid and no header fill emitted white text in all 19 header cells. Use the table header typography when no header shading is painted. Apply the contrast color only to actual header fills. Preserve explicit run colors, three-line tables and mapped native styles.

## Acceptance

Exercise grid and zebra headers with filled and absent backgrounds, explicit run colors, three-line mode and native styles in portable compiler tests. Compare the unaltered diagnostic document in Word before and after the change. Verify fixed forms and the letter control. This change alone cannot close T11.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T37/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 table header`
- **Claimed At** — `2026-12-19T15:39:35+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t37-table-header-ink` / `511df55` / fast-forwarded into local `main`
- **Modified / Uncommitted** — None. `7b767eb` and its local task branch are retained until publication.
- **Last Green Command** — `npm run verify` on the landed tree. Independent review, the detached desktop exports, both Word controls and the three-page letter passed.
- **Blocker** — Publication only. SSH timed out while pushing an earlier task record. The local commit and subsequent handoff are pending.
- **Next First Action** — When the transport is available, fetch and confirm fast-forward ancestry. Verify the current main revision, push, remove the merged task branch and record completion.
- **Decisions** — Use the header typography without a fill. Honor explicit colors and native style mappings. T11 remains blocked on the complete original comparison.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — The regression failed before the fix. After `7b767eb` the no-fill case uses the authored color in all 19 header cells. Only header rows on pages 7–9 changed. The filled control matched all 15 previous pages. The reopened files showed small picture dimension rounding with no raster effect. The letter still matched the original on all three pages.

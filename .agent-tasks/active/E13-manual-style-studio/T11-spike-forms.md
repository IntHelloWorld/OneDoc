# E13-T11 · [spike] Validate the technical report and its forms through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10`, `E13-T37`, `E13-T38`, `E13-T39`, `E13-T40`, `E13-T41`, `E13-T42`, `E13-T43`, `E13-T44`, `E13-T45`, `E13-T46`, `E13-T47` · Non-PR investigation

## Outcome and scope

Time-box the technical report to one working day. Recreate the report using the local recipe. Confirm which sections are writable, where fields belong in the fixed forms and which tables need to remain native. Distinguish fidelity of a preserved native table from support for writing a new table in the body.

Inspect merged and shaded cells, grid widths, padding, row heights, line positions, continuous section breaks, anchored graphics and visible vector content. Check whole-table boundaries and the same field in a repeated or ambiguous context. Compare both ordinary and locked regions.

## Checks

Compare selected source cells and actual Word output. Trace a mismatch to a structural cut, field rewrite, cleanup, editable table conversion, section assembly or unsupported media. Pull in individual E05 capabilities only where the intended workflow requires them. Do not weaken sanitization or unlock protected scopes to satisfy a visual test.

## Acceptance

The report must pass the [Word and reuse checks](./EPIC.md). Change a fixed form value, verify the correct occurrence and restore the original. Check every unaffected cell and border. Grow the writable material and verify layout transitions, graphics and page numbering. Repeat the impacted earlier cases after repairs.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T11/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

**No-Go** on `ab07636`. The desktop journey used an audited template, a fresh library with the source detached and independently reopened documents. Microsoft Word `16.0.20813.20006` reproduced all 14 reference pages exactly across two renders at 144 dpi. The diagnostic export matched pages 1–6. The first visible change was mixed formatting on the first writable heading on page 7. The export had 15 pages and 2,036,947 differing pixels on the 14 comparable pages. The changed document reached 20 pages with the expected page number restart. A further new document opened with the title blank.

- Seven fixed tables retained all 77 cells, including the correct change and restoration of one of two identical title values. Fixed borders, four lines, two equation fields, five sections and three footer parts survived.
- The diagnostic re-entry preserved all 139 body cell texts. It could not express merged and staggered cells, cell paragraphs, superscripts, local heading italics or all picture layout. Two pictures retained their bytes with incorrect heights. One passive drawing was unavailable. The incomplete diagnostic cannot satisfy the original-content gate.
- A separate no-fill grid trial emitted white lettering on all 19 unshaded header cells. T37 owns this export defect. T38–T43 cover the remaining observed text, grid, styling and drawing gaps. Recheck spacing after tables and the blank header reference during the rerun.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 technical report`
- **Claimed At** — `2026-12-19T15:27:32+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a252deb` / main checkout
- **Modified / Uncommitted** — None. Run artifacts are private.
- **Last Green Command** — `npm run verify` on `a252deb` and four stable, whole-document Word comparisons.
- **Blocker** — None.
- **Next First Action** — Exercise the tender and proposal.
- **Decisions** — Keep one writable range. Use the physical display extents measured in Word for the legacy picture.

## 进度日志（追加写）

- `2026-12-18` — Added technical report acceptance with focused checks for form fields and complex tables.
- `2026-12-19` — Blocked on first technical report run. Split T37–T43.
- `2026-12-19` — T37 passed its focused checks locally. The no-fill technical diagnostic still has 15 pages against 14 and first differs on page 7. It uses different table settings from the first run. Do not attribute the entire change in pixel count to T37.
- `2026-12-19` — T38 and T39 passed focused checks. Three raised digits have the correct baseline shift. Direct font differences in punctuation and spaces and several paragraph layouts remain. Split T44 and T45.
- `2026-12-19` — T40–T42 and T44–T46 landed. The combined drawing trial preserves the 14 pages with differences on pages 8–10. Split T47 for independently weighted cell marks.
- `2026-12-19` — Go. Recreated the template in Studio and imported it without the source. The 14-page report was identical across all pages. The longer copy grew to 17 pages, changed one of two repeated titles and retained the other. Checked native forms, editable cells, boundaries, graphics, figures and numbering. The letter, academic report and course paper still matched. Private results in the T47 run.

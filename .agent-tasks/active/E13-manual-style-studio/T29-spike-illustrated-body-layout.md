# E13-T29 · [spike] Reconcile illustrated body flow with the independent reference

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T26` · Unblocks `E13-T10`

## Outcome and scope

Replay the full author-selected writing range with the original blank paragraphs and layout roles. The first semantic import collapsed 30 blank paragraphs and the resulting document was two pages longer than the independent reference. Preserve the two explicit outline levels, literal numbers, table, both figures, native equation and five manual page breaks. Diagnose font, style, spacing, breaks and formula dimensions using the earliest displaced line on each affected page.

## Acceptance

Compare both complete references through Word. Use the independently verified contents and formula reference for the decision and retain the unmodified report. Exercise a changed author, header title, heading rename and additional pages. Split further demonstrated product defects before closing.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T29/`.

## Replay and decision

**No-Go for the illustrated case on `ff3ca2e`.** The two unmodified desktop exports and the independently prepared reference are separate private artifacts. The original is untouched. The author's reference changes only the native contents results with their bookmarks and the old inline formula. The Windows gate passed. The new desktop test at both lengths supersedes the T26 diagnostic. The three passing controls still have 16 exact pages.

- **Restore and measure.** Entered all 124 blocks through supported editing, including 30 blank paragraphs, 40 headings, both PNGs, one table, one native equation and five explicit page breaks. Reopened the saved document with four independently entered field values. In a second document, changed all four fields, renamed a heading, added two headings, a page break and 47 paragraphs. The table emitted an extra paragraph. The 2,487 non-whitespace characters, including the preceding fixed heading, aligned in order. That check does not establish visual equality.
- **Original and approved comparison.** Both 18-page references are stable. The same export has 20 pages. Against the original, 2,017,826 pixels differ on comparable pages. Against the approved reference, 1,820,914 differ, down from 2,572,887 in T27. Neither total counts the two additional pages. Pages one to four match both references. The refreshed contents pages differ by 5,262 and 2,785 pixels. All 43 rows have matching positions, sizes and right edges. There are 33 different printed numbers from reflow. Two outline labels also lack direct bold, accounting for 3,208 pixels. Retain every remaining pixel, including edge differences on unchanged digits.
- **First displaced lines.** On page seven, reference child 115 is at y 453.19 pt and export child 71 at 442.15 pt. Later, reference children 156 and 178 move to export pages 10 and 12 before manual breaks. Two ordinary paragraphs with direct outline levels have become styled headings with both keep flags. The table's last row is 69.60 pt low. The figures retain bytes and widths but lose independent heights. Both move left by 11.70 pt. Equation ink remains 134 by 21 instead of 153 by 24 pixels. The first fixed page following the slot moves by two pages.
- **Reuse.** All 43 and 45 heading links resolve. Both sets of DOCX cached numbers match the actual printed destination footers. In B, Word counts 21 pages but prints 22. It shows 19 incorrect numbers, beginning at entry 27. Repeated checks and a control export of the same saved files using `d89211a` reproduce the discrepancy. The heading immediately before a manual break is the first suspect. Do not infer causation or disable fields.
- **Original follow-ups, withdrawn in T36.** T30 through T34 cover the measured outline, blank, table, figure and equation issues. T35 isolates and retests visible page numbers. T10 stays blocked. Do not accept partial pages, a shortened body or the original-only comparison.

Private reports are in `.agent-acceptance/2026-12-19-E13-T28/report.md` and `.agent-acceptance/2026-12-19-E13-T29/body-T28-word-tW3sgB.md`. The independent reference and its verification remain under `.agent-acceptance/2026-12-19-E13-T26/reference/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / Word layout investigation`
- **Claimed At** — `2026-12-19T14:12:45+08:00`
- **Branch / Base SHA / Worktree** — `main` / `ff3ca2e` / main checkout
- **Modified / Uncommitted** — None outside task records. Private evidence only.
- **Last Green Command** — `npm run verify` on `ff3ca2e`. The two Word comparisons ran and both returned different.
- **Blocker** — None. The author withdrew this case from E13 acceptance.
- **Next First Action** — Use these measurements only if a retained case independently reproduces a defect.
- **Decisions** — Preserve the historical No-Go and evidence. Retire unstarted T30 through T35 from E13.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Replayed the complete range and compared two full references. Recorded the two-page spill, outline, spacing, grid, image and equation evidence. Tracked the independent print discrepancy.
- `2026-12-19` — T36 removes this case from the active inventory. Retired T30 through T35 without recording any of them as completed work.

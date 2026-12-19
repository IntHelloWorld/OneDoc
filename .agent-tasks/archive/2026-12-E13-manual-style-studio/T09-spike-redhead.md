# E13-T09 · [spike] Validate the government letter through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T08` · Non-PR investigation

## Outcome and scope

Time-box the letter to one working day. Start with the original DOCX in Studio. Keep the masthead, rules, front table and trailing matter in native flow. Let the user set a meaningful title and body range and mark an actual fixed value. Check that the body remains writable at the intended boundaries.

Inspect the directly formatted paragraphs, including any with no named paragraph style. Compare title and body font, line rule, indents, blank paragraphs and signature alignment. Use only the exposed controls to configure the template. Record any unrepresentable property and affected page.

## Checks

Repeat the T02 recipe through T03–T08 and the normal editor. Watch the transition between fixed and editable material, the page number field and the last table. Diagnose the first discrepancy using the T01 differences and the effective properties shown in T05.

## Acceptance

The letter must pass the [full Word and reuse checks](./EPIC.md). Grow the body past a page break and then shorten it. Verify the signature and trailing table follow without artificial spacers, extra breaks or a stale field. Reopen the clean template again to confirm no authored body has leaked into it.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T09/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

**Go for E13-T10.** On landed revision `cd55a66`, Windows WebView2 and Microsoft Word 16.0.20813, the original was stable across two runs. The independent native export matched every page box and all three full pages at 144 dpi, with zero changed pixels in either comparison. No unrepresentable visible property was observed for this case.

- Authored the full title and narrative as 35 writable blocks, including blank paragraphs. Applied title, two heading levels and body settings through Studio, with one editable date in the suffix and no exclusions. Saved the audited package, closed Studio and imported only that package into a separate installation profile. Created, saved and reopened a document before entering the field and semantic content in the editor. All 52 body children matched in text. Direct formatting, line spacing, indents, rules, numbering, signatures and trailing matter passed the full-page check.
- A second document changed only the intended field occurrence. Adding 24 paragraphs moved the signature and final table to page four. Shortening to three writable blocks moved them to pages one and two respectively without artificial breaks. Reopening the original document and the template confirmed independent values and an unchanged master. All embedded template snapshots matched the installed master.
- Retain the letter as a regression check after shared repairs in E13-T10 through E13-T13. No product follow-up for the letter.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 letter acceptance`
- **Claimed At** — `2026-12-19T11:03:46+08:00`
- **Branch / Base SHA / Worktree** — `main` / `cd55a66` / main checkout
- **Modified / Uncommitted** — None. Private evidence only.
- **Last Green Command** — `npm run verify` on the clean, landed `cd55a66` tree with Studio closed. Independent Word comparison and reuse checks passed.
- **Blocker** — None.
- **Next First Action** — Run T10 on the three independent academic layouts.
- **Decisions** — Go for T10. Keep the letter as the regression case for shared changes.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T09 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved template delivery to T08 and made the letter the first end-to-end verdict.
- `2026-12-19` — Independent review confirmed three matching pages, zero differing pixels, sequential page numbers and four-page then two-page reflow. The first verify attempt overlapped the app and hit a Windows executable lock. The isolated rerun passed. Evidence in `.agent-acceptance/2026-12-19-E13-T09/`.

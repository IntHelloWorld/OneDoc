# E14-T14 · [feat] Expose page settings and live contents in context

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T13` · `task/E14-T14-page-settings`

## Outcome and scope

Bring page size, margins, headers, footers, section starts, page numbering and heading numbering into the contextual settings panel. Reuse existing validated controls, inheritance and migration rules. Keep editing scope clear between a section and the whole template.

Review stale or mismatched table-of-contents entries against the actual headings. Show changed entries, let the author inspect the result and rebuild linked contents for the selected projection. Keep generated numbering distinct from user text. Refresh layout after a committed change.

## Acceptance

- Test different first pages, inherited and explicitly empty headers, landscape sections, heading renames, inserted page breaks and numbering changes. Preserve unrelated properties and verify links, bookmarks and printed pages in Word after a detached reopen.
- Verify cancellation, one-step undo and stale render rejection. Unchanged documents must pass the original comparison, with any intentional contents changes measured on a separate changed-content path.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-26T22:19:43+08:00`
- **Branch / Base SHA / Worktree** — `main` / `b4988f0` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `b4988f0`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Use the source geometry on new imports and retain stored geometry on existing masters. Preserve untouched story variants and independent even footers. Review cached rows against the actual heading counters. Retire membership when removing a sample page break.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T14.
- `2026-12-26` — Landed `b4988f0 [feat] Preserve independent Word stories when editing direct page settings`. Includes `9bc6b57` for settings, sections, numbering and linked contents. Independent review, Windows full verification and Tier 1 passed. In two stable Word references an unchanged pre-feature master matched the detached export at 144 DPI. Cancellation and source-free reopen each matched the first print. A fresh import of the same synthetic source now uses the real margin in place of the prior preset, moving four contents tabs by 294 twips (768 changed pixels against the old import). Tested a rename, numbering, page break, landscape restart, first and empty headers, undo and redo. Word resolved four links to physical pages 2, 2, 3, 3 with labels 2, 2, IV, IV. A separate default-header edit preserved all three footer variants including a first-page field. See `.agent-acceptance/2026-12-26-E14-T14/layoutFinal/` for 17 screenshots and 1,287 frames.

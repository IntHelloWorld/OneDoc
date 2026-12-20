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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Inspect existing page/header controls and native contents review together with section-origin and heading-numbering tests.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T14.

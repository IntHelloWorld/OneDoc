# E14-T18 · [feat] Append rows from an approved data pattern

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T17` · `task/E14-T18-repeat-rows`

## Outcome and scope

Let a template author select a representative data row, identify editable cells and designate the allowed insertion point. Keep existing fixed rows, header, footer and protected columns intact. Expose a single add-row action to the writer for this pattern.

Create independent cells and bindings using approved fixed labels and formatting. Clear previous entered values. Preserve widths, height rules, borders, alignment, merged cells within the supported pattern and repeated headers. Reject an incompatible vertical merge crossing the boundary before mutation.

## Acceptance

- Rehearse both observed form shapes with synthetic data. Insert before a merged summary and before two consecutive totals. Preserve the summary cells and distinguish these jobs from independent new tables.
- Append several rows until the table spans another page. Edit distinct values, undo and redo, reopen the detached document and verify layout and cell identity in Word. Verify the master and original table pattern stay unchanged.
- Test duplicate labels, stale row targets, a protected footer, invalid insertion positions and forbidden structural changes. Confirm a rejected operation leaves no partially inserted cells or bindings.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace the existing grid validator and row renderer for a header, data pattern and footer.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T18.

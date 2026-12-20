# E14-T17 · [feat] Allow selected cells in an existing form

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T12`, `E14-T16` · `task/E14-T17-form-cells`

## Outcome and scope

Select one or more logical cell origins in a fixed table and allow a short linked value or longer editable text. Keep headers, labels, unrelated cells, formatting and grid structure fixed. Distinguish selecting the table from selecting one cell. Show permissions in context and support reverting them.

Use existing grid, cell paragraph and layout contracts. Respect merged cell origins and empty cells. Allow a long value to wrap and repaginate. Validate all mutations through the same writing policy as ordinary fields and expose no raw structure editing to writers.

## Acceptance

- Fill an empty merged cell and a multi-paragraph cell, edit, undo, reopen and compare Word layout and both proofs. Check template values remain unchanged. Verify writer and Agent attempts to overwrite labels, protected cells or the grid fail atomically.
- Test an ambiguous border hit, a continuation cell and a cross-cell paste. Preserve empty paragraph marks, border choices, column widths and alignment.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Identify the mapping between page cell targets, editable grid origins and current fixed-field definitions.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T17.

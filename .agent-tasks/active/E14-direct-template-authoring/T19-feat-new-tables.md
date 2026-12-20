# E14-T19 · [feat] Generate independent tables from reusable styles

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T13`, `E14-T16` · `task/E14-T19-new-tables`

## Outcome and scope

Capture an example table as a named reusable table style. Preserve header and body treatment, border rules, dimensions, cell paragraph formatting, alignment and caption behavior independently of example data. Support several table styles in one template and retain a form's protections when capturing its style.

Create a fresh editable table from new headers, row data and supported dimensions. Define explicit adaptation for compatible row and column changes. For fixed-grid incompatibilities explain the constraint before inserting. Use the same layout selection and validation for writer and Agent requests.

## Acceptance

- Capture two styles, remove the original table from writing content, reopen without the source and create independent tables with new headers and different row counts. Exercise a supported change in column count and an incompatible grid. Inspect both proofs and Word export.
- Verify no sample values, private assets, form bindings or old cell IDs enter generated tables. Check undo, subsequent editing and preservation of surrounding content.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Inspect the existing table layout and grid contracts for the distinction between fixed column metrics and reusable formatting.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T19.

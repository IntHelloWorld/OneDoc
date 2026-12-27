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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-26T23:50:13+08:00`
- **Branch / Base SHA / Worktree** — `main` / `62e3173` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `62e3173`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Capture only explicit reusable layouts, with the first run's formatting and a separate caption role. Keep fixed column widths exact. Adapt flexible columns and variable body rows with edge rules. Mount the writer dialog above the scaled preview.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T19.
- `2026-12-27` — Landed `62e3173 [feat] Capture reusable table layouts and build fresh tables from new data`. The clean full gate (1,482 Vitest, 95 Node and 822 Rust cases), independent revision review and post-merge reuse passed. A scaled-preview overlay obstruction found in trial was corrected and retested. Tier 1 (`.agent-acceptance/2026-12-26-E14-T19/tableFinal/`) captured two named styles, omitted sample data after source removal, rejected an incompatible width and created distinct three- and four-column tables. Undo, redo, cell editing, second creation and reopen retained the expected values, heights, widths, header and borders. Only the expected duplicate-name retry was observed. At 144 dpi complete matched unmarked, starting matched detached and the edited export matched after reopen (`audit-j1iDIj`).

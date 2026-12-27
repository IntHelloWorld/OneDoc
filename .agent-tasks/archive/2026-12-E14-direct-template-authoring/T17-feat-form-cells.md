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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-26T23:50:13+08:00`
- **Branch / Base SHA / Worktree** — `main` / `899933f` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `899933f`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Retain typed inline fields. Only verified body origins in a fixed table receive new permissions, one bounded single-line value per selected paragraph. Unselected paragraphs and structural marks stay fixed. Existing bindings remain readable.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T17.
- `2026-12-27` — Landed `899933f [feat] Set and enforce fill permissions for fixed form cells`. Native support landed in `14c56b8`. The full gate passed on the clean branch and again after fast-forward (1,475 Vitest, 95 Node and 819 Rust cases). Independent review confirmed the SHA and 39-file manifest. Tier 1 in `.agent-acceptance/2026-12-26-E14-T17/formFinal/` covered a merged empty origin, two permitted paragraphs separated by a fixed empty paragraph, cancellation, revocation, undo and redo. Plain and HTML cross-cell paste and four mixed Agent overwrites were refused. A second creation took the expected name-conflict retry. No unexpected errors. The detached 2,001-character value preserved grid, border and paragraph properties. At 144 dpi the blank export matched the starting proof, the three filled Word pages matched after reopening, and neither proof changed after reuse (`audit-GQdQz9`).

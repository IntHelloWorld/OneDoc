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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-27T00:06:42+08:00`
- **Branch / Base SHA / Worktree** — `main` / `54cc729` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `54cc729`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Use ADR-0018, an explicit repeat capability, immutable template skeleton and fresh row identities. Apply the original row index before adapting layout. After undo, allow a new tail without reusing retired identities. Reject oversized serialized content before changing history.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T18.
- `2026-12-27` — Landed `54cc729 [feat] Append independent rows from an approved fixed table pattern`. Native support landed in `74945b0`. Full verification passed on the clean candidate and after fast-forward (1,495 Vitest, 95 Node and 829 Rust cases). An independent reviewer confirmed the 72-file manifest. The unchanged main rerun passed after an intermittent Sidecar credential lock failure and concurrent test timeouts. Tier 1 (`.agent-acceptance/2026-12-26-E14-T18/repeatFinal/`) added 32 personnel rows before a merged summary and one quotation before consecutive totals. Save, undo, a new tail, export, reopening and second creation retained the correct identities, labels, formatting and independent values. Only the expected duplicate-name retry was observed. At 144 dpi both proofs were unchanged, blank export matched starting and all three edited pages matched after reopening (`audit-JPtcrj`).

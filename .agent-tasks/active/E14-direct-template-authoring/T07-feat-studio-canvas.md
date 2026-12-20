# E14-T07 · [feat] Open a document-first Studio with a usable save action

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T04`, `E14-T06` · `task/E14-T07-studio-canvas`

## Outcome and scope

Open a dedicated template mode in the main workbench. Show one Word page surface, a short selection hint, template identity, save state, undo, redo, preview and save. Collapse navigation and the properties panel initially. Preserve template library access, original comparison on demand and isolation from the open writing session.

Use the real master lifecycle and render states. Remove the unassigned-body prerequisite and obsolete mandatory zoning controls in this path. Keep legacy templates usable. Preserve unsaved changes across preview switches and guard reset, switch and close. Hide unsupported actions until their owning features can commit them safely.

## Acceptance

- At wide and narrow desktop widths, open an unmarked document, save directly, reopen it with the original removed and create an editable copy. Repeat with an existing master. Verify the current document, source and other templates remain unchanged.
- Test keyboard focus, nested cancellation, dirty-state transitions, retry after a failed save or render and stale replies after switching. Update the superseded Studio smoke instructions with the first working path and retain unrelated coverage.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T18:16:55+08:00`
- **Branch / Base SHA / Worktree** — `main` / `2f5ef5a` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `2f5ef5a`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep fresh and saved direct masters on one Word surface. Prepare the same pinned content for rendering and saving. Preserve the legacy editor through explicit opt-in and keep creation separate from library save.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T07.
- `2026-12-20` — Landed `2f5ef5a [feat] Open and save unmarked Word templates on a single Studio canvas`. Independent review and both full Windows gates passed. Tier 1 verified a single Word page at wide and narrow widths, keyboard cancellation, history, preview and reference, immediate save without zoning, reopened master without the original, failed print and save retries, and two independent documents. The active document and another template stayed unchanged. Local evidence in `.agent-acceptance/2026-12-20-E14-T07/head/`.

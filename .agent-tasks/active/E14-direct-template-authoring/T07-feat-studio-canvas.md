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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Map TemplateStudioOverlay entry points and the current draft, history and save controls to the new one-canvas flow.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T07.

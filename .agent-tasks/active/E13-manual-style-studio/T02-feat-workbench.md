# E13-T02 · [feat] Rebuild the four-pane workspace and isolate draft history

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T01` · `task/E13-T02-workbench`

## Outcome and scope

Replace the vertical clip-centric presentation with a collapsible document tree, A/B viewers and a three-tab inspector. Keep the active template/document name, draft indicator, undo/redo, explicit target action and an inspector toggle. Remove trial and claim affordances entirely. Preserve access to template switching, library management and editing an existing copy.

Use the same session state across the tree, viewers and inspector. Track one author operation per undo step, including a completed drag or field change. Do not record hover, focus, scrolling, zoom, tab changes, render completion or transient validation. Keep unsaved edits independent of whether a preview is current. Protect switch, reset, close and exit with explicit discard/cancel paths.

At 1600 px start near 240 px for the tree and 320 px for the inspector, sharing the rest equally between A and B. Align the pane headers and place page, renderer and zoom controls below each PDF. At narrower widths collapse the rail first, then provide explicit A/B switching with independent positions and a reachable inspector. Test focus return, modal Escape order, keyboard undo outside text inputs and adequate space for long Chinese names. Keep the current document and its history untouched during template edits.

Expose `从零配置` for a new full template. Confirm before clearing authored settings. A reset clears only the draft's range, exclusions, field edits and manual style overrides, keeps the read-only reference and restores the chosen base. One undo recovers the prior draft. Opening an existing template must never run this reset.

## Integration points

Start with `TemplateStudioOverlay`, `TemplateStudioTopBar`, `StudioVerticalTrackRail`, `StudioInspectorPanel`, `StudioUnsavedExitDialog`, `useStyleStudioDraft` and `src/store/types.ts`. Coordinate `TemplateStudioTab` consumers and update `FRONTEND_AND_STATE.md`. Avoid parallel assembly edits with the following tasks.

## Acceptance

Exercise create, library and active-document entry, collapse/restore, keyboard-only operation, cancellation and switching with a dirty draft. Compare 1600×940, 1366×768 and a narrow desktop window to 08. Confirm no trial button, inaccessible controls, stacked sidebars or extra claim dialog.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T02/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Inventory the three existing entry contexts, their save destinations and the two-tab inspector. Map each to the 08 layout before changing components.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T02 from design 08 and the manual authoring brief.

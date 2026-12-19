# E13-T03 · [feat] Open a manual draft in the four-pane workspace

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T02` · `task/E13-T03-workbench`

## Outcome and scope

Audit the Word viewer entry, studio context and saved-template initialization. A fresh complete template starts unassigned, with a deliberate existing base profile and no fields inferred from the exemplar. A saved template starts from its explicit profile, slot, labels, keys, mappings and locks. Resetting the draft is reversible and never overwrites the base.

Bypass automatic role inference and claim-pool creation or application, quick and batch claim paths and shortcut entry points in the manual workflow. Address backend and frontend together. Hiding the banner alone leaves import-side effects. Suppress proposed ranges and field candidates at their producers for this workflow, including reattachment. Keep required parsing of real structure, literal field tokens, safety diagnostics and double-numbering checks. Keep effective formatting available for T05 and preserve non-studio conversion behavior.

Represent unassigned as an editing state distinct from `autoCompat`, `autoStrict`, `styleOnly` and an explicit range. Until assigned, show the source as context and block full-template save/create with an actionable instruction. Avoid constructing a destructive shell from implicit defaults. Reject stale async results after switch, close or reset. Remove unused entry points and any resulting orphan code in the owning change.

### Design 08 workspace

Replace the vertical clip-centric presentation with a collapsible document tree, A/B viewers and a three-tab inspector. Keep the active template/document name, draft indicator, undo/redo, explicit target action and an inspector toggle. Remove trial and claim affordances entirely. Preserve access to template switching, library management and editing an existing copy.

Use the same session state across the tree, viewers and inspector. Track one author operation per undo step, including a completed drag or field change. Do not record hover, focus, scrolling, zoom, tab changes, render completion or transient validation. Keep unsaved edits independent of whether a preview is current. Protect switch, reset, close and exit with explicit discard/cancel paths.

At 1600 px start near 240 px for the tree and 320 px for the inspector, sharing the rest equally between A and B. Align the pane headers and place page, renderer and zoom controls below each PDF. At narrower widths collapse the rail first, then provide explicit A/B switching with independent positions and a reachable inspector. Test focus return, modal Escape order, keyboard undo outside text inputs and adequate space for long Chinese names. Keep the current document and its history untouched during template edits.

Expose `从零配置` for a new full template. Confirm before clearing authored settings. A reset clears only the draft's range, exclusions, field edits and manual style overrides, keeps the read-only reference and restores the chosen base. One undo recovers the prior draft. Opening an existing template must never run this reset.

## Integration points

Review `DocxPreviewPane`, `studioDraftInit`, `useStudioStyleClaim`, `render_service/studio_session.rs`, `template_pkg/fixed_zone_view.rs` and attachment analysis. Start with `TemplateStudioOverlay`, `TemplateStudioTopBar`, `StudioVerticalTrackRail`, `StudioInspectorPanel`, `StudioUnsavedExitDialog`, `useStyleStudioDraft` and `src/store/types.ts`. Coordinate `TemplateStudioTab` consumers and update `FRONTEND_AND_STATE.md`. Avoid parallel assembly edits with the following tasks. Synchronize affected IPC and style specs.

## Acceptance

Reproduce the baseline by opening a fresh Word source. Assert an untouched base, empty range, no automatic changes to undo and no proposed fields before the first deliberate action. Exercise normal window close after discarding a draft and after a long render. Record any WebView2 shutdown error separately.

Open a file with misleading Word styles, a plausible body and repeated date blanks. Assert zero inferred draft edits, claims, candidates and source writes. Switch to a saved template with previously configured mappings, reopen, then switch back. Check that a late open cannot repopulate the wrong draft. Keep existing numbering safety and import coverage.

Exercise create, library and active-document entry, collapse/restore, keyboard-only operation, cancellation and switching with a dirty draft. Compare 1600×940, 1366×768 and a narrow desktop window to 08. Confirm no trial button, inaccessible controls, stacked sidebars or extra claim dialog. Exercise the letter as a fresh template and reopen an existing template without resetting its bindings.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T03/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 manual workbench`
- **Claimed At** — `2026-12-18T12:36:58.097Z`
- **Branch / Base SHA / Worktree** — `main` / `33294b0` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. Independent review and Tier 1 passed.
- **Blocker** — None.
- **Next First Action** — Start T04 with child excerpts and exact reference anchors for the letter.
- **Decisions** — Keep a manual full draft unassigned until the author selects a range. Preserve explicit saved mappings and literal fields. Use the chosen base for native save deltas.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T03 from design 08 and the manual authoring brief.
- `2026-12-18` — Combined manual intake and workbench history here. Tree selection moves to T04.
- `2026-12-18` — `33294b0 [feat] start manual template drafts with isolated history and reference previews`. Manual intake removes suggested ranges, role claims and blank proposals at their producers. Both IPC registries contain 62 commands. Full verification passed with 444 frontend, 33 Sidecar, 53 integration and 281 Rust tests. Tier 1 exercised the letter, native close, cancellation, switching, independent zoom, field replay, saved library reopen and active document isolation at three widths. The isolated run captured 53 PNGs and 117 transition frames without runtime or page errors after rebuilding the Sidecar. The stored template and embedded copy each contain one authored field. All original and disposable reference hashes matched. A 75-page reference refreshed to 72 draft pages, so export fidelity remains unproven. See `.agent-acceptance/2026-12-18-E13-T03/report.md`.

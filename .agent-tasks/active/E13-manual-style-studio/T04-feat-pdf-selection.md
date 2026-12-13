# E13-T04 · [feat] Link read-only PDF overlays to exact source blocks

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T03` · `task/E13-T04-pdf-selection`

## Outcome and scope

Use the existing local PDF surface for A. Keep its text and file read-only. Position selection tint, range handles, field hints and excluded hatching in a separate toggleable layer. Hiding the layer restores the unobscured PDF without rerendering or changing the draft. Pointer events outside interactive handles reach the underlying target.

Synchronize tree, A and current-fragment focus in both directions. Map to real source blocks only. Never persist pixel coordinates or infer a cell from repeated underscores. Missing or uncertain anchors must lead to an explicit tree or cell choice. Interpolated lines may guide navigation but cannot authorize a cut. Keep A usable without pretending an approximate view is a Word page.

Drag and keyboard adjustments use T03's legal cuts. Show the tentative endpoint and affected range, support Escape and pointer cancellation, and commit only once on release. Maintain alignment after scrolling, virtual page remounts, resizing, independent zoom and page-fit changes. Do not force matching page numbers or zoom on B.

## Integration points

Review `StudioSourceZoningOverlay`, `StudioDualComparePane`, `useStudioDualCompare`, `PdfJsSurface` and `src/lib/pdf/`. Own viewer geometry and hit testing here. T05 owns rendering state. Preserve non-studio text selection and PDF search. Update `FRONTEND_AND_STATE.md`.

## Acceptance

Use real multipage Word PDF output. Test drag in both directions, click through an overlay, zoom one side only, cross a page break, cancel, hide/show, and select with the keyboard. Include an ambiguous cell and a missing layout map. Verify the exact tree range and confirm no change to the source hash or B content while dragging.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T04/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Exercise the existing Pane A pass-through targeting tests with missing bookmarks, repeated table text and zoom. Identify which hit regions are authoritative.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T04 from design 08 and the manual authoring brief.

# E13-T04 · [feat] Select a continuous writing range from the tree or reference PDF

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T03` · `task/E13-T04-zoning`

## Outcome and scope

Expose source-order structure and short original excerpts for paragraphs, tables, boundaries and relevant header/footer scopes. A group may cover multiple top-level children. Provide an explicit path to every legal cut, even with no PDF anchors. Use stable source identities, independent of PDF page number, display index, text repetition and grouping. Show fixed, body and excluded groupings, counts and current selection.

Allow selection without mutation, set start/end from a block or dropdown, move either end, clear the range, exclude fixed blocks and restore exclusions. The first endpoint can seed a single-block body. Explain inclusive endpoints while preserving the half-open `userTopLevelRange` and `excludedRanges` contract. One continuous body only. Confirm replacement of an existing disjoint range. Prevent internal gaps, invalid cuts and accidental reclassification of excluded or field-bearing blocks.

Respect whole-table boundaries, TOC constraints, section inheritance, page numbering and header/footer scope. Explain an illegal cut and show allowed alternatives. No implicit conversion to style-only. Surface affected fields before applying a boundary change. Commit range, exclusions and affected field state as a single reversible operation through the shared history.

### Target the reference PDF

Use the existing local PDF surface for A. Keep its text and file read-only. Position selection tint, range handles, field hints and excluded hatching in a separate toggleable layer. Hiding the layer restores the unobscured PDF without rerendering or changing the draft. Pointer events outside interactive handles reach the underlying target.

Synchronize tree, A and current-fragment focus in both directions. Map to real source blocks only. Never persist pixel coordinates or infer a cell from repeated underscores. Missing or uncertain anchors must lead to an explicit tree or cell choice. Interpolated lines may guide navigation but cannot authorize a cut. Keep A usable without pretending an approximate view is a Word page.

Drag and keyboard adjustments use the tree's legal cuts. Show the tentative endpoint and affected range, support Escape and pointer cancellation, and commit only once on release. Maintain alignment after scrolling, virtual page remounts, resizing, independent zoom and page-fit changes. Do not force matching page numbers or zoom on B.

## Integration points

Review `studioZoningModel`, `useStudioZoning`, `studioTrackModel`, rail actions and inspector, `template_pkg/body_structure.rs` and structure DTOs. Prefer extending current structural data to a second interpretation of Word. Review frontend and OOXML specs, plus IPC if data crosses the boundary.

Review `StudioSourceZoningOverlay`, `StudioDualComparePane`, `useStudioDualCompare`, `PdfJsSurface` and `src/lib/pdf/`. Own viewer geometry and hit testing here. T06 owns rendering state. Preserve non-studio text selection and PDF search. Update `FRONTEND_AND_STATE.md`.

## Acceptance

Cover retained TOC bookmarks that point into the selected headings. Identify a broken target before authoring proceeds. Retain legal end choices across a section break and verify linked stories independently of the warning.

Cover first/last block, single block, whole document, multi-page range, out-of-order picks, nested table, TOC, section break, no legal body, duplicate excerpts, exclusion recovery and undo/redo. Verify that selection does not modify the source and actual save boundaries match the tree.

Use real multipage Word PDF output. Test drag in both directions, click through an overlay, zoom one side only, cross a page break, cancel, hide/show, and select with the keyboard. Include an ambiguous cell and a missing layout map. Verify the exact tree range and confirm no change to the source hash or B content while dragging. Check the letter's fixed front and trailing material, then reproduce a cut that crosses a bookmark in a complex document. Offer valid alternatives without silently widening the range.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T04/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 manual zoning`
- **Claimed At** — `2026-12-18T13:14:19.384Z`
- **Branch / Base SHA / Worktree** — `main` / `e5ee9be` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. Independent review and Tier 1 passed.
- **Blocker** — None.
- **Next First Action** — Start T05 from the letter's direct title and body settings. T07 can also start.
- **Decisions** — Keep one continuous body. Use normalized session bytes for A, inspection and save. Rebase fields by original source coordinates and confirm losses.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T04 from design 08 and the manual authoring brief.
- `2026-12-18` — Combined tree zoning and read-only PDF targeting, preserving keyboard access.
- `2026-12-18` — `e5ee9be [feat] select and adjust manual Word regions from source blocks and PDF anchors`. Both full gates passed with 471 frontend, 33 Sidecar, 53 integration and 286 Rust tests. Tier 1 covered both drag directions, cancellation, keyboard release, cross-page changes, independent zoom, explicit cells, field rebasing and removal with undo/redo, and exclusion restore. Saved letter shells contained nine prefix and eight suffix blocks around one slot. A retained TOC link blocked removal of its target until the author deliberately included the TOC. Replacing a disposable source with a five-page document left the three-page active session and saved boundaries intact. Captured 63 stills and 251 frames. See `.agent-acceptance/2026-12-18-E13-T04/report.md`. T05, T07 and later delivery gates remain open.

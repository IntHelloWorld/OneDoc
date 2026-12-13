# E13 · Manual Style Studio from design 08

Build a reusable template by hand from a real Word document. The author chooses the writing range, what stays fixed, which text becomes a field and how new content is styled. They can check the actual output, save, reopen and use the template without any inferred configuration.

**Baseline.** [E11](../../archive/2026-12-E11-studio-nle-zoning-and-route-a-persistence/EPIC.md) supplies the single-slot shell, pruning, targeting, field operations and reload safeguards. E12 owns multi-body work independently. Use [BOARD.md](../../BOARD.md) for claims and dependencies.

## Product contract

Use `.stitch/designs/08-studio-direct-zoning.html` and the adjacent PNG in the main checkout. Consult `manual.png`, `selection.png`, `clean.png`, `styles.png` and `pending.png` in its sibling directory. These are ignored local references. Share relevant views with workers when briefing them. The written contract below also works in a checkout without the artwork.

- Start from a read-only Word exemplar. The complete-template workspace has a top bar for intent, target, draft history and save. Below it, place the document tree, A reference PDF, B result PDF and right inspector in that order. Use the existing light OneDoc desktop design, compact controls, visible focus, independent scroll and zoom. The inspector exposes `当前片段`, `填写项` and `全局样式`.
- Open a new full template at `从零配置`. No committed range, exclusions or invented fields. Preserve explicitly stored template data on reopen. Never preselect a recommended range, assume the whole document is the writing area or silently switch to style-only. Show how to pick the first and last block. Only one continuous body is writable. Content outside it stays fixed unless the author excludes it.
- Selection, positioning, range changes and field creation are separate actions. A is immutable. Place disposable controls over A, never in the PDF. The tree is a complete keyboard path. Choose exact characters in the inspector using source text. A table is indivisible for zoning, but a field may be inside a cell.
- B shows `新建效果` with actual empty-body flow, or `排版样张` with disposable standard content. Neither mode includes test data entry. `更新预览` explicitly renders the latest draft. The stored draft and the last rendered revision are separate. Compare both sides under the same Word engine and fonts. Other renderers must identify themselves. A missing Word renderer cannot pass Word acceptance.
- Support `制作完整模板`, `配置排版样式` and `微调当前文档`. Keep the existing library, attachment and document-only boundaries. Saving means writing the actual template or explicitly applying to the current document. Downloading HTML, baked page images, mock text, the example institution and its preset selections are prototype artifacts.

### Design review checkpoints

| Review point | Demonstration | Failure to catch |
| --- | --- | --- |
| After T03 | Start from zero, select an inclusive range across pages using only the tree, exclude an instruction, reset and undo. | A guessed initial range or a whole table split by a cut. |
| After T04–T08 | Repeat on A, select only the year of a date on the right, change the heading font, compare both refreshed B views. | Misplaced overlays, lost fields, a stale PDF marked current or a signature held down by artificial whitespace. |
| After T09–T10 | Save, close, reopen without the exemplar, write a real document and check it in Word. | A sample becoming real content, a field bound to the wrong source, or a master template overwritten by local changes. |

### Explicit exclusions

- No `试填` action, inputs, example values, trial route, trial persistence or trial acceptance step. Disregard `trial.png` and `#trial`. Normal field entry when creating or editing a **real** document stays available.
- No automatic style extraction or application, batch or quick claim, sampling, semantic guesses, suggested zones, candidate field scanning, auto-binding, heading extraction, or background draft refresh in this workflow. Structural parsing, reading existing keys, explicit settings, validation, accessibility and integrity checks remain necessary.
- No second body, new ODXML semantics, Agent tool changes, change to Redline ordering, preset redesign, new authoring engine or editing directly on a PDF. No unrelated removal of existing import/conversion paths.

## Delivery graph

| Task | Dependency | Deliverable |
| --- | --- | --- |
| [E13-T01](./T01-feat-manual-intake.md) | `E11` | `[feat]` Start a manual draft without inferred styles or ranges |
| [E13-T02](./T02-feat-workbench.md) | `E13-T01` | `[feat]` Rebuild the four-pane workspace and isolate draft history |
| [E13-T03](./T03-feat-structure.md) | `E13-T02` | `[feat]` Select a single body range in the document tree |
| [E13-T04](./T04-feat-pdf-selection.md) | `E13-T03` | `[feat]` Link read-only PDF overlays to exact source blocks |
| [E13-T05](./T05-feat-pdf-preview.md) | `E13-T03` | `[feat]` Render new-document and sample PDFs on explicit refresh |
| [E13-T06](./T06-feat-field-draft.md) | `E13-T03` | `[feat]` Keep field edits reversible across range changes |
| [E13-T07](./T07-feat-field-editor.md) | `E13-T04`, `E13-T06` | `[feat]` Select source text and manage field occurrences |
| [E13-T08](./T08-feat-style-editor.md) | `E13-T05` | `[feat]` Edit layout and type by hand across existing modes |
| [E13-T09](./T09-feat-template-delivery.md) | `E13-T07`, `E13-T08` | `[feat]` Save a clean template and create a real document |
| [E13-T10](./T10-test-workflow-regression.md) | `E13-T09` | `[test]` Prove the manual workflow across session and export boundaries |

Land the manual entry and shell first. Establish the tree operation before exposing drag handles. With that contract stable, PDF interaction, preview and field transactions can proceed independently. Serialize changes in shared studio assembly, session types, IPC registration and documentation. Integrate the inspector and style editor before final save and reuse checks. Implement each row as a single-type change with its own tests. Use the [task workflow](../../README.md) when claiming work.

## Invariants and exit criteria

1. Use the existing clean-template path. No original package backup, discarded content or sample text in the saved library, `.od` or exported `.odtpl`. Keep revision checks, package budgets, header/footer locks, field and numbering integrity, metadata controls and export audit. Do not relax prior contract tests to make the redesign pass.
2. Follow [AGENTS.md](../../../AGENTS.md), [extension checks](../../../docs/guides/EXTENDING_ONEDOC.md) and [desktop acceptance](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). Keep Rust and TypeScript contracts symmetric and zero-null. Reuse existing operations where possible. Synchronize all affected SSOTs in the owning change. No product dependency on `.stitch/` or acceptance data.
3. Each behavior change needs targeted tests and Tier 1 in the running WebView2 app. Every task needs `npm run verify`. Land with independent review and record evidence per the board rules. Keep generated artifacts in the ignored acceptance workspace.
4. Before archival, complete Tier 2 with the 12 desktop journeys, recording and PNGs. Use a multi-page Word document with a cover table, repeated values, instructions to exclude, two sample headings, a section transition, a shared header and a signature. Confirm no initial guesses, select the range once in the tree and once on A, mark only the year of a date, adjust heading and paragraph formats, refresh both B modes, save, close and reopen, create a real `.od`, write enough text to paginate and inspect exported Word output. Compare the same input, font set and engine in Word. Verify the source hash, surviving fixed content, field positions, section/page layout and absence of private sample strings in saved packages.
5. Repeat with a previously saved template with no source attached, a locked header, an ambiguous table, a failed render and a stale save. Verify the old template remains usable. Archive only after all rows are landed and the Tier 2 verdict and highlights have been presented.

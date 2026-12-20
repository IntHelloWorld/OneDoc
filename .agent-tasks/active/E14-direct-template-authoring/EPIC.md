# E14 · Direct template authoring on Word pages

## Goal

A person can open a DOCX, select content directly on Word-rendered pages, assign its purpose and save an independent template. Start with editable ordinary content. Make the paragraph strip the natural way to fix material. Let the author see both a complete example and the actual starting document. Preserve the output quality established by [E13](../../archive/2026-12-E13-manual-style-studio/EPIC.md).

The [product design](../../../docs/specs/TEMPLATE_AUTHORING.md) defines the workflow. The [board](../../BOARD.md) owns status and claims. Keep the first version focused on common authoring jobs. Defer custom roles, Agent writing notes, trial filling, nested permissions and continuous Word rendering while typing.

## Delivery order

- **Decide feasibility.** T01 measures safe selection and interactive cost. T02 verifies the authoring cases and the E12 decision independently. T03 reviews the architecture after both decisions. Revise any failed assumptions before releasing their dependents.
- **Reach a usable first screen.** Build the editable master and the page pipeline in parallel. T07 must support immediate unmarked save. T08 and T09 add the paragraph strip and editing on the page.
- **Assign purpose and inspect results.** Land protection before authoring locks. Combine fields, styles, page layout and isolated examples in the two Word proofs.
- **Write using the template.** Deliver forms, repeatable rows and independent table generation. Connect validated Agent actions, any required multi-body contract and long-document optimization. T23 and T24 close the loop with independent automation and desktop evidence.

| Task | Depends on | Deliverable |
| --- | --- | --- |
| [E14-T01](./T01-spike-page-targets.md) | `E13` | `[spike]` Prove safe targeting on Word pages |
| [E14-T02](./T02-spike-authoring-cases.md) | `E13` | `[spike]` Trace real authoring jobs and decide the E12 boundary |
| [E14-T03](./T03-docs-authoring-contract.md) | `E14-T01`, `E14-T02` | `[docs]` Review the template lifecycle and page mapping contracts |
| [E14-T04](./T04-feat-editable-master.md) | `E14-T03` | `[feat]` Save reusable ordinary content without selecting a body |
| [E14-T05](./T05-feat-word-pages.md) | `E14-T03` | `[feat]` Serve revision-bound Word pages on demand |
| [E14-T06](./T06-feat-page-map.md) | `E14-T05` | `[feat]` Resolve page positions to document targets |
| [E14-T07](./T07-feat-studio-canvas.md) | `E14-T04`, `E14-T06` | `[feat]` Open a document-first Studio with a usable save action |
| [E14-T08](./T08-feat-paragraph-rail.md) | `E14-T07` | `[feat]` Select logical ranges using a paragraph strip |
| [E14-T09](./T09-feat-direct-edit.md) | `E14-T08` | `[feat]` Edit the selected content on the page |
| [E14-T10](./T10-feat-write-guards.md) | `E14-T04` | `[feat]` Enforce protection across writing paths |
| [E14-T11](./T11-feat-fixed-ranges.md) | `E14-T08`, `E14-T10` | `[feat]` Fix a selection and restore ordinary editing |
| [E14-T12](./T12-feat-fields.md) | `E14-T11`, `E14-T09` | `[feat]` Create fillable values from the page |
| [E14-T13](./T13-feat-capture-styles.md) | `E14-T09` | `[feat]` Capture and apply styles from a selection |
| [E14-T14](./T14-feat-page-settings.md) | `E14-T13` | `[feat]` Expose page settings and live contents in context |
| [E14-T15](./T15-feat-examples.md) | `E14-T11`, `E14-T12`, `E14-T13` | `[feat]` Keep examples in the authoring master only |
| [E14-T16](./T16-feat-word-proof.md) | `E14-T14`, `E14-T15` | `[feat]` Show complete examples and the real starting document |
| [E14-T17](./T17-feat-form-cells.md) | `E14-T12`, `E14-T16` | `[feat]` Allow selected cells in an existing form |
| [E14-T18](./T18-feat-repeat-rows.md) | `E14-T17` | `[feat]` Append rows from an approved data pattern |
| [E14-T19](./T19-feat-new-tables.md) | `E14-T13`, `E14-T16` | `[feat]` Generate independent tables from reusable styles |
| [E14-T20](./T20-feat-agent-writing.md) | `E14-T18`, `E14-T19` | `[feat]` Expose permitted writing actions to the Agent |
| [E14-T21](./T21-feat-interior-locks.md) | `E14-T02`, `E14-T11`, `E14-T20`, `E12` | `[feat]` Connect fixed interior ranges to independent writing |
| [E14-T22](./T22-perf-long-documents.md) | `E14-T09`, `E14-T16`, `E14-T18`, `E14-T19` | `[perf]` Keep long-document navigation and editing responsive |
| [E14-T23](./T23-test-workflow-regression.md) | `E14-T21`, `E14-T22` | `[test]` Lock the complete authoring and writing workflow |
| [E14-T24](./T24-spike-desktop-acceptance.md) | `E14-T23` | `[spike]` Validate the complete desktop and Word experience |

## Boundaries

- Keep [E12](../E12-multi-body-regions-fullstack/EPIC.md) as the engine owner for genuinely independent bodies separated by fixed material. T02 must resolve the T21 dependency before it closes. Record a real case before expanding E12 and require its dedicated ADR first, using the next free number. The paragraph strip remains the authoring interface. Required region naming and legacy zoning controls are outside this design. Do not introduce an E12 dependency on completion of E14.
- If the case is confirmed, first reconcile the E12 scope, dependencies and acceptance criteria under T02. E12 must be independently testable without the legacy zoning UI or T21. It can then proceed alongside the single-body path. T21 consumes the landed capability after E12 completion. Otherwise explicitly review and revise T21 and its dependency to cover the proven scope. Never infer an additional body from a page or section break. Keep unsupported configurations unsavable with an explanation.
- [E05](../E05-rich-content-and-fallback/EPIC.md) is reserved for proven document-expression gaps. Existing grid, picture, paragraph, numbering, native equation and safe legacy conversion support are the starting point. Retain strict package validation, passive graphics and the prohibition on object activation.
- The visible Word page and its logical hit map must have matching document, revision, content view and geometry. Bind authoring intent to logical objects. A stale or uncertain hit cannot edit a neighboring object. Word rendering stays off the pointer path.
- Separate the source, isolated draft, validated master, full proof and writing instance. Preserve original assets used in live content. Remove author-only examples from every writing path. Require the same target, permission and revision checks for human and Agent writes, including diff acceptance.
- Follow [AGENTS.md](../../../AGENTS.md) and the [extension guide](../../../docs/guides/EXTENDING_ONEDOC.md). Protect the style hash, ZIP limits, existing 16 profile-less fixtures, DOCX body order and redline alignment. Enforce exhaustive dispatch, typed Agent registry and zero-null IPC parity. Serialize shared files and remove obsolete UI paths in their owning changes.
- Each implementation task is one focused PR with targeted automated tests and its required owning specs. Apply the [task protocol](../../README.md) and [desktop gates](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). A spike persists only its findings and decision here in the task workspace, with dependent specs revised as needed. Keep private inputs, selection recipes, renders, recordings and logs local.

## Exit criteria

1. Through desktop controls, save an unmarked template and complete the course-paper journey in the design. Exercise edits, selection, undo, both proofs, protected writing, linked fields, sample-only content and both table jobs. No block numbers, raw XML, copy-pasted layout measurements or test-only state injection may substitute for visible authoring actions.
2. Recheck selection by target class against independent controls and the T01 budgets. Require no accepted wrong or stale targets. Record coverage and refusals separately. Include the long tender, another layout, cross-page selection and edits that move content to other pages.
3. For each of the six retained DOCX inputs, save and reopen a real master without the source, create independent documents and verify both matching and changed content. Use the [Word procedure](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#15-local-word-comparisons) on stable double references. Require matching geometry and zero changed pixels on every full page. No masks, tolerance, screenshot substitution, hidden source attachment or relaxed inventory. Inspect changed-content reflow and structure separately.
4. Verify new instances, recovery, exports, Agent reads and mutation routes with sample sentinels. Check master and source integrity. Require independent review, a green `npm run verify` on the candidate and Tier 2 desktop acceptance with the twelve smoke journeys, Word and WPS checks, recording and lossless key frames. Show highlights before archival. Prior probe or E13 results provide context only.

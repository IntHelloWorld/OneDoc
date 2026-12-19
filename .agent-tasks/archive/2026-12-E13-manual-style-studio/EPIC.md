# E13 · Make reusable templates that reproduce Word layout

An author can start with an ordinary DOCX, build a template in Style Studio, put away the original and use the template to create an editable document. With the same content, the exported DOCX must render identically in Microsoft Word on every page of all six required cases. With different content, the same template must reflow correctly.

[E11](../../archive/2026-12-E11-studio-nle-zoning-and-route-a-persistence/EPIC.md) provides manual ranges, a clean single-slot shell, PDF targeting, fixed fields and reload safeguards. Use [BOARD.md](../../BOARD.md) for all claims. Keep this work in one Epic.

## Delivery order

| Task | Depends on | Deliverable |
| --- | --- | --- |
| [E13-T01](./T01-test-word-comparison.md) | `E11` | `[test]` Compare Word renders and validate local inputs |
| [E13-T02](./T02-spike-baseline.md) | `E13-T01` | `[spike]` Measure the initial Studio workflow on the original inventory |
| [E13-T03](./T03-feat-workbench.md) | `E13-T02` | `[feat]` Open a manual draft in the four-pane workspace |
| [E13-T04](./T04-feat-zoning.md) | `E13-T03` | `[feat]` Select a continuous writing range from the tree or reference PDF |
| [E13-T05](./T05-feat-format-inspector.md) | `E13-T04` | `[feat]` Inspect effective source formatting beside template settings |
| [E13-T06](./T06-feat-style-preview.md) | `E13-T05` | `[feat]` Edit template styles and refresh the Word comparison |
| [E13-T07](./T07-feat-field-editor.md) | `E13-T04` | `[feat]` Mark and revise fields without changing the source |
| [E13-T08](./T08-feat-template-delivery.md) | `E13-T06`, `E13-T07` | `[feat]` Reopen a clean template and export a real document without the exemplar |
| [E13-T09](./T09-spike-redhead.md) | `E13-T08` | `[spike]` Validate the government letter through Studio |
| [E13-T14](./T14-fix-native-story-inheritance.md) | `E13-T09` | `[fix]` Preserve inherited stories when the writing range starts inside a native section |
| [E13-T15](./T15-fix-toc-page-origin.md) | `E13-T09` | `[fix]` Calculate printed TOC pages from the actual section origin |
| [E13-T16](./T16-feat-linked-native-toc.md) | `E13-T09` | `[feat]` Rebuild linked native contents across retained and editable headings |
| [E13-T17](./T17-fix-numbered-heading-layout.md) | `E13-T09` | `[fix]` Preserve native numbered heading geometry |
| [E13-T18](./T18-spike-safe-artwork.md) | `E13-T09` | `[spike]` Decide how to reproduce fixed artwork and inline equation appearances safely |
| [E13-T19](./T19-feat-native-vector-artwork.md) | `E13-T18` | `[feat]` Preserve validated native vector drawings in fixed Word stories |
| [E13-T20](./T20-spike-inline-equation.md) | `E13-T18` | `[spike]` Establish an editable inline equation path and a separate legacy appearance verdict |
| [E13-T21](./T21-fix-embedded-object-boundary.md) | `E13-T20` | `[fix]` Reject embedded parts in managed packages and strip stray object markup |
| [E13-T22](./T22-fix-equation-loss-warning.md) | `E13-T20` | `[fix]` Report equation losses at editable DOCX import |
| [E13-T23](./T23-feat-inline-office-math.md) | `E13-T22` | `[feat]` Support typed editable inline Office Math |
| [E13-T24](./T24-feat-legacy-equation-import.md) | `E13-T23` | `[feat]` Import supported legacy equations without object activation |
| [E13-T25](./T25-feat-heading-layout-controls.md) | `E13-T17` | `[feat]` Allow deliberate heading layout exceptions |
| [E13-T26](./T26-feat-complex-native-contents.md) | `E13-T16` | `[feat]` Rebuild a complete multi-paragraph contents field with live destinations |
| [E13-T27](./T27-feat-independent-title-fields.md) | `E13-T26` | `[feat]` Let an author bind one conflicting title result independently |
| [E13-T28](./T28-fix-native-contents-spacing.md) | `E13-T26` | `[fix]` Match rebuilt contents geometry to the native Word refresh |
| [E13-T29](./T29-spike-illustrated-body-layout.md) | `E13-T26` | `[spike]` Reconcile illustrated body flow with the independent reference |
| [E13-T36](./T36-test-word-corpus.md) | `E13-T01` | `[test]` Enforce six DOCX inputs in the Word comparison runner |
| [E13-T10](./T10-spike-academic.md) | `E13-T09`, `E13-T14`, `E13-T15`, `E13-T16`, `E13-T17`, `E13-T25`, `E13-T36` | `[spike]` Validate the academic report and course paper through Studio |
| [E13-T37](./T37-fix-table-header-ink.md) | `E13-T10` | `[fix]` Keep authored header text visible without a table fill |
| [E13-T38](./T38-feat-heading-runs.md) | `E13-T10` | `[feat]` Preserve inline formatting within editable headings |
| [E13-T39](./T39-feat-script-position.md) | `E13-T10` | `[feat]` Allow superscript text in body runs |
| [E13-T40](./T40-feat-table-grid.md) | `E13-T10` | `[feat]` Represent merged and offset cells on an editable grid |
| [E13-T41](./T41-feat-table-layout.md) | `E13-T40` | `[feat]` Retain explicit table dimensions and cell styling |
| [E13-T42](./T42-feat-picture-layout.md) | `E13-T10` | `[feat]` Keep picture extents, cropping and floating placement |
| [E13-T43](./T43-feat-passive-artwork.md) | `E13-T10` | `[feat]` Reproduce the passive drawing without activating its object |
| [E13-T44](./T44-feat-inline-fonts.md) | `E13-T39` | `[feat]` Support inline font selection and script hints |
| [E13-T45](./T45-feat-paragraph-layout.md) | `E13-T39` | `[feat]` Apply reusable paragraph layouts in body text |
| [E13-T46](./T46-fix-table-separator.md) | `E13-T45` | `[fix]` Avoid extra line height after a compact table |
| [E13-T47](./T47-feat-cell-end-marks.md) | `E13-T46` | `[feat]` Style the final paragraph mark independently in editable cells |
| [E13-T11](./T11-spike-forms.md) | `E13-T10`, `E13-T37`, `E13-T38`, `E13-T39`, `E13-T40`, `E13-T41`, `E13-T42`, `E13-T43`, `E13-T44`, `E13-T45`, `E13-T46`, `E13-T47` | `[spike]` Validate the technical report and its forms through Studio |
| [E13-T48](./T48-fix-linked-sections.md) | `E13-T11` | `[fix]` Preserve inherited stories and numbering inside a bounded native section |
| [E13-T49](./T49-fix-solid-background.md) | `E13-T11` | `[fix]` Retain solid Word page backgrounds in native templates |
| [E13-T50](./T50-feat-intentional-blank.md) | `E13-T11` | `[feat]` Let authors leave a fixed field intentionally blank |
| [E13-T51](./T51-feat-paragraph-break-marks.md) | `E13-T47` | `[feat]` Retain independent paragraph mark weights and named page break layouts |
| [E13-T12](./T12-spike-tender-proposal.md) | `E13-T11`, `E13-T48`, `E13-T49`, `E13-T50`, `E13-T51` | `[spike]` Validate the tender and research proposal through Studio |
| [E13-T52](./T52-fix-painted-viewport.md) | `E13-T12` | `[fix]` Retain the old PDF until the replacement viewport is painted |
| [E13-T13](./T13-test-workflow-regression.md) | `E13-T12`, `E13-T52` | `[test]` Lock in workflow regressions and repeat all six Word comparisons |

1. Establish the comparison method and measure today's user journey before changing the product. An inability to complete a user action is a baseline result.
2. Build the full-template workflow around the government letter. Check each interaction with real documents as it lands. Field editing can proceed alongside format inspection and preview after zoning. Serialize shared session, assembly, IPC, package and SSOT edits.
3. Prove one author can produce the letter end to end, then the academic report and course paper, the technical report and finally the tender and proposal. Each case must pass independently. Record issues against the earliest failing step.
4. Repeat the entire set against the same final revision. Protect the workflow with portable regression tests and complete desktop acceptance.

## What the author controls

Follow design 08 in `.stitch/designs/08-studio-direct-zoning.html`, its PNG and the adjacent manual, selection, clean, styles and pending views when available. The written contract also works without that local artwork.

- Use a top bar for target, history and save. Place the document tree, read-only Word reference A, current output B and right inspector in that order. Provide `当前片段`, `填写项` and `全局样式`. Keep keyboard access, independent views and a narrow-window A/B switch.
- A fresh full template starts unassigned. The user chooses a continuous writing region, fixed material, exclusions, field occurrences and style roles. Preserve explicit definitions when reopening. No guessed range, automatic role assignment, candidate fields, batch claims, automatic style changes or silent switch to style-only.
- Read the actual source formatting, including inheritance and direct overrides. A selection reveals facts. Changes require deliberate author action. Preserve untouched native layout, numbering, table geometry and section-specific stories within the existing security rules.
- Refresh B explicitly. The empty new document and the disposable style sample answer different questions from the same-content export check. Show the selected engine and whether B is stale. Preserve intended fixed content and field bindings. Remove the exemplar body, excluded content, replaced field literals, overlays and preview samples from the saved template.
- Focus on `制作完整模板`. Preserve existing style-only and document-only entry and save boundaries. Defer broader three-mode redesign and `试填`. Normal editing and field entry in a real document remain necessary.

## Word acceptance contract

Use the private corpus at `.agent-test-resources/word-templates/` on the acceptance machine. Its `cases/manifest.json` identifies six required DOCX files. The illustrated thesis, its alternate reference and the DOC and DOTX compatibility inputs are outside acceptance. Prior investigations remain historical evidence. All source files, hashes, selection recipes, content values, reference renders and authored templates stay local. Only generic tools, portable tests and non-sensitive verdicts belong in Git. No product dependency on this directory. Use disposable copies under `.agent-acceptance/<YYYY-MM-DD>-<ID>/` and leave the originals unchanged.

1. **Define the work before measuring.** Confirm the case's intended writing region, editable fields, fixed material, layout roles and visible features in Studio. Local hints are provisional. A token edit in an otherwise frozen document cannot qualify. Use the entire unmodified visible source for the equality run. Exercise intentional exclusions separately.
2. **Author through the UI.** Start from the read-only DOCX with no inserted markers. Save a clean, audited `.odtpl`, close the session, detach the source and reopen the template in a fresh context. Create, save and reopen a new `.od`. Re-enter equivalent content, fields and required content assets through supported editing paths. The template must provide the layout. No source XML injection, whole-page images, hidden original package, test-only formatting overrides or hand edits to the exported file.
3. **Compare the actual deliverable.** Render the original twice and the final exported DOCX independently in Microsoft Word using the same build, fonts, printer, page settings, field/markup policy and rasterizer settings. Require a stable reference, equal page count and page boxes, and zero differing pixels on every full page. No masks or tolerance. Missing inputs, environmental drift, unstable dynamic fields, repair prompts, alternate engines, cached previews and cropped comparisons cannot pass. Report the first difference, page and affected region locally.
4. **Demonstrate reuse.** Create another document, change fields and vary body length enough to repaginate. Check inherited styles, numbering, headers, footers, fixed material and flowing signatures. Verify the changed values, absence of removed text and independence of the master. A blank template or a changed document is never compared pixel-for-pixel with the filled source.

## Dependencies and exit criteria

- The baseline and case investigations are time-boxed, non-PR spikes. Record sanitized findings, Go/No-Go and downstream decisions in each task. T02 may conclude with measured product gaps. For T09–T12, a failed or unmeasured case keeps its acceptance task blocked. Split verified defects into focused, independently landable `[fix]` or `[feat]` tasks with targeted tests, then repeat the affected journey. Depend on the last satisfied prerequisite for fixes and update the blocked task's dependencies without introducing cycles.
- Draw individual capabilities from [E05](../../active/E05-rich-content-and-fallback/EPIC.md) only for observed gaps. Keep approximate-view metrics separate. Escalate a proven need for independent editable regions separated by fixed content to [E12](../../active/E12-multi-body-regions-fullstack/EPIC.md) and its ADR. Multiple sections alone do not require multiple bodies. Never relax package limits, redline order or cross-language contracts to pass a sample. T19 through T24 may extend the native Word path for validated vector artwork and inline equations under an explicit format decision. Do not widen the generic image-source policy or forward arbitrary embedded payloads.
- Follow [AGENTS.md](../../../AGENTS.md), [task protocol](../../README.md), [extension checks](../../../docs/guides/EXTENDING_ONEDOC.md) and [desktop acceptance](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). Every implementation needs its own targeted tests, SSOT review, independent review and `npm run verify`. Require Tier 1 WebView2 evidence for UI, preview or IPC changes.
- Archive only after every required task is complete, all six cases pass both checks on the final revision, and Tier 2 passes with the 12 desktop journeys, full walkthrough recording, lossless PNGs, no unexpected console/IPC errors and highlights shown to the user. Keep run evidence local and record text verdicts only.

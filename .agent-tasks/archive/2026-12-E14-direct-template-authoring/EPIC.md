# E14 · Four-document template and writing MVP

## Goal

A template author selects content on a Word page and chooses **fixed**, **fill** or **write**. A writer reuses the saved template, fills in details, drafts with the Agent, reviews the actual layout and exports a usable Word document. The author can return to the library and revise the template without changing earlier documents. Keep the existing unmarked workflow available.

Use the [board](../../BOARD.md) for status and ownership. The [product design](../../../docs/specs/TEMPLATE_AUTHORING.md) and [hybrid decision](../../../docs/adr/0019-hybrid-template-authoring.md) describe the wider design. This MVP uses the four cases and release criteria below. The six-original compatibility campaign, universal pixel equality and numeric performance budgets are longer-term targets. Retain the security, ownership and compatibility rules.

## MVP cases

Use the original [inventory](./T32-spike-native-safety.md) numbering. Keep original files, prepared copies, hashes and evidence private. Do not change the original inventory to make a copy appear to be an original.

| Case | Authoring input | Useful outcome to demonstrate |
| --- | --- | --- |
| 1 · Official letter | Original `redhead` | Write a new body between the fixed tables. Check the heading, closing and page numbers after it grows. |
| 3 · Thesis format | Original `fd` | Draft and expand a section. Keep the instructions, picture, section layout and page-number restart. |
| 4 · Hunan graduate technical report | `technical` with an approved passive copy if needed | Fill a report detail and write around a fixed instruction. Preserve the appearance and position of the object without carrying or activating it. |
| 5 · PKU research proposal | Original `proposal` if safe, otherwise an approved self-contained copy | Fill a table cell and draft two sections independently. Check the floating tables and intervening instructions after reflow. |

For 4 and 5, allow limited, documented preparation before import. Record the changed elements, reason, author approval, baseline and lost functionality. Keep the real form and writing tasks intact. Never fetch an external template, open an embedded payload, silently drop material or count a refusal as a successful journey. If no safe representative copy exists, report the affected case as open. A prepared-copy result qualifies only that copy.

## Delivery milestones

1. **MVP-1 · First reuse.** In T28, deliver the letter and thesis journeys first. Give the user a runnable revision and short steps to make, reopen and use each template. Screen the remaining two inputs separately. T29 can start from T34 without waiting for either prepared copy.
2. **MVP-2 · Forms and multiple writing regions.** T29 through T31 supply separate writing spans, basic fills and clean starting content. T35 brings these together on the four forms. Deliver a runnable revision for manual use of the report and proposal.
3. **MVP-3 · AI-assisted writing.** T37 corrects target discovery on protected forms. T36 checks natural-language requests, review and export. T23 locks down the critical regressions. T24 records the four desktop results and release decision.

At each handoff record the runnable revision, task instructions, limitations and evidence. Invite feedback on the actual interaction. Keep acceptance work on later cases independent of the earlier demonstration.

## Task map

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
| [E14-T25](./T25-docs-hybrid-contract.md) | `E14-T21` | `[docs]` Define the hybrid authoring contract |
| [E14-T26](./T26-feat-source-range.md) | `E14-T25` | `[feat]` Choose a writing range before conversion |
| [E14-T27](./T27-feat-native-slot.md) | `E14-T26` | `[feat]` Round-trip a native shell with one editable span |
| [E14-T32](./T32-spike-native-safety.md) | `E14-T25` | `[spike]` Check native retention and passive object boundaries |
| [E14-T33](./T33-feat-native-page.md) | `E14-T27`, `E14-T32` | `[feat]` Retain native formatting and live page numbers in a single section |
| [E14-T34](./T34-feat-ordered-spans.md) | `E14-T27` | `[feat]` Convert ordered writing spans in one transaction |
| [E14-T28](./T28-feat-native-sections.md) | `E14-T33` | `[feat]` Deliver the first two reusable templates and qualify the other two inputs |
| [E14-T29](./T29-feat-hybrid-regions.md) | `E14-T34` | `[feat]` Write in separate regions around fixed Word content |
| [E14-T30](./T30-feat-native-fields.md) | `E14-T29` | `[feat]` Fill approved text and existing cells |
| [E14-T31](./T31-feat-hybrid-proofs.md) | `E14-T30` | `[feat]` Keep starting content and remove author-only examples |
| [E14-T35](./T35-feat-studio-workflow.md) | `E14-T28`, `E14-T31` | `[feat]` Integrate the three authoring choices and rehearse all four templates |
| [E14-T37](./T37-fix-agent-targets.md) | `E14-T35` | `[fix]` Locate writing targets in protected forms without exhausting the model context |
| [E14-T36](./T36-spike-ai-writing.md) | `E14-T37` | `[spike]` Validate real AI writing and review through the desktop |
| [E14-T23](./T23-test-workflow-regression.md) | `E14-T36` | `[test]` Cover the MVP workflow and permission boundaries |
| [E14-T38](./T38-fix-print-fonts.md) | `E14-T23` | `[fix]` Preserve Chinese text on isolated print pages |
| [E14-T39](./T39-fix-library-loading.md) | `E14-T38` | `[fix]` Show library loading before reporting an empty list |
| [E14-T24](./T24-spike-desktop-acceptance.md) | `E14-T39` | `[spike]` Accept the four desktop journeys and their Word outputs |

## Boundaries

- Retain checked native Word material once. Convert only approved writing content. A fill changes only the authorized text or cell. A fixed instruction can move with reflow and stays protected. Reuse the [E12 ownership rules](../../archive/2026-12-E12-multi-body-regions-fullstack/EPIC.md) and preserve existing readers.
- Use current page geometry and revision-bound targets for both human and Agent edits. Refuse ambiguous or stale operations as a whole. Keep originals, drafts, templates, independent documents and their recovery data separate. Keep author-only examples and private assets out of writing, search, recovery, exports and Agent context.
- Defer cases 2 and 6, performance optimization (former E14-T22, now `E15-T01`), automatic OLE conversion, general field and drawing support, advanced row and linked-value editing, and new ordinary editor features. Preserve features already available on existing paths.
- Follow [AGENTS.md](../../../AGENTS.md), the [task protocol](../../README.md) and [desktop gates](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). Use focused PRs, targeted tests and independent review. Keep private material and desktop captures local.

## Exit criteria

1. Complete all four journeys through visible controls. Reopen each master without the working source, create two independent documents, edit and save one, reopen it and export. Check the other document and master are unchanged. Exercise manual editing on all four cases. Complete the real AI journey on at least one of these four approved baselines using non-sensitive values and a model authorized for that input.
2. Verify input-specific fixed content, writable text, example isolation, correct target selection, pagination and usable Word output. Compare equal-content renders against the declared input using the [Word procedure](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#15-local-word-comparisons). Review differences visibly and structurally. Any missing content, wrong value, broken layout, hidden loss or unauthorized change fails. Check changed content separately.
3. A timed budget or an exact pixel count alone does not decide the MVP. Require usable interaction, clear feedback, safe cancellation and no persistent hang, stale edit or data loss. Keep zero-pixel results as evidence when achieved.
4. Require a fresh full verification on the release candidate, independent review and Tier 2 desktop evidence including the twelve smoke journeys, Word and WPS checks, recording, lossless screenshots and highlights before archival. Use the [T24 verdict](./T24-spike-desktop-acceptance.md) for the MVP scope only.

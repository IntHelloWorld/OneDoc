# E16 · OneDoc Next MVP

## Outcome

A writer defines a style template once and uses it to deliver editable Word content from a manual draft, pasted material or reviewed AI output. The [MVP requirements](../../../onedoc-next/MVP.md) define the eight style groups, two global settings and acceptance cases A1 through A6. Use the same small sample and two contrasting presets throughout.

The first product decision point is T02. Demonstrate that the same content can produce two different Word layouts and return to its initial appearance. Keep style changes independent of model calls and document wording.

## Delivery order

| Milestone | Depends on | Demonstrable result | Acceptance |
| --- | --- | --- | --- |
| [E16-T01](./T01-feat-independent-desktop.md) | - | Start OneDoc Next independently and separate content from style | A1 |
| [E16-T02](./T02-feat-word-rendering.md) | `E16-T01` | Render one body under two templates in Word | A2 |
| [E16-T03](./T03-feat-style-templates.md) | `E16-T02` | Create and reuse style templates against a standard sample | A3 |
| [E16-T04](./T04-feat-body-editor.md) | `E16-T03` | Edit, restyle and reopen a document without AI | A4 |
| [E16-T05](./T05-feat-assisted-writing.md) | `E16-T04` | Generate and revise structured content with review | A5 |
| [E16-T06](./T06-feat-word-delivery.md) | `E16-T05` | Deliver editable Word files and formatted clipboard selections | A6 |

Each milestone includes its own tests, necessary documentation and desktop checks. T06 repeats the combined journey. T01 has no upstream Epic dependency.

## Boundaries

- Keep the new product in `onedoc-next/` with independent dependencies, commands, runtime identity, data and verification. The repository retains one task board. Preserve the existing application, its files and its launch commands.
- Refer to the current ordinary DOCX compiler, numbering, rendering, model connection and test cases selectively. Bring across the tests for any migrated behavior. The new directory must stand on its own. No runtime imports, path dependencies, shared mutable state or build artifacts from the existing application.
- Keep the content model separate from the style template. One renderer owns formatting for the sample, manual content and accepted AI proposals. A Word original, region selection, native template shell and PDF element map are outside this workflow.
- Keep examples synthetic. Store private material, secrets and desktop evidence outside Git. No legacy data conversion, removal of old code or change of repository default application is part of this Epic.

## Verification and exit

Follow the [engineering charter](../../../AGENTS.md), [extension guidance](../../../docs/guides/EXTENDING_ONEDOC.md) for any affected existing contracts and [verification guide](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). Use the new project's own checks for its sources. Run the root development selector and full gate as required by the repository. A root pass alone does not establish coverage of a separate app. Keep the new app's automated checks runnable independently.

Use Tier 1 for each visible milestone in its own WebView2 profile. Before archival, complete A1 through A6, independent review, full verification and Tier 2 desktop acceptance with the 12-step smoke checklist, Word and WPS checks, lossless screenshots and a recording under `.agent-acceptance/`. Exercise existing-app checklist items against the existing app. Verify the new product against its own scope, using Word as the layout reference. Record any WPS differences. Recheck both an isolated build and coexistence. Provide a short walkthrough of the accepted output.

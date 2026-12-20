# E12 · Independent writing on both sides of protected content

## Goal

In one section of a proposal, a writer explains how work packages relate, reads protected numbered instructions and expands the entries below. Both sides can grow into paragraphs, headings, tables and pictures. The instructions may move to another page as the document reflows. Writers and Agents must preserve their content, formatting, anchors and position in document order, except for declared values.

[E11](../../archive/2026-12-E11-studio-nle-zoning-and-route-a-persistence/EPIC.md) supplies the single-body baseline. [E14-T02](../E14-direct-template-authoring/T02-spike-authoring-cases.md#decision-on-protected-interior-writing) establishes why a field, repeatable row or single body cannot express this job. E12 owns the validated engine, the continuous writing experience and independent acceptance. [E14-T21](../E14-direct-template-authoring/T21-feat-interior-locks.md) connects the author's paragraph-strip gesture after E12. Keep the current Studio refusal until that integration. No manual zoning screen, mandatory names or second apparent slot.

## Delivery order

1. **Decide before coding.** T01 is the sole entry point. Obtain independent approval of a dedicated ADR and record it before implementing anything. The review must resolve alternatives, identity, ordering, boundaries, migration, rollback, authorization and output. A plan or a feasibility verdict cannot substitute for approval.
2. **Prove persistence.** T02 defines common checks. Master projection and ODXML can then proceed separately. T05 combines them in the native container. T06 exercises actual older readers on emitted files before any desktop exposure. No-Go keeps the path closed until correction and successful replay.
3. **Prove writing and output.** Internal Word assembly can start from T05 in parallel with compatibility checks. After T06 use validated synthetic documents to exercise opening, recovery, edits, review and output. Each unverified operation must explicitly refuse the new input. No route may flatten a document, guess a target or strip the protection to make an operation work.
4. **Deliver the independent workflow.** Check Agent tools and the writer before enabling new-document creation from validated masters. Finish with repeatable automation and desktop acceptance. E12 needs no unfinished E14 task. Coordinate overlapping files with E14-T14 through T20. Those tasks retain page controls, author-only examples and proofs, form and table operations and their Agent actions.

| Task | Depends on | Deliverable |
| --- | --- | --- |
| [E12-T01](./T01-docs-writing-contract.md) | `E11`, `E14-T02` | `[docs]` Decide how separated writing areas survive edits and upgrades |
| [E12-T02](./T02-feat-writing-ownership.md) | `E12-T01` | `[feat]` Validate ordered ownership and whole transactions in Rust and TypeScript |
| [E12-T03](./T03-feat-master-projection.md) | `E12-T02` | `[feat]` Round-trip the master and derive a writing-only snapshot |
| [E12-T04](./T04-feat-odxml-roundtrip.md) | `E12-T02` | `[feat]` Preserve ownership through the Rust and TypeScript ODXML codecs |
| [E12-T05](./T05-feat-document-package.md) | `E12-T03`, `E12-T04` | `[feat]` Validate protected packages and guard native file replacement |
| [E12-T06](./T06-spike-reader-compatibility.md) | `E12-T05` | `[spike]` Prove compatibility against actual earlier readers |
| [E12-T07](./T07-feat-save-recovery.md) | `E12-T06` | `[feat]` Bind opening, saving and recovery to the checked writing instance |
| [E12-T08](./T08-feat-edit-transactions.md) | `E12-T07` | `[feat]` Keep editing, source reconciliation and history inside the chosen span |
| [E12-T09](./T09-feat-review-targets.md) | `E12-T08` | `[feat]` Keep partial and chained reviews bound to their original targets |
| [E12-T10](./T10-feat-word-assembly.md) | `E12-T05` | `[feat]` Compile the ordered document and record physical Word ownership |
| [E12-T11](./T11-feat-numbering-contents.md) | `E12-T10` | `[feat]` Resolve heading numbers, references and contents across locks |
| [E12-T12](./T12-feat-preview-export.md) | `E12-T08`, `E12-T11` | `[feat]` Use the verified projection for preview, Word export, PDF and printing |
| [E12-T13](./T13-feat-tracked-export.md) | `E12-T09`, `E12-T11` | `[feat]` Align tracked revisions within each verified owner |
| [E12-T14](./T14-feat-agent-targets.md) | `E12-T09`, `E12-T12`, `E12-T13` | `[feat]` Bind Agent discovery, edits and batches to the allowed writing target |
| [E12-T15](./T15-feat-continuous-writer.md) | `E12-T09`, `E12-T12` | `[feat]` Make protected boundaries usable in one continuous writer |
| [E12-T16](./T16-feat-detached-creation.md) | `E12-T06`, `E12-T14`, `E12-T15` | `[feat]` Create independent documents and guard template updates |
| [E12-T17](./T17-test-workflow-regression.md) | `E12-T16` | `[test]` Lock the end-to-end writing and compatibility matrix |
| [E12-T18](./T18-spike-desktop-acceptance.md) | `E12-T17` | `[spike]` Verify detached writing and Word output on the release candidate |

## Shared acceptance cases

Use synthetic, reproducible fixtures built through the approved contract. Keep an independent expectation for ordered owners, protected objects, field references, live assets and logical-to-physical output. Exercise both legal and refused actions.

| Case | Required observation |
| --- | --- |
| Same section, one fixed instruction | Insert on either side and grow the first span across a page. Change the later heading and reorder its paragraphs. The instruction remains present once, between the same two targets. |
| Two locks, three writable spans | Use identical labels and text across distinct owners, an empty boundary, fixed outer content, a table, anchored art and linked values. Editing the middle preserves both neighbors. Refuse a move across a lock even when fixed bytes are identical. |
| Layout change only | A page break, section, header change or blank line creates no target. Respect actual section inheritance and numbering. |
| Detached instances | Create A and B from one master. Edit A without the source or library. Verify B and the master are unchanged. Author-only text, assets and source packages stay out of writing data, history, search, recovery, Agent context and output. |
| Invalid transaction | Stale, mixed, forged or ambiguous input leaves the prior document, selection, history, assets, pending diff and files intact. Test a stale accept after undo to equal text. |
| Compatibility | Ordinary, single-slot, fixed-edge and inline-field controls retain their existing encoding, behavior and outline. Unsupported readers refuse incompatible packages before a destructive round trip. |

## Engineering boundaries

- Use one ownership contract with matching Rust and TypeScript decisions. Validate at native trust boundaries against checked bytes. Preserve exact template and writing revisions, supported capabilities, asset reachability and atomic publication. A page, title, block ordinal or text match alone never grants permission.
- Follow [AGENTS.md](../../../AGENTS.md), the [extension guide](../../../docs/guides/EXTENDING_ONEDOC.md) and [task protocol](../../README.md). Preserve the style hash, ZIP limits, sixteen profile-less fixtures, single-body `w:body` order and redline correspondence. Maintain exhaustive dispatch, layer boundaries, zero-null IPC, typed Agent registry and package safety. Serialize shared files.
- For each single-type change include focused tests, required owning specifications and independent review. Use the [board](../../BOARD.md) for status. A spike persists only its textual results, decision and required planning revisions. Keep private material and evidence local.

## Exit criteria

1. Complete all tasks and replay the matrix on the verified candidate. Use the desktop with a seeded master through ordinary document creation, editing, source, undo, mixed paste, Agent proposal and acceptance, recovery, save and reopen. No new authoring gesture is needed.
2. Confirm both sides and the fixed instructions in preview, Word, PDF and tracked Word output. Inspect actual printed references, section numbering and correspondence when accepting and rejecting revisions. Recheck earlier readers and preserve the original files.
3. Require independent review, `npm run verify`, targeted Tier 1 for affected flows and [Tier 2](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev) with the twelve smoke journeys, Word and WPS, recording and lossless PNGs. Present highlights before archival. At archival retarget task links, preserve the tested contract for E14-T21 and keep its other prerequisites intact.

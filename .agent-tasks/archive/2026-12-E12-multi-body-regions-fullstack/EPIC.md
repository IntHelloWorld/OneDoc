# E12 · Independent writing on both sides of protected content

## Goal

In one section of a proposal, a writer explains how work packages relate, reads protected numbered instructions and expands the entries below. Both sides can grow into paragraphs, headings, tables and pictures. The instructions may move to another page as the document reflows. Writers and Agents must preserve their content, formatting, anchors and position in document order, except for declared values.

[E11](../2026-12-E11-studio-nle-zoning-and-route-a-persistence/EPIC.md) supplies the single-body baseline. [E14-T02](../../active/E14-direct-template-authoring/T02-spike-authoring-cases.md#decision-on-protected-interior-writing) establishes why a field, repeatable row or single body cannot express this job. E12 owns the validated engine, the continuous writing experience and independent acceptance. [E14-T21](../../active/E14-direct-template-authoring/T21-feat-interior-locks.md) connects the author's paragraph-strip gesture after E12. Keep the current Studio refusal until that integration. No manual zoning screen, mandatory names or second apparent slot.

## Delivery order

1. **Decide before coding.** T01 is the sole entry point. Obtain independent approval of a dedicated ADR and record it before implementing anything. The review must resolve alternatives, identity, ordering, boundaries, migration, rollback, authorization and output. A plan or a feasibility verdict cannot substitute for approval.
2. **Prove persistence and compatibility.** T02 binds ownership to the ODXML model. T03 derives the writing snapshot. T04 must prove that earlier readers refuse incompatible packages and preserve the original bytes before desktop integration. Record the compatibility decision with the persistence results.
3. **Prove writing and output.** After T04, the save and recovery work in T05 can proceed alongside Word compilation in T07. T06 covers editing and review. T08 depends on T06 and T07. Use validated synthetic documents and refuse unsupported operations without flattening content, guessing targets or stripping protection.
4. **Deliver the independent workflow.** T10 covers Agent operations and T11 the continuous writer. T12 connects template reuse and closes gaps in cross-module regression tests. T13 repeats the compatibility checks and verifies the desktop and Word workflow. Coordinate shared files with E14-T14 through E14-T20. Their page controls, examples, proofs, form and table actions remain in E14. E12 can finish independently.

| Task | Depends on | Deliverable |
| --- | --- | --- |
| [E12-T01](./T01-docs-writing-contract.md) | `E11`, `E14-T02` | `[docs]` Decide how separated writing areas survive edits and upgrades |
| [E12-T02](./T02-feat-ownership-odxml.md) | `E12-T01` | `[feat]` Validate writing ownership and preserve it through ODXML |
| [E12-T03](./T03-feat-master-projection.md) | `E12-T02` | `[feat]` Round-trip the master and derive a writing-only snapshot |
| [E12-T04](./T04-feat-document-compatibility.md) | `E12-T02`, `E12-T03` | `[feat]` Persist protected documents and verify compatibility with older readers |
| [E12-T05](./T05-feat-save-recovery.md) | `E12-T04` | `[feat]` Bind opening, saving and recovery to the checked writing instance |
| [E12-T06](./T06-feat-editing-review.md) | `E12-T05` | `[feat]` Validate edits, undo and proposed changes against the same writing boundaries |
| [E12-T07](./T07-feat-word-assembly.md) | `E12-T04` | `[feat]` Compile Word content, numbering and linked contents in document order |
| [E12-T08](./T08-feat-preview-export.md) | `E12-T06`, `E12-T07` | `[feat]` Use the verified projection for preview, Word export, PDF and printing |
| [E12-T10](./T10-feat-agent-targets.md) | `E12-T06`, `E12-T08` | `[feat]` Bind Agent discovery, edits and batches to the allowed writing target |
| [E12-T11](./T11-feat-continuous-writer.md) | `E12-T06`, `E12-T08` | `[feat]` Make protected boundaries usable in one continuous writer |
| [E12-T12](./T12-feat-template-reuse.md) | `E12-T04`, `E12-T10`, `E12-T11` | `[feat]` Create independent documents and test the full template workflow |
| [E12-T13](./T13-spike-desktop-acceptance.md) | `E12-T12` | `[spike]` Verify detached writing and Word output on the release candidate |

## Deferred scope

Word Track Changes export for multiple writable spans is deferred. Keep T09 reserved and preserve the other task IDs. Ordinary Word and PDF output, undo and in-app review of Agent proposals remain in scope. Preserve the existing single-body revision export.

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
2. Confirm both sides and the fixed instructions in preview, ordinary Word output and PDF. Inspect printed references and section numbering. Use a supported single-body document for the existing Track Changes smoke check. Recheck earlier readers and preserve the original files.
3. Require independent review, `npm run verify`, targeted Tier 1 for affected flows and [Tier 2](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev) with the twelve smoke journeys, Word and WPS, recording and lossless PNGs. Present highlights before archival. At archival retarget task links, preserve the tested contract for E14-T21 and keep its other prerequisites intact.

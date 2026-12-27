# ADR-0019 · Select writing regions before converting a Word document

- **Status** Accepted. One or more selected writing spans can retain checked native paragraphs, tables and section boundaries. Releasing native content and authorizing exceptions remain planned.
- **Date** 2026-12
- **Partially supersedes** [ADR-0015](./0015-direct-template-authoring.md) on the scope and order of conversion for an explicitly chosen source range.
- **Related specifications** [Studio workflow](../specs/TEMPLATE_AUTHORING.md), [Word packaging](../specs/STYLE_AND_OOXML.md), [writing documents](../specs/OD_FORMAT_AND_ODXML.md)

## Context

A designer needs writers to revise a proposal summary. A complex table precedes it and a declaration follows it. The table may print faithfully in Word yet have no editable equivalent in OneDoc. Requiring full conversion makes the summary inaccessible. Automatically fixing everything that fails conversion would let an importer decide the writer's permissions. Keeping the entire source would also retain material the author may later remove.

## Decision

Keep unmarked authoring for supported documents. Offer an explicit choice in the same Studio to open selected material for writing and keep the rest fixed. In this workflow **native** means Word content that the package reader validates, sanitizes and can reproduce with all required dependencies. Only approved writing spans enter the ordinary editor. Keep its existing vocabulary.

### Review before conversion

1. Pin a checked, immutable source in a private session. Render its Word reference directly. The author can choose this route before attempting ordinary conversion. A failure on the ordinary route grants no permissions.
2. Use the paragraph strip and verified page hits to propose complete top-level children in source order. Bind the proposal to the session, source digest, field revision, view, print generation and matching PDF and geometry. A page number, label or rectangle cannot identify content on its own. Keep both ends of a split paragraph together. Include blank paragraphs, entire tables and anchors with all their objects.
3. The native reader rechecks both cuts and every intervening child against the pinned bytes. Reject gaps, ambiguous ownership, partial fields or bookmarks and unresolved links. A proposed adjustment needs its own review. Show the writing span, both fixed sides and affected dependencies. Require explicit confirmation of the whole partition before replacing the draft. An inspection hit alone cannot authorize an edit, lock or save.
4. Recheck the exact reviewed input and its revision on confirmation. Discard late replies and retire evidence on source replacement, cancellation, view change or a superseding print. A changed source needs a fresh review. Commit a successful conversion as one draft operation. Undo and redo restore content, owners, bindings and assets together at a fresh revision. After any change, remap surviving identities before enabling another action.

An explicitly retained selection is a session-local record of a verified cut. It can survive navigation within the same source and rendering environment. It cannot approve a draft. Review the full set on the latest mapped print and recheck the same ordered result on confirmation. Discarding the final review leaves the individually retained cuts available for correction. Discarding any referenced cut invalidates that pending review.

### One writing span

Use the checked [native shell](./0011-odtpl-unified-template-and-studio.md) machinery for the fixed prefix, a single insertion point and the fixed suffix. Convert just the approved children with the ordinary converter and its strict round trip. Keep the writable starting text and media, including significant whitespace. Give each editable object a stable ID. Record the placement of every retained object exactly once. A typed copy in the span and the same text left behind in the shell would print twice.

Resolve styles, numbering, fonts, story links, bookmarks, field targets, drawings and media across both cuts. Validate each retained part, relationship type, target and content type. Rebuild the exact reachable inventory within existing package budgets. Preserve shared dependencies once. Never attach the source archive, a path back to it or arbitrary XML fragments. Restrict fields to supported safe instructions and resolve their targets after edits. Reject missing resources, unsupported transformations and changes to shared styles that would alter protected material. Explain the offending location before publication.

Reusing the slot does not license a new meaning for an old format.

| Existing contract | Compatibility rule |
| --- | --- |
| Legacy templates | Keep explicit zoning, body removal and heading-only skeleton rules. A slot by itself cannot restore arbitrary initial paragraphs. |
| [Direct masters](../specs/STYLE_AND_OOXML.md#direct-authoring-masters) and protected writing | Keep the current v3 purpose checks and the direct master's style-only shell. Its typed fixed edges cannot carry arbitrary native regions. |
| [Multi-body masters and snapshots](../specs/STYLE_AND_OOXML.md#multi-body-masters-and-snapshots) | Preserve v4 typed owners, policy, capabilities and exact inventory. Existing documents keep their original reader and writer. |

Test master and writing formats separately. Reuse an existing format only if its unchanged reader and writer preserve every required property and enforce every permission on reopen. A master combining native sides with editable starting blocks beyond those guarantees needs a separately versioned contract. Require explicit purpose, version and capabilities for new representations, including a new writing format when necessary. Prove that older readers refuse unsupported packages without modifying them. Reject missing or unknown capabilities, stale snapshots and incompatible upgrades before recovery, Agent access or replacement. Never silently downgrade.

**Single-slot implementation.** The v3 master explicitly opts into `nativeSlotVersion: 1`. It contains only the selected ordinary initial blocks and a checked v2 `direct_writing` shell with a physical `bodyTag`. A detached document uses the protected manifest with the sole capability `native-slot-v1`. Its disk-only `nativeSlotRevision` binds the exact embedded writing shell. A missing shell, different revision, unsupported capability or inconsistent slot fails before the editable document opens. This preserves the existing ordinary document vocabulary and prevents a reader from silently dropping the fixed material. The [package specification](../specs/STYLE_AND_OOXML.md#direct-authoring-masters) describes the supported grammar and the older readers' rejection paths.

**Several-span implementation.** [Version 5](../specs/STYLE_AND_OOXML.md#multi-body-masters-and-snapshots) adds a separately checked native carrier to the owner model. Use it only after the author confirms at least two writing spans separated by fixed content. Keep one physical slot at the first span and retain the remaining fixed children in order. Bind their exact XML to the fixed owners and expose immutable text views in the existing document vocabulary. Substitute the retained children in one ordered Word assembly. A detached [schema 2 document](../specs/OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans) requires both the multi-body and native-regions capabilities. A v4 reader cannot interpret the new snapshot as ordinary typed owners. Correct the selection before acceptance or undo it as a unit. Changes to fixed content and the owner partition require a fresh source review.

### Deliver additional permissions independently

- **Sections.** Keep physical sections independent of writing owners. Preserve ordered carriers, adjacent boundaries, margins, orientation, borders, breaks, numbering restarts and each header and footer variant. For a linked footer, retain the preceding provider and the link across a paginating edit. Preserve an explicit replacement even if it prints identically. The single-slot writer validates the physical join against the reconstructed template and reuses both carriers without injecting a closing paragraph. Test the active section, linked stories and pagination in Word. Refuse unsupported crossings.
- **Several spans.** A fixed instruction between two narratives requires a versioned representation for native material. Apply [the existing owner rules](./0017-multi-body-writing.md) for stable identities, order and independent edits. Both narratives may grow in one section. The instruction may reflow but keeps its position between them. Review fixing, opening, resizing and releasing against the current draft. A release must convert the affected material without loss. Preserve the previous state if it cannot.
- **Exceptions.** Authorize only reviewed [linked occurrences](./0016-inline-writing-fields.md), cell origins and [pattern rows](./0018-repeatable-form-rows.md) at checked native locations. Protect surrounding runs, paragraph separators, merged continuations, totals and undeclared columns. Apply linked values atomically. Adding data to an approved table and creating an independent table remain separate operations.

### Independent proofs, storage and recovery

Publish a master only after reopening the candidate bytes and verifying ownership, order, dependencies and both proof inputs. Under the write guard, recheck the expected package revision, pin the previous version and replace atomically. Cancellation or failure preserves the original, the current draft and the library entry. Reopening uses only the saved master. Creation assigns fresh writing identities and binds a separate writing snapshot. Keep master, snapshot and acknowledged disk revisions distinct.

The complete proof uses the actual master with approved examples and representative values. The starting proof and creation share one projection. Until native examples can be isolated, refuse that assignment. Remove sample-only content, proof values, relationships, private resources, previews and stale caches before building any writing state. Retain live shared resources and a styled start in each empty writable owner. Rebuild live references, numbering, contents and pagination. Reject dangling dependencies. Audit shared masters for retained private material.

Validate the same permissions and revisions on human edits, Agent proposals and acceptance, undo, recovery, save and export. Reject an entire mixed operation on any violation. A recovery draft cannot change ownership or supply a missing writing snapshot. Test text and binary sentinels through detached files, history, workspace search, Agent context and tools, recovery, previews and exports. Keep private proof files and the original outside the writing package.

## Consequences

Each stage must refuse unsupported combinations. Audit a useful range and its dependencies in each of the six unchanged inputs independently. Never activate, embed or conceal an OLE payload, macro or external dependency. An existing preview of an embedded object is insufficient. Only a separately reviewed, independently validated passive representation with proven fidelity can qualify. Without one the case remains blocked.

Verify the summary example with the working source removed. Compare unchanged exports with stable double Word references at 144 DPI, requiring identical geometry and zero changed pixels on every page. Then lengthen the summary, recover, reopen and export again. Check the declaration, linked footer, native table and both sides of any interior lock after reflow. Measure actual edits on both designated layouts. A reference view or a safe refusal cannot count as a successful detached export.

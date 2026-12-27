# ADR-0015 · Editable template masters and selection on Word pages

- **Status** Accepted
- **Superseded by ADR-0019** in part. Authoring items 2–4 change only when the author [chooses writing regions before conversion](./0019-hybrid-template-authoring.md). Existing direct masters retain their contract.
- **Superseded by ADR-0017** in part. Authoring item 4, per-owner empty starts, the single-body restriction and the v3 envelope change only for [multi-body writing](./0017-multi-body-writing.md).
- **Date** 2026-12
- **Partially supersedes** [ADR-0011](./0011-odtpl-unified-template-and-studio.md) for direct authoring only. The new master version, content retention and proof choices replace the corresponding assumptions in sections 1, 4 and 6.
- **Related decisions** [Document storage](./0007-od-zip-container-and-odxml.md), [tracked export](./0009-lossless-docx-patcher-and-redline.md), [file safety](./0010-security-boundaries-and-image-policy.md), [template packaging](./0011-odtpl-unified-template-and-studio.md) and [passive artwork](./0014-passive-body-artwork.md)
- **Contracts** [Author experience](../specs/TEMPLATE_AUTHORING.md), [Word and templates](../specs/STYLE_AND_OOXML.md), [ODXML](../specs/OD_FORMAT_AND_ODXML.md), [rendering and IPC](../specs/IPC_AND_SIDECAR_RPC.md), [Agent operations](../specs/AGENT_TOOLS_AND_LINTER.md) and [application state](../architecture/FRONTEND_AND_STATE.md)

## Context

A letter should open as editable material and survive an unmarked save. A course paper can instead have a protected cover, two occurrences of an author's name and a sample chapter containing pictures and a table. The designer needs the chapter to judge page layout. A writer should start with the cover, blank values and a place to type.

The existing single-slot workflow removes the chosen body from the shell. Its initial outline accepts headings only. Its inspection result can omit a table, a blank paragraph or a contents field. The creation path can embed the entire resolved template. Simply widening the outline or copying the inspection result would lose content or send examples into writing files.

A second issue is identity. An insertion coordinate can miss a centered image, a marker for a space can overlap its neighbor and a native time field can change pixels without a change to source bytes. Geometry and permission therefore require separate checks.

## Decision

Adopt a versioned authoring master and build a separate writing document from allowed content. Bind each page to a specific render of one view. This is the implementation contract for the [planned experience](../specs/TEMPLATE_AUTHORING.md). The linked specifications continue to describe shipped behavior until each change lands.

### Authoring and persistence

1. **Open an immutable reference.** Validate an isolated copy under the current Word intake policy. Pin its bytes for the session. A later change at the path cannot silently replace them. Reattachment requires review. The source path and original archive never become dependencies of a saved template.
2. **Create a private draft.** Use an explicit direct-authoring operation. Missing legacy zoning input keeps its current validation. Account for each source child in order, its effective formatting, significant whitespace, section inheritance, field boundaries, objects and required relationships. Record the correspondence to typed draft elements or a verified structural transformation such as a live contents field. Reject unsupported active content at intake. A skipped table, uncertain conversion, lost blank or unresolved picture blocks the affected save with a location and reason. An inspection warning alone cannot prove preservation.
3. **Default to ordinary content.** Assign stable identities to draft objects independent of text, position and page. Every supported ordinary element starts editable. Preserve literal text, including apparent placeholder syntax, until the author assigns meaning. Never infer locks, field links or roles from layout. A whole table is one range unit. A split paragraph is one paragraph. An anchor and its objects travel together. Keep section properties with the material they govern.
4. **Persist an independent master.** Use a sanitized single-slot `.odtpl` with one managed `urn:onedoc:template:v3` root, `metaVersion=3`, matching managed document properties and an explicit authoring purpose. Its typed content model stores the ordered editable elements, author-only samples, stable anchors, purposes and permitted exceptions. Resolve fixed content through its validated shell locations. Each stored object has one authoritative representation. Keep binary media as bounded, typed internal parts, referenced by identity. No embedded source archive, arbitrary XML fragments, paths or executable objects. Keep the existing metadata and whole-package budgets including the 2 MiB managed XML, 8 MiB archive and 64 entry limits. Reject an over-budget draft before replacement.
5. **Commit after validation.** Check identity uniqueness, ownership, section and range legality, asset reachability and types, permitted references, layout compatibility and package limits. Reopen the prospective bytes and verify the same content and bindings. Under the per-template write lock compare the expected whole-package revision, pin the prior revision and publish atomically. A conflict leaves the draft intact for review or Save As. A failed pin, validation, write or cancel preserves the previous master. Explicitly separate updating the library from upgrading an open document.

The author sees retained sample text, values and assets before saving or sharing. Replacing a private sample with neutral headings, prose, picture, caption or table is a reversible draft edit. Audit the actual outgoing bytes, including properties, relationships, headers, alternative representations, thumbnails and cached field text. Sharing a master can disclose all retained examples.

### One draft, two proofs and a detached document

| Consumer | Input | Lifetime |
| --- | --- | --- |
| Author and complete proof | Ordered draft with samples and representative values. Render with the normal compiler and the selected page setup. | Private session and explicitly saved master. |
| Starting proof | The same validated construction used for new documents with initial values and live content only. | Disposable rendering input. |
| New document | Fresh document and block identities, editable ordinary content, a writing-only shell, permitted values, styles and reachable assets. | Independent `.od` with its own history, recovery and subsequent edits. |

Use one deterministic projection for the starting proof and creation. Freeze the draft revision and numbering choice. Remove examples before resolving field values, rebuilding the surviving section chain, contents, bookmarks, numbering and pagination. An empty or example-only body receives one writable paragraph with the chosen style. Preserve surviving references to shared media. Rebuild part relationships and asset names from live owners. Reject a dangling dependency or unrepresentable boundary. Never repair it by reintroducing a sample. Fresh instance IDs may differ between runs. Logical content and rendering must agree.

Construct the writing snapshot from an allowlist. Copy approved fixed stories, layout data, styles, field definitions and permitted exceptions. Materialize ordinary content once in the document body. Omit the authoring graph, sample assets, proof values, source clues and stale caches. Do this before creating or publishing any writing state, including undo records, recovery, indexes, counts, diffs, file previews, Agent prompts and tool responses. Regenerate numbering diagnostics from live or neutral content so a comparison label cannot retain an example heading. Keep private proof files outside the workspace and writing tool scope. Verify both workspace search and direct tool reads of known proof locations refuse access. Scanner exclusion alone is insufficient. Test unique text and binary sentinels in the complete proof and their absence from all writing outputs, including corrupt-source diagnostics, proposed edits and tracked exports.

Keep the full master revision for authoring conflicts and a separate exact revision for the validated writing snapshot. Bind the latter to its template ID and purpose. On ordinary save, Save As, numbering changes, render, export, upgrade and recovery, verify the expected writing bytes. A matching ID or `shellHash` alone cannot authorize inheritance or resolution from a pin. Never resolve an authoring master as an embedded `template.dotx`. Opening an upgrade shows a diff and requires confirmation. Preserve existing body edits and field values, and refuse unresolved migrations.

### Author intent and write validation

- An author can change purposes, release a fixed range or edit a template in its own history. Show the exact affected objects and bindings before resolving conflicting assignments. Keep or explicitly remove affected exceptions in the same undo step. A canceled action changes nothing. Undo and redo restore dependent structure, assets and valid selection together and advance the live revision to invalidate stale work.
- Protect fixed material against removal, movement, formatting changes and indirect changes through shared styles or section settings. Normal reflow is legal. The first contract permits one continuous writable body with fixed material at either end. A sanitizer cannot create a second body by omitting content. Blocking a request to protect instructions between two independent writable sequences is mandatory until a dedicated multi-body decision and implementation cover storage, editing, the Agent and both exports. Page and section breaks confer no permissions.
- Give each field a stable definition ID and each occurrence a distinct anchor. Equal labels remain independent until explicitly linked. A write updates all bound values atomically. Blank or explicitly chosen initial values are separate from proof-only examples. Check the exact text span or insertion point, preserve neighboring runs and refuse a split through a field or linked structure.
- A fixed form exposes only approved cell origins and content types. Merged continuations are never independent targets. A repeat rule identifies the table, pattern, insertion boundary, fixed columns and allowed cells. New rows use fresh identities, empty or declared defaults and validated layout. Reject a merge across that boundary. An independent table style contains formatting and dimension rules only. New headers, data and identities come from the creation request. Reject incompatible widths before insertion. Capturing a style leaves the source permissions unchanged.
- Resolve a human edit or Agent proposal against the same authoritative document identity, content revision, writing snapshot, target and operation. Validate the proposed result as a whole, including ownership, order and relationships. Apply this to typing, paste, deletion, bulk replacement, source reconciliation, styling, undo, recovery, persistence and every diff acceptance. Revalidate on commit after asynchronous work. Retain existing Agent optimistic checks. Reject stale, ambiguous or mixed operations as a unit with a precise reason and unchanged history. UI visibility and prompt text cannot grant permission.

### Word pages and target confidence

A page result carries the session, document, revision, content view, actual engine and render identity, physical page, page box, origin and rotation. Bind the render identity to immutable output and its layout data under the same inputs and renderer settings. Replace it on refresh, even for identical source bytes. Treat volatile fields as a cache invalidation risk. Pair the map and pixels before enabling selection. If separate queries cannot prove agreement, show the page for inspection only.

Use one immutable pagination generation for pages proven to share the same compiled input, layout and Word pagination. Each page within it has its own output and map identity. A raster may appear before its map as inspection only. Separately exported pages require proof of compatible pagination before a joint selection. A field update that can change flow invalidates the generation. A replacement of a single output invalidates all gestures using that output.

Only the active authoring view of a current Word render can supply a mutation target. References, either proof and other engines remain inspection-only. For forward or reverse cross-page selection, verify every included page and logical fragment against one generation, with a prepared map for each page. Cancel on a missing or replaced member, changed session or document, or incompatible generation, even at equal revision. Recheck the captured identities and complete ordered interval when committing the action.

Use isolated workers. Request the visible page before scanning the document, prepare neighbors within a bounded cache, coalesce identical requests and discard canceled or obsolete results. Retain the last successful page with a visible stale indication during refresh or failure. It cannot accept edits. Only a current Word result establishes Word appearance. Identify unavailable engines and approximate views explicitly.

For each compiled view, associate the emission ledger and fixed stories with current logical IDs. Account for inserted, removed and transformed content before mapping Word story and range offsets to actual PDF glyphs, cell grid origins and visible object bounds. A reference anchor cannot locate a freshly inserted block. Keep this correspondence outside the printable content. Store local text positions with an explicit conversion between Word positions, UTF-16 offsets and document text boundaries. Refuse offsets inside a surrogate pair, grapheme or indivisible structure. Preserve all fragments for a logical target. Resolve a pointer through the current page transform including scroll, zoom and device scale. Capture the transform generation for each gesture. Recompute offsets on ordinary scrolling and cancel on a changed zoom, device scale, view, render or revision.

| Evidence | Allowed response |
| --- | --- |
| One verified glyph span, paragraph interval, cell interior or object with matching owner | Offer the actions allowed for that logical target. Recheck permission and revision at commit. |
| Verified owner but uncertain position, border, space run or nonprinting mark | Show the owner or structural hint. Require explicit selection in a focused editor before applying a precise change. |
| Missing, overlapping or conflicting evidence, unprepared page or obsolete reply | Refuse the hit and allow a retry. Never select the nearest neighbor. |

Distinguish manual breaks, cell ends, tabs and paragraph properties using document structure. A printed label, automatic wrap, tab stop or page change supplies no inserted character. Hide overlays from both proofs and all exports. Hover, drag and zoom use local geometry and leave history untouched. Commit a focused edit once, invalidate affected and downstream pagination, then restore a surviving logical anchor only after remapping. A deleted or ambiguous anchor clears the selection.

### Compatibility and ownership

Preserve [ADR-0011](./0011-odtpl-unified-template-and-studio.md) for legacy templates, including heading-only skeletons, snippet restrictions, explicit slot meaning, per-package concurrency and sanitization. Keep legacy readers and writers on their existing versions. Direct authoring uses its own required namespace and version. Reject unknown purposes, missing or inconsistent metadata, duplicate managed parts and unsupported capabilities. Every import, edit-copy, refresh, rebake and export must preserve the selected contract or fail without replacement. An older reader must reject the new master. Test this against the old reader.

Choose the outer writing format before publication.

- A direct master may produce the existing [document format](../specs/OD_FORMAT_AND_ODXML.md) only when the full result is legacy-readable. If it needs a native shell, reconstruct a sanitized v2 shell with existing semantics and verify it with the legacy reader. No v3 data or new permission semantics may accompany that format.
- A v3 writing shell or a policy that older writers cannot enforce requires a distinct `manifest.format` value rejected by prior readers, a supported version and a closed set of required capabilities. Require a writing purpose in the embedded v3 metadata, with the policy and bindings validated against the live content. A v3 writing snapshot carries no author content and cannot be reopened as an authoring master.
- Reject authoring-purpose bytes in `template.dotx` on every read, inherit, migration, save, render and export path, including an archive claiming the legacy outer format. A missing purpose on a v3 payload or a purpose mismatch is an error.

Prove compatibility before enabling the path. A higher positive schema number alone still passes the existing format check. An unreadable embedded template can currently degrade to a warning. For a capability-dependent file, a missing or invalid snapshot or policy must stop opening before lenient source recovery, Agent access or rewrite. Test unsupported-reader refusal and byte preservation separately. Reserve the multiple-body format for its own decision.

Under the native write guard, recheck source and existing destination identity, outer format, required policy, embedded purpose and expected disk revision before replacement. Do this for legacy entry points, Save As, autosave and recovery as well as explicit save. A newly created file requires exclusive creation. An incompatible or externally replaced destination must survive byte-for-byte. Checking an old reader's open failure does not establish protection from an independent older writer overwriting a path. Test the latter risk separately and never promise file-system protection against other programs.

Keep the current style fingerprint, ZIP limits, sixteen profile-less fixtures, body emission order and tracked-export correspondence. Validate at native trust boundaries. Orchestrate inspection, compilation and package conversion above the format and compiler layers without coupling them. Typed IPC and Agent changes land with their own contracts and tests.

## Consequences

A master can retain sensitive material and therefore needs explicit disclosure and a separately validated writing projection. Some inputs will be inspectable without being safely editable. The extra conversion and remapping work occurs at commit or on demand. Interaction with prepared pages requires no Word call.

Before enabling each route, exercise the following cases alongside [desktop and Word verification](../guides/DEVELOPMENT_AND_TESTING.md).

1. Save an unmarked letter, remove access to the source and reopen. Create two documents. Editing one leaves its sibling and master unchanged.
2. Protect a cover, link a name and make a chapter example-only. Cancel a conflicting change, then confirm and undo it. Compare the complete proof with the starting proof and the detached empty start. Inspect shared and sample-only assets separately.
3. Replace the library master externally between preview and save. Reject the stale save, retain the draft and require an explicit review before upgrading an existing document.
4. Move a repeated phrase to a new page with an earlier edit. Refuse the old hit, an uncertain space and a pending mixed Agent proposal crossing the fixed cover. Verify the fresh target and unchanged protected content after save, recovery and both exports.

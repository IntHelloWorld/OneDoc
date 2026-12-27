# OneDoc `.od` Container & ODXML Specification

The [source range review](./IPC_AND_SIDECAR_RPC.md#studio-word-pages) uses transient physical child indices. A review neither creates an ODXML object nor grants a writer permission. Its page evidence is never serialized into an `.od` file.

> This document is the **Single Source of Truth (SSOT)** for the `.od` semantic document package format and constrained XHTML document body (`doc.xml` / ODXML), verified against [models/document.rs](../../src-tauri/src/models/document.rs), [od_format/mod.rs](../../src-tauri/src/od_format/mod.rs), [document.ts](../../src/types/document.ts), [odxml/index.ts](../../src/lib/odxml/index.ts), and [imagePolicy.ts](../../src/lib/imagePolicy.ts). Styling contracts and OOXML compilation rules live in [STYLE_AND_OOXML.md](./STYLE_AND_OOXML.md).

---

## 1. `.od` ZIP Container, Deterministic Packaging & Security Limits

### 1.1 Format Version & ZIP Entry Layout

An `.od` file is a standard ZIP archive. Ordinary documents use `OD_FORMAT = "onedoc-document"` and `OD_SCHEMA_VERSION = 1`. [Protected documents](#16-fixed-edges-and-one-writable-body) use a separate required format. The Rust writer (`od_format::write_od_file_with_options`) MUST store entries in **strict lexicographical path order** using a `BTreeMap` with a fixed timestamp **`2026-01-01T00:00:00`** (`DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0)`), guaranteeing byte-deterministic output across repeated saves of identical content:

| ZIP Entry Path (Lexicographical) | Requirement | Compression | Format & Role |
| :--- | :---: | :---: | :--- |
| `assets/<sha256_16>.<ext>` | Conditional | `Deflated` | Embedded raster image binaries, deduplicated by the first 16 lowercase hex chars of content SHA-256 |
| `doc.xml` | **Required** | `Stored` | UTF-8 constrained XHTML semantic body (ODXML); omits runtime `id` attributes on disk by default |
| `manifest.json` | **Required** | `Stored` | Pretty-printed JSON with trailing newline; `OdManifest` metadata & template fingerprint |
| `overrides.json` | Optional read / Always written | `Stored` | Pretty-printed JSON with trailing newline; flat document-scoped RFC 6901 style overrides (`{}` when empty) |
| `style.json` | **Required** | `Stored` | Pretty-printed JSON with trailing newline; complete snapshot of the bound `StyleProfile` |
| `template.dotx` | Conditional | `Stored` | Optional self-contained `.dotx` native Word shell sanitized via `template_pkg` for portable machine-to-machine `NativeShell` compilation (omitted for classic presets/styles so unembedded `.od` output stays byte-identical) |

### 1.2 Container Metadata & IPC Payloads

- **`OdManifest` (`manifest.json`):** `format`, `schemaVersion` (`1`), optional `requiredCapabilities`, `docId`, `title`, `templateId`, `templateName`, `templateHash` (64 lowercase hex chars from `compute_style_hash`), and `updatedAt` (ISO-8601 UTC).
- **Document-specific heading numbering.** Direct creation from an authoring master uses its saved choice. For subsequent unprotected saves and legacy creation, the writer verifies the pinned native template before applying `nativeHeadingNumberingMode` (`native` or `suppress`) to the embedded `template.dotx` metadata. An unchanged choice preserves the resolved bytes. Reading the document restores its own numbering preference independently of the installed library. The optional `explicitZeroIndent` flag on a numbered level travels with `template.dotx` when the mode changes. The document uses the same `doc.xml` heading syntax and style snapshot.
- **Heading layout references.** The profile snapshot retains [named heading layouts](./STYLE_AND_OOXML.md) independently of the installed template. `doc.xml` retains each selected ID on its heading, for example `<h2 numbered="true" layoutRef="detail">Scope</h2>`. The optional reference follows the heading through renumbering, insertion and reordering. Omission restores role defaults. Existing files require no migration.
- **Reference validation.** Allow one `layoutRef` on a top-level heading, paragraph or standalone page break. Empty paragraphs are valid. Resolve paragraph and page break IDs against [named paragraph layouts](./STYLE_AND_OOXML.md#named-paragraph-layouts) and heading IDs against the matching level. A cell paragraph cannot carry a layout reference. The paragraph dictionary can contain up to 512 definitions. A reader supporting only 64 rejects a larger profile even if the current body uses fewer definitions. The ID matches `^[A-Za-z0-9_-]{1,64}$`. A malformed ID is a parse error. A syntactically valid ID that is absent from the effective profile or belongs to another level produces an explicit warning when reading an existing document. Preserve the content for repair. Reject unresolved references before saving, upgrading or exporting. Whole-array `/headingLayouts` and `/paragraphLayouts` overrides participate in this check. Measured bottom borders and before or after spacing in hundredths of a line stay in the [named paragraph layout](./STYLE_AND_OOXML.md#named-paragraph-layouts). Editing text preserves the reference and requires no new ODXML attributes.
- **`OdPackagePayload` (returned by `read_od_file`):** `path`, `diskRevision`, `manifest`, `document`, `docXml`, `templateSnapshot`, `docOverrides`, `assets` (`Record<string, dataUri>`), optional `nativeTemplate?: DotxTemplateEntry` (parsed metadata when `template.dotx` is embedded; raw `.dotx` bytes stay on disk), `warnings`, and `error?`. If an ordinary document has `doc.xml` syntax errors, `read_od_file` MUST preserve the file and return `document.blocks = []`, `error = Some(err)`, and the raw `docXml` so the frontend can switch to XML source mode for recovery.
- **`OdSaveResult` (returned by `write_od_file` / `create_od_file`):** `path`, `diskRevision`, `manifest`, `docXml`, `document`, `assets`, `assetsWritten`, `assetsRemoved`, `warnings` and optional `writingTemplate` for a `direct_writing` or `protected_writing` snapshot.

### 1.3 Security Limits & Zip-Slip / Zip-Bomb Guards (Symmetric Read & Write)

`od_format/` enforces identical hard bounds during both **reading** (`read_archive_entries_safely`) and **pre-write validation** (`validate_zip_entries_for_write`):

| Guard | Constant / Helper | Enforced Limit / Rule |
| :--- | :--- | :--- |
| **Max single entry uncompressed size** | `MAX_ENTRY_UNCOMPRESSED_BYTES` | **<= 20 MiB** (`20 * 1024 * 1024` bytes); readers MUST validate declared header size and enforce `.take(MAX + 1)` streaming reads to defeat spoofed-header Zip-Bombs |
| **Max total archive uncompressed size** | `MAX_TOTAL_UNCOMPRESSED_BYTES` | **<= 64 MiB** (`64 * 1024 * 1024` bytes) across all text entries and `assets/*` |
| **Max archive entry count** | `MAX_ZIP_ENTRIES` | **<= 1024** entries |
| **Zip-Slip path validation** | `validate_zip_entry_path` | Rejects empty paths, leading `/` or `\`, any `\` or `\0`, any `:` (drive letters / ADS), empty segments, and `.` / `..` segments; requires `entry.enclosed_name().is_some()` |

### 1.4 Atomic Persistence, Exclusive Creation & Asset GC

[Editor saves](../../src-tauri/src/od_format/revision.rs) and Studio upgrades check `expectedDiskRevision` and the document ID against the acknowledged source. The opaque `diskRevision` is SHA-256 of the concatenated binary SHA-256 digests of consecutive 1 MiB chunks of the complete archive. Recheck the source immediately before publication. A changed source fails the save. Save As requires a new destination. Recovery checks the document ID and disk revision before applying a draft. These tokens stay outside the ZIP.

1. **Overwrite save (`write_od_file`):** Writes an exclusive UUID sibling temp file `.{name}.{uuid}.tmp`, calls `sync_all()`, and atomically replaces the target via `fs::rename`. Style validation warnings are returned in `warnings` without blocking document saves.
2. **Exclusive creation (`create_od_file`, `create_new: true`):** Creates and `sync_all()`s a UUID sibling temp file, then publishes non-destructively via `fs::hard_link` and removes the temp link. Existing targets fail with `[ALREADY_EXISTS]`. It **MAY** fall back to `OpenOptions::create_new(true)` **only** when the filesystem explicitly reports hard-link unsupported errors (e.g., FAT32/exFAT `Unsupported`, Windows error `1|50`, or Unix `EXDEV|ENOSYS|EOPNOTSUPP`), and a fallback failure **MUST NOT** blindly delete `target` by path.
3. **Asset ingestion, reference integrity & GC:**
   - Valid raster `data:image/*;base64,...` URIs are decoded on save and deduplicated into `assets/{sha256_hex[..16]}.{ext}`, rewriting `DocBlock::Image.src` to the `assets/*` key.
   - Prior `assets/*` entries no longer referenced by any `Image` block are garbage-collected on save (counted in `assetsRemoved`).
   - If `doc.xml` references an `assets/*` path missing from the target `.od`, `source_od_path`, and `fallback_assets`, **the save MUST fail immediately**; incomplete `.od` archives MUST NOT be written.

### 1.5 Writing from an authoring master

The [direct Studio picker and edit protocol](./IPC_AND_SIDECAR_RPC.md#editing-a-direct-master) decode new or replacement pictures before accepting them. The 16,777,216-pixel limit and static PNG/JPEG restriction apply to these edits. Existing writing documents retain their regular asset policy.

To create a document from a [v3 master](./STYLE_AND_OOXML.md#direct-authoring-masters), `create_od_file` requires `directAuthoring: true`, the installed template ID, exact master revision, `shellHash`, matching profile and an empty incoming body. The native writer supplies fresh block IDs, materializes ordinary content once in `doc.xml` and deduplicates the referenced pictures into `assets/`. An empty master produces one writable paragraph. The ID-less ODXML format and manifest version stay unchanged. The [direct edit plan](./IPC_AND_SIDECAR_RPC.md#editing-a-direct-master), its baseline hash, structural ordinals, picture counts and spacing evidence are transient. Only the validated result enters the master. A new document receives the resulting paragraphs, table contents and live picture references. Removed or replaced pictures retained solely by Studio undo history never enter the document or its writing snapshot.

The native [example projection](../../src-tauri/src/template_pkg/authoring/examples.rs) runs before field substitution, asset collection or publication of a writing document. It excludes designated example hosts, including sample headings, tables and pictures, while retaining live references to shared media. Each emptied writable section receives a blank paragraph at the first removal using its first paragraph layout when present. For native regions apply the same rule separately to each writable owner, before assigning fresh instance IDs. A removed picture has no writing reference unless another retained block uses the same image. The writing document carries neither the authoring example list nor a placeholder containing its text. Fixed edges and section carriers retain their order. The writing shell has no example IDs or sampled heading diagnostics. Contents and bookmarks derive from the surviving headings.

The [starting Word proof](./IPC_AND_SIDECAR_RPC.md#studio-word-pages) uses the same native initialization and policy binding as creation. It resolves field markers on a temporary copy with the export path's value projection, using explicit initial values or empty strings. No writing file, recovery state or history entry is created. Independent instances have different IDs, while their live content, section settings and heading numbering agree.

For a direct master, the embedded writing profile supplies paper dimensions, margins, stories and the heading numbering scheme. It persists the chosen body defaults in `typography.body`. The source draft's `sourceBody` observation and undo history stay out of the writing file. Reopening or exporting the document needs no source style lookup. The document keeps ordinary `section_break`, `page_break` and `toc` blocks. Omitted section properties continue the preceding settings. An explicit empty story string clears the corresponding default text. A page break does not reset the page counter. Removing a sample page break from page settings also removes its example membership. Creating a document assigns fresh block identities and subsequent output links to these identities. Source contents rows, measured labels and generated links stay out of ODXML.

For ordinary documents, the rebuilt `urn:onedoc:template:v2` shell with `sourceKind: "direct_writing"` goes into `template.dotx`. It carries the layout and retained stories. The master, its private media directory, original archive, source observations, page coordinates, draft field edits and Studio history stay outside the document. The writing snapshot and master can share a template ID and `shellHash`. Each has its own full-package `templateRevision`. Use the returned writing revision and shell hash for subsequent inheritance, Save As, numbering changes, preview and export. A numbering change returns the updated writing revision. Only the document itself can supply its embedded writing bytes. The resolver rejects copies in library or pin directories.

In the ordinary format, reject invalid embedded packages, including all v3 bytes, before syntax recovery of `doc.xml`, asset extraction, search, re-import or upgrade. Validate the direct writing part inventory and its template ID. Legacy templates keep their explicit role mappings, field definitions and any authored source range metadata. Those boundaries never select a range automatically in another document.

[Structured writing actions](./AGENT_TOOLS_AND_LINTER.md#38-structured-writing-actions) use a transient `PendingDiff.writingBatch` marker. The marker, proposal revision and replay record stay in memory. Acceptance commits the same values, rows and blocks as manual editing without adding a package capability or an ODXML attribute.

#### One writable span with native fixed content

A [native slot](./STYLE_AND_OOXML.md#direct-authoring-masters) requires `manifest.format = "onedoc-protected-document"`, `schemaVersion = 1` and exactly `requiredCapabilities = ["native-slot-v1"]`. Its embedded v2 `direct_writing` snapshot contains one physical `bodyTag` and at least one fixed side. Require this capability and snapshot together. The on-disk manifest also stores `nativeSlotRevision`, the full package revision of `template.dotx`. Check it before opening, recovering, searching or reading assets. Missing, replaced and incompatible snapshots fail closed, including a different package with the same template ID. This revision checks consistency and provides no authentication. IPC returns the verified revision on the template entry.

The inspector, writer and Agent see only the editable blocks in ordinary ID-less ODXML. Keep at least one block and reject section breaks, field bindings and field values. The fixed material stays in the snapshot. Never serialize the master, proof identity, session receipt or original source indices. Preserve the exact shared profile and empty overrides. Prevent template switching and require the original template ID, shell hash and snapshot revision on save, Save As, preview and export. A repeated heading-numbering choice must agree with the embedded choice. Recheck both sides of a tracked export and the acknowledged disk revision for recovery. A saved copy inherits the original snapshot bytes without consulting Word input or the library. These checks leave style-only writing snapshots and legacy body tags unchanged.

### 1.6 Fixed edges and one writable body

Studio saves the ordered master IDs selected by [`setFixed`](./IPC_AND_SIDECAR_RPC.md#editing-a-direct-master) in the existing authoring protection record. New documents bind those outer positions to fresh document IDs after ODXML projection. A verified page break, blank line, grid table or anchored picture stays with its complete block. Releasing the last fixed edge removes the protection record, so subsequent creation uses the ordinary writing format when there are no inline fields. Editing or releasing an edge in Studio leaves earlier documents and their policies unchanged.

A document with typed fixed edges alone requires `manifest.format = "onedoc-protected-document"`, `schemaVersion = 1`, exactly `requiredCapabilities = ["fixed-edges-v1"]` and a [v3 writing snapshot](./STYLE_AND_OOXML.md#direct-authoring-masters) in `template.dotx`. Ordinary documents omit `requiredCapabilities`. The distinct format makes earlier readers refuse protected documents even when they accept higher positive schema versions.

The [native guard](../../src-tauri/src/od_format/protection.rs) checks the policy and bindings on open, including search and asset reads. A missing or invalid snapshot, unknown capability, mismatch, parse warning or noncanonical protected ODXML stops opening before source recovery. The returned `nativeTemplate.writingPolicy` carries `version: 1`, `docId`, `prefixIds`, `suffixIds` and `editableFieldKeys`.

- IDs are nonempty, trimmed and at most 128 UTF-8 bytes. All block IDs are unique. The reader restores fixed IDs by ordinal from the snapshot and verifies both content digests. Source editing, Agent proposals and protected recovery carry explicit fixed IDs. A duplicate phrase cannot identify a boundary.
- Require one or more writable blocks between the ordered edges. Either edge may be empty. Writers may insert at either inside boundary. They must preserve the complete fixed blocks, including tables, breaks, formatting, anchored artwork and image bytes. The writable body excludes section breaks. Ordinary pagination and changes to document title metadata remain legal.
- `DocDocument.fields` may contain any subset of the unique declared keys matching `[A-Za-z_][A-Za-z0-9_]{0,63}` except `body`, `title`, `__proto__`, `constructor` and `prototype`. Each plain text value may be empty and may contain at most 4096 UTF-16 code units. Reject U+0000 through U+001F, U+007F, U+FFFE and U+FFFF. These exceptions apply only to field values.
- Keep the exact profile, empty overrides and original embedded bytes. Require the template ID, shell hash and embedded package revision for native save, preview and export. Reject heading-numbering overrides, rebinding and template upgrades. Validate both sides of a tracked export.

Editor saves and Save As validate the complete proposal against the acknowledged disk snapshot under the write lock, reopen the prospective archive and recheck the source revision before publication. Protected recovery checks the explicit fixed IDs, document ID and disk revision under the same guard before persisting a draft. Internal legacy writes cannot replace a protected file. They recheck the captured identity and revision of an ordinary file before replacement and use exclusive creation for a new path. These checks govern OneDoc operations. An older writer or another program can independently overwrite a path.

### 1.7 Inline writing fields

[ADR-0016](../adr/0016-inline-writing-fields.md) adds an exact capability list to the same protected format. Use `["inline-fields-v1"]` for fields alone and `["fixed-edges-v1","inline-fields-v1"]` for both. Check the order, membership and agreement with the embedded writing policy before publication. An earlier fixed-only reader must refuse both forms.

- `writingPolicy.form.definitions` retains only `key` and `label` from the [master](./STYLE_AND_OOXML.md#direct-authoring-masters). Each declared key is in `editableFieldKeys`. Occurrences retain `occurrenceId`, `key`, the fresh writing `blockId` and optional grid origin `cell` in document order. Only explicit initial values populate `DocDocument.fields` on creation. The writing copy has no proof ranges, proof string copies or initial-value definitions.
- A typed `TextRun` contains the single character U+FFFC, a `fieldRef` equal to the occurrence ID and the retained run style. Serialize it as `<od-ref id="o_0123456789abcdef0123456789abcdef"/>` inside the usual formatting elements. A literal U+FFFC or `{{name}}` has no binding. Reject math, duplicate or missing markers, noncanonical markup, foreign IDs, reordered references and changed origins or run styles. Only the protected snapshot can authorize a typed run. Restore the host ID through the checked occurrence when reading ID-free disk XML.
- Both native and TypeScript validation require a v3 fixed edge for a marker inside a multi-paragraph grid origin. Keep each `od-ref` inside its existing `p`, including when the initial value is empty. The fixed table digest binds paragraph separators, marker positions, labels, all other cells and the grid. Writers change only field values. A value may wrap and repaginate but cannot insert or remove a paragraph or cross a cell boundary. Covered slots, continuation cells and omitted columns never host markers. Single-paragraph origins retain the ordinary inline field rules.
- A writer changes values in `od-fields`. Missing or empty values print as empty. In a form-bearing document reject C0 and C1 controls, DEL, U+2028, U+2029, U+FFFE, U+FFFF, malformed Unicode and values over 4096 UTF-16 units. Surrounding text remains editable only in the writable middle. Source, recovery, Save As, Agent review and export retain the same references.
- Verify the [snapshot bindings](./STYLE_AND_OOXML.md#direct-authoring-masters) before resolving the current and proposed values on separate compiler copies. The stored skeleton remains reusable after an empty or longer value is printed.

#### Repeating form rows

[ADR-0018](../adr/0018-repeatable-form-rows.md) extends the v3 writing snapshot. A version 1 policy with `form.repeatRows` requires exactly `["fixed-edges-v1","inline-fields-v1","repeat-rows-v1"]`. Check the [master rules](./STYLE_AND_OOXML.md#direct-authoring-masters) against the new fixed host IDs, their typed markers and their original logical coordinates. Require one rule per approved table in document order. The immutable edge hashes include the rules and the original table skeleton. Exclude only the validated added instances. A plain, field-only or multi-body document cannot carry these instances.

The optional `grid.repeatRows` contains ordered records with exactly `id` and `values`. Each ID uses `r_` and 32 lowercase hexadecimal digits, unique across tables in this document. Start with an empty map. The only allowed keys belong to the pattern's occurrences. Omit empty values and apply the same single-line and UTF-16 limits as inline fields. Linked occurrences share a value within one instance. A cell is identified by its row ID and pattern occurrence. The source row, other instances and the surrounding table remain independent.

Write the list as compact JSON in the top-level table attribute `data-repeat-rows`, after the layout or grid attribute and before column widths. Escape the JSON as an XML attribute. Keep `id` before `values` and sort field keys in ASCII order. Reject duplicate keys and noncanonical encodings. Omit the attribute and property when the list is empty. The stored rows, rich runs, grid and typed references stay unexpanded.

The on-disk manifest requires `repeatRowsHash` exactly with this capability. It is the lowercase SHA-256 of compact JSON containing ordered pairs `[hostBlockId, instances]` for every nonempty list in document order. Hash `[]` when all lists are empty. The native reader checks this storage-only digest after restoring host identities. It detects corruption such as truncated row lists and supplies no authentication. Neither this checksum nor the data lists grant a permission.

Validate the entire proposed state before publishing a save, preview or export. Undo followed by append may replace a tail between saves. Compare the ordered row IDs of each table up to their longest unchanged prefix. The sets of retired and added IDs beyond those prefixes must be disjoint across the document. XML recovery cannot change the checked row identities or values. The expanded result must fit the existing grid and paragraph bounds. Across a document, limit added content to 8 MiB by charging each copy for the compact native JSON bytes of its source row's typed runs plus the UTF-8 bytes of its replacement values at every occurrence.

### 1.8 Multiple writable spans

[ADR-0017](../adr/0017-multi-body-writing.md) defines a separate document family. The [native reader](../../src-tauri/src/od_format/multi_body/package.rs) returns a checked document. The [Rust](../../src-tauri/src/models/multi_body.rs) and [TypeScript](../../src/lib/multiBodyPolicy.ts) validators compare proposals with trusted baselines. Desktop opening, save, Save As and recovery use a [checked session](./IPC_AND_SIDECAR_RPC.md#checked-writing-sessions). Ordinary files and the version 1 writing policy keep their existing contracts.

Create through the [verified library projection](./STYLE_AND_OOXML.md#creating-and-upgrading-independent-copies). Each new package has fresh document, owner, block and occurrence IDs, plus its own current field values and live media. An [Agent request](./AGENT_TOOLS_AND_LINTER.md#37-checked-multi-body-writing) can address only the open instance. Save As forks the current snapshot without consulting the library. A reviewed upgrade checks a new library revision before forking the written content under that layout. Neither path embeds authoring bytes or changes the source. Opening an older document never initiates an upgrade.

[Studio interior lock review](./IPC_AND_SIDECAR_RPC.md#reviewing-an-interior-fixed-range) and its `applyRange` receipts belong to the authoring session. They never enter an `.od` package or authorize a writing edit. Independent writing targets come only from the verified v4 or v5 projection. Source selection handles and review receipts stay in Studio. Existing single-span documents retain their format and write routing.

**Container.** Require `format: "onedoc-multibody-document"`. Select the schema and exact ordered capabilities from the verified embedded snapshot. The reader rejects all other combinations before returning a writable session.

| Snapshot | Manifest | Required capabilities |
| --- | --- | --- |
| v4 ordinary owners | `schemaVersion: 1` | `["multi-body-v1"]`, appending `"inline-fields-v1"` exactly when a form exists |
| v5 native regions | `schemaVersion: 2` | `["multi-body-v1","native-regions-v1"]`, appending `"inline-fields-v1"` exactly when a form exists |

Both use the existing version 2 owner policy and ODXML elements. Each v5 fixed block is an immutable view of a native child in the snapshot. A checked table may expose a grid of origin cells. Each approved field uses one independent key and an existing field marker in its paragraph or origin cell. The snapshot carries an empty text node in place of the authoring value. Keep live values in the field map. The form grants no structural edits or access to adjacent text. Check it against the native binding on open, edit, recovery, save and export. No ODXML element accepts native XML. Forbid new writable section breaks and changes to the original physical section carriers. Save As remints the IDs and bindings. Upgrades to or from a native partition are unsupported.

Keep the document and template metadata from section 1.1. Require three additional manifest fields.

| Field | Verification |
| --- | --- |
| `writingRevision` | Full template revision of `template.dotx`, a [v4 or v5 writing snapshot](./STYLE_AND_OOXML.md#multi-body-masters-and-snapshots) with the same capabilities, document ID and exact style |
| `documentHash` | SHA-256 of the canonical `doc.xml` bytes, including the final LF |
| `assetHashes` | Sorted map of all live `assets/` member names to full SHA-256 digests, including shared assets once |

Require the unchanged profile in `style.json`, its canonical style hash and an empty object in `overrides.json`. JSON uses pretty Rust serialization and a trailing LF. Store every member uncompressed in lexicographic name order with the ZIP timestamp fixed at midnight on 2026-01-01. Apply the existing ZIP limits, verify the complete writing snapshot, owner coverage, protected bindings, markers and decoded pictures, then compare the whole reconstructed archive revision. Only checked instances can expose projected plain text or assets, even in the absence of markers. A digest in the file alone cannot authenticate a replacement package.

**Publication.** Reopen the candidate bytes before [publishing](../../src-tauri/src/od_format/multi_body/publication.rs). Under the shared write lock, bind the original path, file identity, disk revision, writing revision and document ID. An identical save rechecks these pins and preserves the source object. A changed save verifies the stage and rechecks the source before atomic replacement. Save As requires an absent destination and fresh document, owner, block and occurrence IDs with a separately sealed snapshot. Preserve lineage, field keys and live assets. The lock coordinates OneDoc writers. An unrelated program can still replace the path, including between the last check and rename.

**Downgrade refusal.** The [legacy guard](../../src-tauri/src/od_format/legacy_guard.rs) rejects reserved manifest keys, structural `od-multibody` and `od-owner` tags and multi-body block IDs before ordinary repair or ID removal. Partial reads check the XML and embedded template even when requesting a single asset. Removing a manifest discriminator alone cannot authorize a legacy open, recovery, search or rewrite.

**Authority and membership.** A trusted `MultiBodyPolicy` contains `version: 2`, `docId`, ordered `owners`, `editableFieldKeys` and an optional `form`. Omit absent optional records. A writable owner carries `kind: "writable"`, `id` and `lineageKey`. A fixed owner carries `kind: "fixed"` and also requires its exact ordered `blockIds`. Owner IDs and lineage keys use `r_` and `l_` respectively followed by 32 lowercase hexadecimal digits. Both sets are unique. Block IDs use `b_<owner digits>_<32 fresh lowercase hex digits>`. A matching prefix verifies placement. It cannot authorize a change.

Require at least two writable owners alternating with fixed runs. Either edge may be fixed. Each owner covers one nonempty contiguous slice of whole blocks in policy order. Breaks alone cannot fill a slice. A new empty paragraph uses `runs: []`. All block IDs are unique. The policy omits changing writable membership. Preserve section boundaries, anchors, linked references and table origins. The [field rules](#17-inline-writing-fields) apply even when one value appears in both fixed and writable content. Omit an empty value map. An explicitly empty value for one key remains distinguishable from an absent key.

**Strict encoding.** See the [minimal example](../../src-tauri/tests/fixtures/odxml/multi-body/plain.xml) and [example with fields](../../src-tauri/tests/fixtures/odxml/multi-body/canonical.xml). Use the XML declaration and `<od-multibody version="1">` root, UTF-8 without BOM, LF through the final newline and two spaces per level. Place optional nonempty `od-fields` before the ordered `od-owner` elements. Each owner has only an `id`. Each direct child follows the existing block grammar with a required first `id` attribute. Preserve text whitespace and CDATA. Add indentation only on structural lines.

The [Agent source view](./AGENT_TOOLS_AND_LINTER.md#37-checked-multi-body-writing) numbers these exact lines, including the declaration, field table and owner wrappers. The serializer records each block's inclusive line span while emitting it. Line numbers are display data and never become stored XML or permissions.

Both [native](../../src-tauri/src/od_format/multi_body.rs) and [frontend](../../src/lib/odxml/multiBody.ts) readers check the 20 MiB entry bound, a maximum element depth of 16 and the explicit ownership evidence before block conversion. Missing, duplicate or misplaced identities, DTDs, parser warnings and noncanonical bytes fail. Never reconstruct identities by position or content. Dimensions must be positive and survive the three-decimal formatter. A plain table row must be nonempty and at least as wide as its header. Only single-segment assets, permitted raster data URIs and HTTP(S) sources are representable. No URL is fetched. Writers decode the result and reject any typed data loss.

**Edit check.** Compare the entire proposal against a trusted document and a scope derived from the requested operations. The scope names writable owners, exact fresh IDs, field keys and any explicit title permission. Reject any unauthorized change, unused allocation, altered anchor, displaced section or broken marker, including its formatting. A source change is limited to one owner or one field and must preserve every block ID, position and kind. Reject the entire batch on the first violation. The codec takes document metadata from the caller. Package verification, allocation history, before-image replay and publication remain separate responsibilities.

The [native session](./IPC_AND_SIDECAR_RPC.md#checked-writing-sessions) checks both sides of each move in a single owner. An independent copy gets a new ID. Removing the last material child creates an empty paragraph in the same owner and preserves paragraph layout when available. Edits accept only current embedded pictures or checked raster data converted to content-addressed assets. Dropping the final live reference removes the asset from the next package. Undo and redo keep the bytes reachable through their own history frames. Reviewing and recovering changes preserve these same rules.

Validate a raw image source before embedding it. A direct edit cannot detach an anchor or remove an anchored block. History can undo the insertion of a whole drawing, even after a save. The [checked frame](../../src-tauri/src/od_format/multi_body/package.rs) must still match every anchor frozen into the writing snapshot. Retained blocks keep their anchor properties, marker bindings and section membership.

## 2. All 13 `DocBlock` Variants & ODXML Mapping

`DocBlock` is the sole block-level AST shared across the frontend canvas, ODXML codecs, Agent tools, and Rust compilation/export engines (Rust uses `#[serde(tag = "type", rename_all = "snake_case")]` with `camelCase` and `snake_case` field aliases; TypeScript defines a discriminated union keyed on literal `type`).

<!-- AUTO-GEN:DOCBLOCK-INDEX:START -->
> **Auto-verified index (13 variants, alphabetical):** `code_block` · `divider` · `heading` · `image` · `list` · `page_break` · `paragraph` · `quote` · `section_break` · `subtitle` · `table` · `title` · `toc`
<!-- AUTO-GEN:DOCBLOCK-INDEX:END -->

<!-- VERIFY:DOCBLOCK-VARIANTS:START -->
| `type` (snake_case) | Rust Enum Variant | ODXML Element & Allowed Attributes | Auto ID Prefix | AST Fields & Serialization Semantics |
| :--- | :--- | :--- | :---: | :--- |
| `title` | `Title` | `<od-title>` (`id?`) | `ttl` | `id`, `text`; primary document title |
| `subtitle` | `Subtitle` | `<od-subtitle>` (`id?`) | `sub` | `id`, `text`; document subtitle / document code / classification |
| `heading` | `Heading` | `<h1>`–`<h4>` (`id?`, `numbered?`, `layoutRef?`) + optional `<num>` | `s` | `id`, `level` (`1..4`), `text`, `runs?`, `numPrefix?`, `numbered?` (`true`/`false`), `layoutRef?` (named heading layout ID) |
| `paragraph` | `Paragraph` | `<p>` (`id?`, `align?`, `indent?`, `layoutRef?`, `artwork?`) | `p` | `id`, `layoutRef?`, `artwork?`, `runs: TextRun[]`, `indent?`, `align?` (`left\|center\|right\|justify`) |
| `list` | `List` | `<ul>` / `<ol>` (`id?`) + child `<li>` | `l` | `id`, `ordered: boolean`, `items: TextRun[][]` |
| `quote` | `Quote` | `<blockquote>` (`id?`, `data-variant?`, `data-title?`) | `q` | `id`, `title?`, `text` (newlines encoded as `<br/>`), `variant?` (`note\|warning\|tip`) |
| `code_block` | `CodeBlock` | `<pre data-lang?><code><![CDATA[...]]></code></pre>` | `c` | `id`, `language?`, `code` (`]]>` split into `]]]]><![CDATA[>`) |
| `table` | `Table` | `<table>` (`id?`, `data-grid?`, `data-layout-ref?`, `data-col-widths?`, `data-col-aligns?`) + `<caption>?` / `<thead>` / `<tbody>` | `t` | `id`, `caption?`, `headers`, `rows`, `colWidths?`, `colAligns?`, `headerRuns?`, `rowRuns?`, `grid?` |
| `image` | `Image` | `<figure data-align? data-width-mm?><img src="..." alt? /><figcaption?>` | `img` | `id`, `src`, `alt?`, `caption?`, `widthMm?`, `layout?`, `align?` (`left\|center\|right`) |
| `toc` | `Toc` | `<od-toc title? max-level? />` | `toc` | `id`, `title?`, `maxLevel?` (`1..4`) |
| `section_break` | `SectionBreak` | `<od-section-break break-type? orientation? page-number-style? page-number-start? different-first-page? header-text? footer-text? label? />` | `sb` | `id`, `breakType?` (`nextPage\|continuous\|evenPage\|oddPage`), `orientation?` (`portrait\|landscape`), `pageNumberStyle?` (`decimal\|lowerRoman\|upperRoman\|none`), `pageNumberStart?`, `differentFirstPage?`, `headerText?`, `footerText?`, `label?` |
| `divider` | `Divider` | `<hr data-style? />` | `hr` | `id`, `style?` (`solid\|double_red`) |
| `page_break` | `PageBreak` | `<od-page-break />` (`id?`, `layoutRef?`) | `pb` | `id`, `layoutRef?` (named paragraph layout ID). A styled hard break accepts no children or non-whitespace content. |
<!-- VERIFY:DOCBLOCK-VARIANTS:END -->

### 2.1 Inline Rich Text (`TextRun`) & Entity Rules

- Heading elements may mix text and the ordinary inline styles below, as in `<h2><num>2.1 </num>Scope <i>18 pt</i></h2>`. The label belongs to `numPrefix`. The title `text` equals the exact concatenation of its optional `runs`. Writers omit runs on plain headings. A present array must be nonempty, contain nonempty text fragments and exclude math. Editors keep the plain title synchronized during rename, search replacement, prefix migration, numbering and undo. Plain ODXML headings remain unchanged.
- **Fields** include `text` and optional `bold`, `italic`, `underline`, `code`, `color` or `math`.
- An equation is a distinct `TextRun` with `math: "omml"` and a linear `text` value. Store it as one unstyled `<math>` child directly under `<p>` or `<li>`. Only escaped text is valid inside the element. Reject attributes, nested markup, empty expressions and rich text flags. Never merge adjacent equations or infer a formula from ordinary text. Example: `<p>Area <math>\frac{b h}{2}</math> (1)</p>`.
- The expression consists of Unicode scalars, grouped expressions in braces, `\frac{numerator}{denominator}`, `\sqrt{body}` and `\root{degree}{body}`. Each atom can carry one `_{subscript}` and one `^{superscript}` in either order. Escape a literal backslash, brace, caret or underscore with a backslash. Keep spaces. Reject unknown commands, missing groups, all-space arguments, control characters and invalid XML scalars.
- Bound each equation to 4,096 UTF-8 bytes, 512 atoms and 16 nested brace levels. Count each literal, explicit group, command and script operator once. Argument delimiters count toward depth only. See [ADR-0013](../adr/0013-inline-office-math.md).
- Raised text such as `m<sup>2</sup>` uses `superscript: true` on the digit. Omit the property for normal text. A superscript may contain other text marks. Equations and raised text cannot nest within each other. Ordinary digits and spaces retain their original characters.
- **Canonical nesting order (outer to inner):** `<b>` → `<i>` → `<u>` → `<sup>` → `<code>` → `<span color="...">`. Parsers accept aliases `<strong>` (equivalent to `<b>`) and `<em>` (equivalent to `<i>`), merge adjacent ordinary runs with identical attributes, and serialize `\n` inside text as `<br/>`.
- [Native ODXML readback](../../src-tauri/src/od_format/xml_parser_state.rs) and direct Word conversion use the same [text attribute comparison](../../src-tauri/src/models/document.rs). All emphasis flags, color and the complete typography record must match. An explicit reset differs from an omitted property. Concatenation preserves whitespace exactly. Equations and field references always retain individual runs.
- **Entities & illegal control chars:** Writers strip illegal XML control characters before serialization (retaining `0x09`, `0x0A`, `0x0D`, and valid Unicode scalar ranges). Readers leniently escape unescaped `&` outside CDATA as `&amp;` and normalize `&nbsp;` to U+00A0 (`&#160;`).

A `TextRun` may carry a `typography` object for direct character formatting. Keep only the properties the author selected. A single innermost `<span>` stores color and typography together. Inner spans override individual fields independently. Spaces are significant. For example, `<span font-ascii="Arial" hint="eastAsia" spacing-twips="0" snap-to-grid="false">A </span>` changes the Latin font and explicitly disables character grid fitting.

Explicit emphasis resets use `bold="false"` and `italic="false"` on that same span, after `color` and before the typography attributes. Allow each once and reject any other value. `<b>` and `<i>` enable emphasis inside a reset. Closing the inner tag restores the surrounding state. For example, `<b>A<span bold="false">B</span>C</b>` cancels bold only on `B`. Each `TextRun` distinguishes inheritance (omitted), enabled (`true`) and disabled (`false`), including standalone heading and table runs. Keep these states distinct when merging or editing text. Markdown cannot express an explicit reset.

| ODXML attribute | Run property | Accepted value |
| --- | --- | --- |
| `font-ascii` | `ascii` | Font name for basic Latin |
| `font-h-ansi` | `hAnsi` | Font name for extended Latin |
| `font-east-asia` | `eastAsia` | East Asian font name |
| `hint` | `hint` | `eastAsia` or `default` |
| `size-half-pt` | `sizeHalfPt` | Integer 2 through 400 in half points |
| `spacing-twips` | `spacingTwips` | Integer from -31,680 through 31,680 in twentieths of a point |
| `snap-to-grid` | `snapToGrid` | `true` or `false` |
| `highlight` | `highlight` | Only `none`, an explicit cancellation of Word text highlighting |
| `bold-cs` | `boldCs` | Complex-script bold, one of `on`, `off`, `inherit` |
| `italic-cs` | `italicCs` | Complex-script italic, one of `on`, `off`, `inherit` |

Names contain 1 to 63 Unicode scalars with no leading or trailing whitespace, controls, ASCII quotation marks, angle brackets, backslash, comma, semicolon or braces. Omit `typography` for inherited settings. A null, empty, malformed or unknown property set is invalid. Equations cannot carry these marks. Adjacent runs with different font slots, sizes, spacing, grid settings, highlight resets or script emphasis remain distinct.

For example, `<span bold="false" bold-cs="on">A</span>` disables ordinary bold while enabling it for complex scripts. An explicit `inherit` leaves the corresponding Word script switch unset. Within a nested span, omission keeps the surrounding value. When there is no script setting at any level, legacy ordinary overrides continue to apply to both scripts. Paragraph layouts and table cell styles use the same script values inside `mark`, alongside the optional booleans `endMarkBold` and `endMarkItalic`. A cell style applies these settings only at its final paragraph end, including in an empty cell.

During ordinary Word conversion, the importer checks whether [the retained output style](./STYLE_AND_OOXML.md) would introduce emphasis on a slot the writer leaves unset. Such a conflict blocks conversion and preserves the distinction between an omitted setting and an explicit reset.

In `<p>A<span highlight="none">B</span>C</p>`, only `B` cancels inherited highlighting. Restoring inheritance removes the attribute. A [paragraph layout](./STYLE_AND_OOXML.md) stores the paragraph end in `mark.highlight` and the standalone page-break run in `breakHighlight`. A referenced table layout stores the final paragraph mark of a cell in the cell style's `mark.highlight`, even when the cell is blank. Only text runs use ODXML spans. Each field independently accepts `"none"` or omission. Existing layout references keep these settings through save and reopen.

#### Editable table grids

A table with spans, row offsets or multiple cell paragraphs owns a `grid`. Write only cell origins in ODXML. For example, `<table><tr><td rowspan="2">Group</td><td>A</td></tr><tr><td><p>B</p><p>C</p></td></tr></table>` has two columns. Its last row has one new cell and a continuation of the group label. Overlapping spans, missing slots and nonrectangular grids are errors.

A top-level `<table data-layout-ref="summary">` carries `grid.layoutRef`. The reference alone enables grid validation. The canonical writer omits redundant `data-grid` when a reference exists. IDs follow `^[A-Za-z0-9_-]{1,64}$`. Look up a [named table layout](./STYLE_AND_OOXML.md#named-table-layouts) in the effective style. Retain missing references and references incompatible with the grid geometry for repair with a warning on read. Reject them at write and export boundaries. Clearing a reference retains the editable grid. A layout definition contains formatting only, never cell content or native markup. Paragraph spacing shared by a cell's paragraphs stays in that named style. Changing text in an assigned cell keeps the reference, its spacing and the layout's `inheritCellAlignment` policy. Explicit cell alignment takes precedence over `data-col-aligns`, followed by the inherited or text role default. A layout with independent preferred widths requires complete rows without merges. When `autoTextColor` is active, preserve explicitly colored runs even if their color matches a table text role.

The saved profile carries the zero-width border choice for each table or cell edge. Existing `size: 0` edges keep Word's `nil` value. An optional `suppression: "none"` on a zero-width edge preserves `none` through detached reopen and export. No extra table or cell attribute is added to ODXML.

Tables generated from [captured styles](./STYLE_AND_OOXML.md#captured-table-styles) use this same grammar. A fresh block owns its literal header, rows, optional caption and seeded character formatting. Every position is an independent grid origin. The reusable formatting pattern belongs to the template snapshot. Generating a table creates no binding to the original table, form, example or asset.

Resolved table indentation, row placement and final cell paragraph mark typography travel in the referenced profile layout. The grid and ODXML retain the same coordinates and literal text. The cell mark never adds a visible run or an extra paragraph to the cell.

- Use `colspan` and `rowspan` for spans of at least two. Use positive `data-grid-before` and `data-grid-after` counts on `tr` for omitted edge columns. An empty row must be covered by previous spans. Only the first row can be a header. Keep a plain grid editable with `<table data-grid="true">` when no structural markers remain. Its wire form has `grid: {}`. Omitting the grid retains ordinary table behavior, including ragged rows and legacy Markdown in plain cells.
- The sparse `grid.rows` array uses `row` and optional `before` and `after`. The sparse `grid.cells` array uses `row`, `col` and one or more of `rowSpan`, `colSpan` and `paragraphs: true`. Omit unused arrays. Coordinates are zero-based and include the header. Each array is strictly sorted in row-major order. The dense text and optional rich matrices have one slot per logical column. Covered or omitted positions contain `""` and, if present, `[]`. Only origins contain text. The rich runs concatenate to the plain value.
- Multiple direct `<p>` elements map to LF-separated text with `paragraphs: true`. Empty paragraphs survive. Use `<br/>` for line breaks in an ordinary cell. Mixing line breaks with physical paragraphs is ambiguous and rejected. Equations are excluded from all cells.
- Each explicit grid allows at most 64 columns, 4,096 rows, 65,536 logical slots and 65,536 physical paragraphs including vertical continuations. Validate before expanding runs into separate paragraphs or allocating the rectangular matrix. Ordinary tables keep their existing shape rules.

### 2.2 ID-Less Disk Format & Two-Pass ID Assignment
- On-disk `doc.xml` and Agent `od_read`/`od_edit`/`od_write` payloads omit runtime `id` attributes by default.
- [Line-addressed edits](./AGENT_TOOLS_AND_LINTER.md#33-atomic-multiedit-semantics-od_edit--applyatomicbatchxmledits) use 1-based line numbers in the serialized ODXML snapshot. The editor requires positive integers for `startLine` and `endLine` and rejects numeric strings.
- Both Rust and TypeScript readers execute an **identical two-pass ID assignment algorithm**:
  1. **Pass 1:** Pre-scan all direct child blocks under `<od-doc>` for non-empty declared `id` attributes and collect them into `reserved`.
  2. **Pass 2:** Maintain per-block-type counters (`ttl`..`pb` above) and assign the first `{prefix}{n}` absent from both `reserved` and `assigned` to any block with a missing or duplicate `id`, preventing earlier ID-less blocks from colliding with later explicit IDs. Duplicate IDs MUST emit a warning.

### 2.3 Forbidden Style Tags & Attribute Sanitization
- ODXML **MUST NOT** carry visual presentation markup. Readers strip `<font>`, `<center>`, `<big>`, `<small>`, `<strike>`, `<s>`, and `<mark>` while preserving inner plain text and emitting a warning.
- **Attribute sanitization:** Writers strictly drop 15 forbidden style attributes (`style`, `class`, `font`, `face`, `size`, `bgcolor`, `width`, `height`, `background`, `border`, `cellpadding`, `cellspacing`, `valign`, `color`, `align` outside allowed semantic attributes) and validate `<span color>` against `^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$` or 3–20 alphabetic CSS color names. Readers follow read-lenient / write-strict rules and emit structured warnings.

### 2.4 Document-Level Template Fields (`<od-fields>` & `DocDocument.fields`)
- **Model & zero-`null` IPC:** `DocDocument` carries optional document-level template field values (`Option<BTreeMap<String, String>>` with `#[serde(default, skip_serializing_if = "Option::is_none")]` in Rust; `fields?: Record<string, string>` in TypeScript).
- **Canonical writer semantics (`document_to_od_xml` / `serializeBlocksWithLineMap`):** When normalized `fields` is non-empty, writers emit `<od-fields>` **first** inside `<od-doc version="1">` (before body blocks) with trimmed keys sorted lexicographically by Unicode code point (`a < b ? -1 : a > b ? 1 : 0`, matching Rust `BTreeMap` UTF-8 byte order):
  ```xml
  <od-fields>
    <od-field key="issuer">...</od-field>
  </od-fields>
  ```
  The document form removes a key when its text is deleted. Choosing `导出时留空` stores `<od-field key="issuer"></od-field>` for that example field. This empty value replaces the template token on export. Unchecking removes the key and restores the template default. A blank required field still produces a warning.

  Empty field maps omit `<od-fields>` completely; non-empty `fields` still emit `<od-fields>` even when `blocks` is empty, and `serializeBlocksWithLineMap` shifts all block `[startLine, endLine]` entries past `<od-fields>`.
- **Read-lenient parser & ID prescan isolation:** `od_xml_to_document` (Rust) and `parseOdXmlInternal` / `odXmlToBlocks` (TypeScript) extract root-level `<od-fields>` prior to block conversion and virtual-outline extraction, and `prescan_declared_block_ids` ignores depth-1 `<od-fields>` and descendants. Self-closing `<od-fields/>` and `<od-field key="..."/>` are accepted; keys are trimmed, missing/empty keys and unexpected sibling/nested elements emit warnings, and duplicate keys apply last-write-wins. `write_od_file_with_template` normalizes whitespace keys away and collapses empty maps to `None`.

---

## 3. Cross-Boundary Consistency Contract

A reusable native shell may hold a single empty `od:toc` content control before the body slot. The corresponding managed layout supplies `prefixMaxLevel`. This control belongs to the template, remains outside `doc.xml` and consumes no editable block ID. User-authored `<od-toc/>` blocks retain their own depth. Both derive rows from the current document at compile time.

1. **Profile-less byte-equality boundary:**
   - TypeScript `blocksToOdXml(blocks, { profile })` and `normalizeBlocksAgainstProfile` accept an active `StyleProfile` (e.g., stripping `<num>` and redundant `numbered="true"` outside unnumbered titles when `numbering.enabled` is true, stripping default body `align`, default image `center` align, and redundant default-color `<span color>`). A black or near-black run remains explicit if its color differs from the effective role color.
   - Rust `blocks_to_od_xml` / `od_xml_to_blocks` are **profile-agnostic** (emitting `<num>` whenever AST `num_prefix` is present).
   - Consequently, **cross-language shared Golden fixtures are strictly scoped to profile-less mode** (TS omits `profile` / `numbering`), asserting byte-for-byte equality between Rust and TypeScript writers. Profile-aware delta normalization is covered by dedicated TypeScript unit tests.
2. **Rust writer as canonical disk format:**
   - To ensure zero diff when reopening existing `.od` files, formatting differences default to the Rust writer's canonical output unless a documented semantic or data-loss bug dictates otherwise (see Fixtures #13–#16 in Section 5).
3. **Read-lenient / write-strict invariant:**
   - Tightened rules (single-segment `assets/`, dropping `tiff` Data URIs, filtering the 15 style attributes and `<span color>`) **MUST** only enforce strictly on writers and new outputs.
   - Readers encountering legacy multi-segment `assets/` paths (passing `validate_zip_entry_path`), legacy `data:image/tiff`, or non-whitelisted style attributes/colors **MUST NOT** silently drop user data; they MUST retain compatible fallbacks or emit explicit structured warnings.
4. **Three-step round-trip stability invariant:**
   - Sample workspace outputs and all 16 fixtures MUST remain byte-identical across "open → save → reopen → resave" with zero warnings on re-parse.

---

### Static drawings and wrapping shapes

[ADR-0014](../adr/0014-passive-body-artwork.md) defines the separate passive drawing path. Only a top-level paragraph accepts one `artwork` attribute containing an XML-escaped [ParagraphArtwork](../../src/types/artwork.ts) JSON object. Reject duplicate attributes or keys, nulls, unknown fields, invalid graphics states, unsupported commands and values outside the declared budgets. An item is limited to 256 KiB of UTF-8 JSON at depth 16. It carries no filenames, external references, original metafile or object bytes. Keep it out of template skeletons and snippets, Markdown and plain text. It contributes no entries to `assets/`.

- `kind="inline"` needs its own empty paragraph, positive integer `widthEmu` and `heightEmu` up to 20,116,800, and a `display` with width, height, units per inch and ordered commands. Allow up to eight inline drawings per document. Canvas sides are 1–8,192 units and at most 8,192 pixels at 96 dpi, with 72–2,540 units per inch. Total canvas area is limited to 64 × 2²⁰ units. Count at most 256 drawing operations, 4,096 points, 64 clipped text records, 32 object slots, eight nested saves and 1,024 metafile records per display. Limit drawing work to 64 × 2²⁰ per display and 128 × 2²⁰ per document using stroke-expanded bounding boxes at the larger of logical or 96 dpi sizes.
- `kind="wrap"` has one or two ordered `shapes`. A document may contain up to 128 of these shapes. Each uses the same extent bounds, signed `xEmu` and `yEmu` offsets from −20,116,800 to 20,116,800 and `zIndex` from 0 to 2,147,483,647. Ordinary editable text can follow.

The [standalone reader](../../src/lib/artwork/reader.ts) accepts placeable WMF up to 256 KiB. The only recognized escape is a tightly framed legacy comment with function 15 and marker `0xffffffff`. Allow at most 64 such records totaling 2,048 bytes including framing. Discard comments before creating the command list. The [validated model](../../src-tauri/src/models/artwork/mod.rs) represents supported geometry, graphics state, monochrome patterns and clipped GB2312 Han labels with spaces and advances. Word export generates a new metafile. This format does not extend ordinary image sources or native template validation.

### Explicit picture placement

A saved [reusable placement](./STYLE_AND_OOXML.md#editable-picture-placement) travels with the template snapshot. It has no effect on an image until the user applies it. Persist the resulting figure with its own source, caption, alternative text and placement. With a placement in the profile, preserve an explicitly centered layout during profile-aware normalization. The profile-less disk grammar is unchanged.

Choose a `layout` on a top-level `figure` to set the exact rendered picture size. Use a single `img` and an optional plain `figcaption`. Do not combine this form with `widthMm`, repeat attributes or place these settings on a child. Omit unset values. Write integer attributes in decimal and switches as `true` or `false`. A missing layout preserves ordinary intrinsic or width-based sizing.

| Figure attributes | Layout fields and limits |
| --- | --- |
| `data-width-emu`, `data-height-emu` | Required `widthEmu` and `heightEmu`, each 1 to 20,116,800. One point is 12,700 EMU. |
| `data-crop-left`, `data-crop-top`, `data-crop-right`, `data-crop-bottom` | Optional `crop` with at least one edge. Each value counts 65,536ths of the source extent. Each opposing sum must be below 65,536. |
| `data-grayscale`, `data-bilevel`, `data-picture-fill`, `data-picture-snap` | Optional `grayscale`, `bilevel`, `fill` (`#RRGGBB`) and `snapToGrid`. |
| `data-x-emu`, `data-y-emu`, `data-relative-x`, `data-relative-y`, `data-wrap`, `data-z-index` | Together define `anchor`. Signed `xEmu` and `yEmu` have absolute values up to 20,116,800. `horizontal` uses `column`, `margin` or `page` and `vertical` uses `paragraph`, `margin` or `page`. `wrap` accepts `none` or `topAndBottom`. `zIndex` ranges from 0 to 2,147,483,647. |
| `data-legacy-vml` | Optional `legacyVml` selects Word VML rendering for an inline picture or an anchor relative to the column and paragraph with `topAndBottom` wrapping. |
| `data-allow-overlap`, `data-behind-text` | Optional `anchor.allowOverlap` and `anchor.behindText`. Behind-text placement requires `none` wrapping. |
| `data-paragraph-layout-ref`, `data-anchor-text` | `paragraphLayoutRef` resolves like a paragraph reference. Optional literal `text` needs an anchor and 1 to 32,768 Unicode scalars on one line. Keep caption text separate. |

The ODXML editor exposes these settings. The image editor retains them during metadata edits. Replace the raster in ODXML. Precise DOCX or PDF export requires a resolvable PNG or JPEG. Markdown cannot represent them. A missing reference requires repair before saving or export. Existing image-source and asset limits still apply. See [Word picture placement](./STYLE_AND_OOXML.md#editable-picture-placement).

## 4. Image Security Whitelist & Boundaries

`<img src="...">` in `doc.xml` enforces zero implicit local disk reads and zero automatic network fetches across both Rust ([common/image.rs](../../src-tauri/src/common/image.rs) `classify_safe_img_src`) and TypeScript ([imagePolicy.ts](../../src/lib/imagePolicy.ts) `isSafeImageSrc`):

| Category | Writer Rule (Strict) | Reader Rule (Lenient) | Runtime & Export Behavior |
| :--- | :--- | :--- | :--- |
| **Empty placeholder** | `""` allowed | Allowed | Renders placeholder frame |
| **`.od` package asset** | Strictly single-segment **`^assets/[A-Za-z0-9._-]+$`** (excludes `assets/.` and `assets/..`, matching `assets/{hash16}.{ext}`) | Accepts legacy multi-segment `assets/...` passing `validate_zip_entry_path` with a warning | Unpacked from `.od`; embedded into `word/media/` on DOCX export |
| **Raster Data URI** | Base64-encoded **`png \| jpeg \| jpg \| gif \| webp \| bmp`** only (`<= 20 MiB` per image, validated via magic-byte sniffing & BMP DIB headers) | Legacy `data:image/tiff` emits a warning and degrades safely without crashing | Deduplicated into `assets/{hash16}.{ext}` on `.od` save |
| **External HTTP(S)** | `http://` / `https://` preserved verbatim | Preserved verbatim | **Never auto-fetched**; frontend preview loads only after explicit user click; DOCX compiler never fetches remote images |
| **Forbidden paths & schemes** | **Cleared and warned:** local absolute paths (`C:\...`, `/etc/...`), Windows UNC (`\\host\share\...`), `file://`, relative disk paths (`../...`), `javascript:`, `vbscript:`, `data:image/svg+xml`, `data:text/html` | Same; readers **MUST NOT** perform `fs::read` or `fs::metadata` on paths inside `doc.xml` | Rejected |

> **Explicit user image picker (`read_local_image_data_uri`):** Triggered solely by interactive UI file selection and **MUST NOT** be exposed as an Agent tool. Rejects UNC paths, enforces `fs::canonicalize` containment when `workspace_root` is provided, caps reads at `20 MiB`, and validates PNG/JPEG/GIF/WebP/BMP magic bytes.

---

## 5. Cross-Language Golden Fixtures (16 Fixtures)

All shared fixtures reside in [src-tauri/tests/fixtures/odxml](../../src-tauri/tests/fixtures/odxml) and are verified bidirectionally by Rust [odxml_fixtures.rs](../../src-tauri/tests/odxml_fixtures.rs) and TypeScript [odxmlFixtures.golden.test.ts](../../tests/contracts/odxmlFixtures.golden.test.ts) in profile-less mode (`parse -> canonical serialize -> idempotent re-parse with 0 warnings`):

| # | Fixture Basename | Invariant Verified | Canonical Resolution & Status |
| :---: | :--- | :--- | :--- |
| **01** | `01-missing-dup-reserved-ids` | Two-pass ID assignment across all 13 blocks (anti-collision + duplicate reassignment) & ID-less output | Rust & TS passing |
| **02** | `02-loose-ampersand` | Lenient `&` escaping in text and attributes while preserving valid XML entities | Rust & TS passing |
| **03** | `03-nbsp-entity` | `&nbsp;` normalized to U+00A0 | Rust & TS passing |
| **04** | `04-cdata-edge` | Splitting `]]>` inside code-block CDATA and preserving literal `<` / `&` | Rust & TS passing |
| **05** | `05-strip-style-and-font` | Stripping forbidden `<font>` tags and style attributes while preserving semantic attributes | Rust & TS passing |
| **06** | `06-heading-plain-no-num` | Profile-less plain headings & explicit `<num>` preservation without mis-splitting `2024年` | Rust & TS passing |
| **07** | `07-heading-numbered-false` | Exact `numbered="false"` round-trip preservation | Rust & TS passing |
| **08** | `08-dangerous-img-src` | Rejects `javascript:`, `vbscript:`, `svg+xml`, `file://`, UNC, local, and traversal paths; permits safe `assets/`, raster Data URIs, and `https://` | Rust & TS passing |
| **09** | `09-table-rich-runs` | Table `data-col-widths` / `data-col-aligns`, `<caption>`, and rich `TextRun` headers/cells | Rust & TS passing |
| **10** | `10-section-break-full` | `<od-toc>` and `<od-section-break>` full attribute round-trip | Rust & TS passing |
| **11** | `11-inline-nesting-and-lists` | `<strong>`/`<em>` normalization, canonical `<b><i><u><code><span>` nesting, and `<ol>`/`<ul>` lists | Rust & TS passing |
| **12** | `12-quotes-and-empty-blocks` | Multi-paragraph `<blockquote>` (`<p>` → `<br/>`), empty `<p/>`, and empty table cell normalization | Rust & TS passing |
| **13** | `13-heading-numbered-true` | Preserves explicit `numbered="true"` across round-trips | **Aligned to TS behavior** (Rust & TS passing) |
| **14** | `14-empty-list` | Canonical formatting for empty `<ul>`/`<ol>` (`  <ul>\n  </ul>`) | **Aligned to Rust behavior** (Rust & TS passing) |
| **15** | `15-image-src-policy` | Image whitelist (`png\|jpeg\|jpg\|gif\|webp\|bmp` + single-segment `assets/`) & read-lenient warnings | **Writer-aligned + read-lenient** (Rust & TS passing) |
| **16** | `16-empty-attrs-and-jagged-table` | (a) Jagged rows padded to `.max(header_cols)` (**Rust**); (b) empty decorative attributes omitted (**Rust**); (c) `SectionBreak` `header-text=""` / `footer-text=""` preserved (**TS**, distinguishing `Some("")` vs `None`); (d) 15 forbidden attrs & `<span color>` aligned | **Per-item canonical ruling** (Rust & TS passing) |

In addition to the 16 block fixtures `01..16`, [src-tauri/tests/fixtures/odxml/doc](../../src-tauri/tests/fixtures/odxml/doc) maintains 3 document-level `<od-fields>` Golden pairs (`01-fields-with-blocks`, `02-fields-only-empty-body`, `03-empty-fields-omitted`) verified across Rust and TypeScript for canonical byte equality, parsed `fields` parity, `lineMap` offset shifts, 0-warning idempotency, and `.od` container round-trip stability.

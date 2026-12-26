# ADR-0017 · Independent writing on both sides of fixed instructions

- **Status** Accepted
- **Date** 2026-12
- **Scope** Direct masters and documents that need multiple writable spans. This decision defines a target. The [document format](../specs/OD_FORMAT_AND_ODXML.md), [template format](../specs/STYLE_AND_OOXML.md) and [authoring experience](../specs/TEMPLATE_AUTHORING.md) describe their respective delivery stages.

## Context

In a proposal, two blank paragraphs became four paragraphs explaining the links between work packages. The author also revised all ten entries below a numbered instruction. The instruction occurs once, under the same heading and in the same section. It must stay between the two narratives even if a new diagram pushes it onto the next page.

An outer lock removes one place to write. A field or repeating row cannot accept an arbitrary sequence of headings, prose, tables and pictures. Matching the instruction after an edit cannot distinguish two identical prompts or detect an exchange of the surrounding paragraphs.

| Representation considered | Consequences |
| --- | --- |
| Store protected intervals as offsets or pairs of boundary block IDs in a flat list | Inserting at a shared boundary needs extra rules. Deleting an endpoint or reconstructing IDs after parsing loses evidence. Identical blocks can trade places without changing the intervals. |
| Make each writable area a separate subdocument or a physical Word slot | Independent editing is simple. A single section, linked fields, live contents, numbering and tracked revisions then require reconciliation across multiple documents or shell fragments. |
| **Choose one ordered sequence of owners in one document** | Each owner contains a contiguous list of whole existing blocks. Keep order and permissions in the writing snapshot and current membership in ODXML. This requires an incompatible format and explicit handling of every edit boundary. |

## Decision

### Who owns each block

An owner is a stable identity for a writable span or a fixed run. The master orders the owners and stores each block once under its owner. Require at least two writable owners separated by nonempty fixed runs. Optional fixed outer runs follow the same rules. Alternate kinds strictly. Reject empty records, duplicates, nesting, dangling references, gaps and overlaps. A blank writable span contains one real, editable empty paragraph. A blank fixed paragraph is real content too.

After projection, the immutable writing policy is the sole authority for owner order and kind. The document supplies the ordered children of each owner. The ordinary flat block list, search indices, offsets, outlines and physical pages are derived views. Concatenating the children must reproduce the complete typed body exactly once. A cached membership index must agree element by element. Never add a fourteenth block type or a printable separator.

| Lifetime | Identities and rules |
| --- | --- |
| Authoring | Allocate opaque owner IDs and keep the existing master block IDs. A split keeps the left surviving owner. Give the new fixed run and right span fresh IDs. Resize retains surviving identities. When owners of the same kind join, retain the leftmost surviving ID and retire the rest. A disappearing owner has no implicit successor. Keep a reviewed mapping for affected bindings. |
| Creation | Freeze the exact master revision. Mint a document ID, fresh writing owners, block IDs and occurrence IDs. Build a bijection for surviving objects and remap every reference, including table origins, links and anchors. Keep stable field keys and opaque lineage keys for matching permitted updates. Only the author retains the mapping to private material. |
| Writing | Use `r_` plus 32 lowercase hexadecimal digits for an owner. A writing block ID is `b_<owner digits>_<fresh 32 lowercase hex digits>`. The prefix detects disagreement on read. It grants no permission. Identity is scoped to the document. The native allocator checks uniqueness and never reissues retired IDs. Undo or redo may restore an exact object through its own checked history entry. |
| Editing and rendering | Keep the ID on text edits, same-owner moves and reflow. A paragraph split keeps the first ID and allocates the second. A join keeps the first. Refuse if either action would detach a marker, reference or object. A copy inserts fresh independent material. A move or internal cut carries its original identity and cannot cross a lock. |

**Author example.** Start with ordinary blocks `a p q b c`, where `a` and `c` read “Plan”. Fixing `p` gives `L[a] K[p] R[q b c]`. Extending through `q` gives `L[a] K[p q] R[b c]`. Shrinking from the left returns `p` to L. Releasing the remainder merges the neighbors as `L[a p q b c]`. Undo restores exactly `L[a p] K[q] R[b c]` with the old identities, references, assets and selection, at a new revision. These are author operations only. Review every affected object and binding before confirmation. If resizing would consume a whole span, require an explicit merge or an explicit retained blank start. Never invent a target on a page or section change.

If the last interior lock disappears, an author may explicitly create a separate ordinary or edge-only master after checking representability and reviewing the lost permissions. Keep the earlier pinned version. No writing document changes format in place. Continue refusing the interior gesture in Studio until the full engine and its separate authoring integration are available.

### From master to a detached file

```text
.odtpl   v4 authoring, masterJson, ordered owners and typed children, form and proofs
   |     validate and pin, filter samples, remap live identities and assets
   +-->  v4 writing, writingJson, immutable policy and bindings, sanitized style shell
   |       |
   |       +----------------------------------------> .od / template.dotx
   +-->  ordered live children and field values -----> .od / doc.xml
   +-->  reachable writing pictures ----------------> .od / assets/*
   +-->  checked profile and empty overrides --------> .od / style.json, overrides.json
         instance, format, capabilities and hashes --> .od / manifest.json
```

Build the starting proof and creation from the same projection. Remove examples and proof substitutions before deriving writable starts, numbering, references and relationships. Create a styled empty paragraph in each surviving writable owner with no live material. Reject removal that leaves a fixed run empty, changes a required section boundary or breaks a reference. Keep a shared live asset once. Exclude source archives, paths, proof text, private assets, caches and authoring history before exposing any writing state, including diagnostics, recovery, Agent context or previews.

- **Both managed packages** require a unique `urn:onedoc:template:v4` root, `metaVersion="4"`, matching item properties, custom document properties and typed metadata. Require exactly `purpose="authoring"` with `masterJson` and `sourceKind="multibody_master"`, or `purpose="writing"` with `writingJson` and `sourceKind="multibody_writing"`. Require the same closed capability list as the corresponding document for the live projection. Reconstruct the allowlisted parts and compare the complete inventory and content, including relationships. Only a checked temporary style shell reaches the compiler. Never install a writing snapshot as a master.
- **Writing snapshot** holds `policy.version = 2`, `docId`, ordered `owners`, field keys and optional form. Each owner carries `id`, `kind` (`writable` or `fixed`) and an opaque lineage key. Only fixed owners carry `blockIds`, in exact order. Bind fixed typed content, formatting, anchors, immutable section carriers, marker hosts and styles, and full fixed asset hashes. Use canonical bytes for binding comparisons. Preserve the exact profile and shell, empty overrides, dependencies and numbering rules. Do not freeze ordinary writable membership or embed a second copy of body text.
- **Document** requires `format="onedoc-multibody-document"`, `schemaVersion=1` and exactly `requiredCapabilities=["multi-body-v1"]`, appending `"inline-fields-v1"` only for a live form. Outer locks are part of the owner sequence. Keep the existing document and template identity, title, timestamp and style fingerprint. Bind the exact embedded bytes, canonical XML and every live asset path and byte sequence with full SHA-256 digests in the manifest. Check exact reachability and reject truncated-name collisions. A writing edit changes the live contents and relevant digests, never the policy. Reuse unchanged metadata for a no-op save.
- **Three independent revisions** identify the master package, the embedded writing package and the entire acknowledged disk file. Preserve the existing revision functions. A template ID, shell hash, title or timestamp cannot replace any of them. Keep the master pin for library operations. Ordinary detached use requires only the checked document and its own embedded bytes.

### Canonical ODXML

This abbreviated example shows one heading and two identically worded paragraphs. Letters stand for the full IDs above. Only the snapshot says that K is fixed.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<od-multibody version="1">
  <od-owner id="L">
    <h2 id="h">Work packages</h2>
    <p id="a">Plan</p>
  </od-owner>
  <od-owner id="K">
    <p id="p">2. Describe each package.</p>
  </od-owner>
  <od-owner id="R">
    <p id="c">Plan</p>
  </od-owner>
</od-multibody>
```

Use UTF-8 without BOM, LF including the final newline and two spaces per structural level. Optional nonempty `od-fields` comes first in existing canonical key order. Follow it with exactly one `od-owner` per policy entry in order. Require `id` as the first attribute of each top-level block. Retain the profile-less block grammar and whitespace within text, code and tables. Serialize each existing block with one extra indentation level on structural lines only. Never indent inside CDATA or infer an ID from an ordinal.

Validate the raw structure before any lenient parser, normalization or reconciliation. Reject missing, extra, duplicate, unknown, malformed, reordered or mismatched structure, DTDs, warnings and lossy conversions. Require byte equality after canonical serialization for stored bytes. Use matching Rust and TypeScript vectors for both decisions and bytes. Source editing exposes the same ownership and ID evidence. Keep invalid drafts separately for correction. Accept source changes only as an explicit edit of existing writable children in one named owner or a declared field operation. Use structural commands for new identities. Never reconcile stripped IDs by matching repeated text.

### Editing a checked instance

1. On open, native code validates the complete package and retains a session bound to the file identity, disk revision, document ID, exact writing revision and a monotonically advancing edit generation. It owns the committed state, issued identities and a distinct pending proposal base. A frontend mirror may preflight. IPC cannot supply a new policy or replace the trusted baseline.
2. Resolve each operation against this context and its explicit owner, block IDs and boundary. Check source and destination, field or title scope, before-images and any pending proposal token. Validate raw intent before deleting or normalizing anything. Replay on a private copy using the same rules in both languages. Only native-issued insertions can introduce new identities. Check the entire result and require any caller-supplied postimage to agree exactly. Recheck the live generation and relevant file pins before commit, including after asynchronous work.
3. Publish a successful batch as one change. On any error return a location and reason. Preserve document, fields, assets, dirty flag, selection, history, pending proposal and files. An unresolved source draft is separate from the committed document. Refuse implicit whole-body replacement, fallback to an ordinary writer, and attempts to drop the snapshot or bypass the session by omitting a path.

**Legal edit.** At generation 7 the writer chooses the gap immediately before K. Resolve it as `end(L, a)`. Append a fresh paragraph to L and validate `L[h a d] K[p] R[c]`. K may move to another page. R still starts at `start(R, c)`. Deleting the last ordinary block in R replaces it atomically with a fresh empty paragraph in R. Undo restores c and the caret with a new generation. Backspace at the start of R and Delete at the end of L cannot consume K. Refuse an unspecified side.

**Refused rewrite.** A full-document proposal prepared at generation 7 returns after undo with `L[h c] K[p] R[a]`. The two paragraphs still read “Plan” and the protected bytes are identical. Refuse the stale generation. Even at a current generation, moving either ID to a different owner, relabeling it as new, or submitting an unscoped full write fails. A user may independently type the same text in two places. Ownership constrains object identity and edit operations, not the origin of ordinary words.

- A selection may cross a lock for navigation, search and plain-text copy. Copy visible text and resolved values only. Paste creates independent content without inherited markers or permissions. Refuse mixed cut, replacement, move or overwrite. A batch can contain separately addressed legal edits on different sides. One invalid operation rejects all of them.
- Keep each table with its caption, grid and merged origins intact for ownership. An anchor and its artwork move together. Preserve section carriers and their relative position among surviving blocks. No insertion, deletion, crossing or restyling of a section boundary by a writer. Preserve inherited geometry, headers, footers and restart rules. A section alone creates no owner.
- Preserve [typed fields](./0016-inline-writing-fields.md). Check key, occurrence, owner, host block, origin cell, marker order and run formatting before resolving values. One field operation changes every linked display atomically, even in fixed material. Normal text around markers remains editable only in writable spans. Reject detached, copied or rebound markers, a changed shared style, shell, numbering configuration or override. A title metadata edit grants no right to change a fixed title block.
- Keep a continuous outline with headings in document order. Search and navigation include fixed material. Count editable text and each displayed editable value occurrence once, excluding fixed prose. Expose two explicit insertion choices described by their position relative to the instruction. An Agent read under one heading returns the distinct owner IDs, allowed operations and versioned targets. Retain existing optimistic checks. Refuse ambiguous text matches, global replacements over locks and unsafely scoped tools in both runtimes.
- Preserve independent in-app review of changes. Check each proposal against its actual parent and replay both the accepted subset and any remainder. A linked value change is indivisible. Reject stale or dependent partial decisions. Coalesce typing only within one owner. Restore selection, values, assets and ownership together on undo or redo. Advance generation on either, on proposal decisions and on restore. Invalidate old target tokens and ignore late replies after a file switch.

### Saving, recovery and output

Under the native write guard, verify the acknowledged source and any existing destination again immediately before publication. Apply this to legacy entry points too. Reopen prospective bytes, compare them with the authorized result and publish atomically. Use exclusive creation for a new file. Save As forks a new document with remapped instance identities, a freshly bound writing snapshot and independent history. Retain the source unchanged. A failed operation keeps the last good version and draft.

Bind native FIFO recovery to the exact path identity, document, writing revision and base disk revision. Persist the checked canonical draft, title, required live asset changes and a bounded record of authorized edits since that base. On restore, reopen the base, validate and replay the record and compare the entire result before publishing a fresh session. Remap provisional insertion handles consistently during replay. Reject stale, oversized, malformed or incomplete drafts without discarding the last valid recovery. Never silently omit unsaved assets. Keep pending review separate from the committed draft.

For preview, DOCX, PDF and print, validate once more and expand field values on a temporary copy. Compile in owner order using the sanitized shell. Each logical child maps to zero, one or several physical children, including captions, table spacers and fused section carriers. Account for shared carriers and final section properties explicitly. Preserve existing `w:body` order. One numbering pass spans owners. Respect actual restarts. Preserve literal instructions and resolve links by identity even for duplicate headings. Recompute live contents and printed pages until stable or refuse output. A lock adds no paragraph, counter reset or page break.

Bind results to the document, snapshot, generation and exact render. Reject stale output, missing media, broken links, unsupported approximations and partial publication. Distinguish deferred print from a saved file. Word Track Changes export is unavailable for multi-body documents. Reject that request before writing a file. Existing [single-body export](./0009-lossless-docx-patcher-and-redline.md) remains unchanged.

### Compatibility and rollback

| Reader generation | Positive controls | Required failure |
| --- | --- | --- |
| Before protection | Ordinary direct master and document | v4 master import and reopen, multi-body document open |
| Fixed edges | The preceding controls plus fixed-only writing | The same incompatible inputs |
| Inline fields | The preceding controls plus field-only and combined writing | The same incompatible inputs |
| Multi-body | All previous controls, new files with and without fields, two locks and three spans | Missing, mixed, reordered or unsupported capabilities, versions, purposes, bindings or ownership evidence |

Run the matrix on disposable copies. Compare bytes before and after every refusal. Require rejection before writable state, indexing, source recovery, asset access or rewrite, including field-free documents. Probe the discriminators first. Repeat with actual emitted packages before enabling desktop access and again on the release candidate. A positive schema bump or optional flag alone can pass an earlier reader. A failed open cannot prevent an unrelated writer from overwriting a path.

Validate each archive independently on both read and write. Keep the [document limits](../specs/OD_FORMAT_AND_ODXML.md#13-security-limits--zip-slip--zip-bomb-guards-symmetric-read--write) of 1,024 entries, 20 MiB per entry and 64 MiB total expanded. Keep 64 entries, 8 MiB compressed and expanded and 2 MiB managed XML per template package. Retain the existing image rules, bounded streaming, safe paths, field limits and 128-byte ID ceiling. Bound recovery to 20 MiB of XML and 24 MiB for the entire JSON envelope. Refuse before replacement if any bound fails.

Preserve ordinary, single-slot, fixed-edge and inline-only formats, including their current combinations and the sixteen profile-less fixtures. Never migrate on open. A deliberate authoring change may produce a separately validated v4 master. Keep prior bytes pinned. For a document upgrade or reattachment, compare exact old and new revisions and show a diff. Require a one-to-one match of ordered lineage, permissions, fixed content, anchors, fields and section context. Permit reviewed compatible changes such as a template display name change. Preserve written content and live values. Reject ambiguous splits, merges or lost references before any change. Revalidate a new snapshot and save a separate copy. Cancellation or rollback leaves the original usable. An older application must use the previous compatible copy. Never flatten or silently downgrade.

### Relationship to prior decisions

- [ADR-0007](./0007-od-zip-container-and-odxml.md) decision 2 changes only for this root. Explicit owner and block IDs and strict parsing replace ID omission and tolerant reads.
- [ADR-0015](./0015-direct-template-authoring.md) changes for this family in authoring item 4, the empty-start rule in projection, the second author-intent rule and the v3 envelope in compatibility. One direct master can now describe several writable spans. The separate authoring gesture remains gated.
- [ADR-0016](./0016-inline-writing-fields.md) decision paragraph 2 and the first consequence use the new outer format and mandatory multi-body capability even with no fields. Typed occurrences still require their own capability.

## Consequences

A single section can contain multiple independent writing targets without extra headings or manual zoning. Strict identity, native replay, package validation and cross-language tests add cost. Unsupported upgrades require a new document. Package checks establish internal consistency and guard OneDoc operations. They cannot authenticate a completely replaced file without an independent trusted reference.

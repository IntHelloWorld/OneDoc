# ADR-0016 · Typed inline fields in detached writing documents

**Status** Accepted
- **Superseded by ADR-0017** in part. The envelope in Decision paragraph 2 and the first consequence change only for [multi-body writing](./0017-multi-body-writing.md).

## Context

[Direct authoring](./0015-direct-template-authoring.md) permits a writer to change a value inside a fixed cover without editing the surrounding sentence. Two occurrences may share a value, and two unrelated values may have the same label. Proof text can contain real names. Word character positions change across prints, and a string resembling a placeholder can be ordinary prose.

## Decision

Keep [definitions and source spans](../specs/STYLE_AND_OOXML.md#direct-authoring-masters) in the authoring master. A binding explicitly names a single verified host and, for tables, its logical origin. Replacing that proof in a fresh writing copy produces a typed run per occurrence. Give every occurrence its own ID and preserve its field key, even if labels change.

Require the [protected document envelope](../specs/OD_FORMAT_AND_ODXML.md#17-inline-writing-fields) and the capability `inline-fields-v1` whenever references exist. Keep immutable labels, host identities, origin coordinates and reference order in the verified snapshot. Keep initial and subsequent values in the document's field map. Use a canonical ODXML element for each occurrence, so an ordinary string can never grant a binding. A policy-bound digest preserves marker formatting on disk.

Check a writing proposal against the saved snapshot before changing state or producing output. Resolve values on separate compiler copies. Preserve the original skeleton, including empty fields, for future edits. Validate both versions of tracked changes before substituting either one.

## Consequences

- Readers that understand fixed edges alone reject the new capability before editing. Documents without typed occurrences keep their existing format.
- Authors can share a master containing proofs, so saving and exporting explain which content will travel with it. The writing package retains the surrounding content and deliberate initial values. A proof repeated independently in other, unbound text remains ordinary content.
- Writers can change one value across several locations without gaining permission to edit adjacent fixed text, move references between hosts or change field definitions. Ordinary text in the writable middle remains editable.
- Unsupported selections and tracked changes that cannot preserve formatting fail explicitly. This release supports one-line values in ordinary paragraphs and individual grid origins. Repeating rows and structural permissions require separate decisions.

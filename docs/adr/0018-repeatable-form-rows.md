# ADR-0018 · Append data rows to a fixed form

- **Status** Accepted
- **Date** 2026-12
- **Related specifications** [Template authoring](../specs/TEMPLATE_AUTHORING.md#two-table-jobs), [Document storage](../specs/OD_FORMAT_AND_ODXML.md#17-inline-writing-fields), [Word generation](../specs/STYLE_AND_OOXML.md#direct-authoring-masters)

## Context

An author may allow new data rows inside a fixed table. Existing [inline fields](./0016-inline-writing-fields.md) identify values at specific origins. Granting general table editing to add a row would also expose headings, labels, merged totals, paragraph boundaries and fixed formatting. Copying a filled row could disclose a previous entry. Physical row numbers also determine which Word style rules apply to totals.

## Decision

Use [the direct master](./0015-direct-template-authoring.md) and its v3 writing policy. Give one fixed table one explicit rule identifying its pattern, insertion point and ordered field occurrences. Verify it against the table's grid, fixed edge and typed hosts. Reserve the new `repeat-rows-v1` capability alongside both existing protection capabilities. Multi-body owners retain their existing closed format.

Keep the table and its field markers in place. Persist appended instances separately on that table, each with a fresh identity and only its own values. Derive cell identities from the instance and the authorized occurrences. Each append starts empty. A linked field shares a value within one instance. Its initial value, proof and previous writer input never seed later rows.

Bind the immutable rule and table skeleton in the existing writing snapshot. Exclude only the validated instance lists from the fixed content comparison. The document manifest additionally binds ordered row data with a checksum to detect corruption. This check supplies no authentication. Undo followed by append may replace a tail before the next save. Any identity past the longest unchanged prefix of its table must be fresh across all tables in that transition. Source edits and recovery cannot change the stored instance lists.

Render from the verified typed pattern on a disposable copy. Expand the grid and all row content together, then map physical rows to original layout indices. The shared style profile and template bytes remain unchanged.

## Consequences

Existing documents retain their wire format. Readers that lack the rule or capability reject the new contract. Horizontal merges and complete footer merges survive. A vertical merge touching a pattern row or crossing the insertion point prevents approval. The writer cannot choose a different insertion boundary, overwrite labels, reorder instances or change the table structure. Expansion has bounded grid and content costs. An author can change or remove the rule without discarding the original fields.

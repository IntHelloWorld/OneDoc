# ADR-0013: Editable inline equations in Word documents

- **Status** Accepted
- **Related decisions** [ADR-0007](./0007-od-zip-container-and-odxml.md), [ADR-0010](./0010-security-boundaries-and-image-policy.md) and [ADR-0012](./0012-native-word-drawings.md)
- **Live contracts** [ODXML](../specs/OD_FORMAT_AND_ODXML.md) and [Word compilation](../specs/STYLE_AND_OOXML.md)

## Context

Equations share a line with prose, alignment tabs and numbers. Treating them as independent images breaks that order. Flattening a fraction to adjacent text also changes its meaning. Legacy equation displays and editable records are distinct. Word can edit a reconstructed expression even when its typography differs from the original.

## Decision

Use one discriminated text run per equation. Store a bounded linear expression as the only editable representation. Parse it into typed nodes for display and export. Keep ordinary text, image sources and block kinds unchanged. Regenerate native Office Math from the supported nodes. Never replay arbitrary source XML, resolve an external target, or use an embedded object server.

Support Word-native equations first. Any later reader for legacy equations must validate the container and expression independently and produce the same typed representation. An unsupported conversion must report its losses. A static appearance must never silently replace an editable expression.

## Consequences

The editor and Word can change the expression without an equation plug-in. The portable grammar cannot represent every Office Math construct or every source font choice. Source-level equality, Word editability and whole-document visual fidelity require separate tests. Earlier readers that ignore the new inline element can lose equation semantics on save.

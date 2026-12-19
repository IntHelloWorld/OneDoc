# ADR-0012: Native Word drawings in retained template stories

- **Status:** Accepted
- **Related decisions:** [ADR-0010](./0010-security-boundaries-and-image-policy.md) and [ADR-0011](./0011-odtpl-unified-template-and-studio.md)
- **Live contract:** [Style and OOXML](../specs/STYLE_AND_OOXML.md)

## Context

Word templates may use an EMF or WMF drawing in fixed material. Removing the image relationship loses visible content even when the author leaves the drawing untouched. Preserving arbitrary metafile bytes would delegate an open-ended record stream to a native renderer. An extension or a recognizable file header cannot establish which operations a file contains. For example, the [Windows metafile comment record](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-emf/0dbabbd2-c61d-4534-b526-b9431c494da8) can itself contain another metafile.

## Decision

Validate a closed subset of native drawing records at the Word template boundary. Check package declarations, internal relationships, drawing sites, record layouts, dimensions and resource budgets together. Only retain a drawing referenced by a surviving story. When an EMF has a supported redundant compatibility copy, verify its content against the primary image and remove the copy before packaging.

Use the same sanitized native artwork for template delivery, document snapshots and Word export. Preview that layout through the native document renderer. Keep general image sources, local image picking, WebView data URIs and editable body assets under ADR-0010. A graphic used as an embedded object's display does not grant permission to retain the object, activate a server or claim editable math support.

## Consequences

Supported drawings keep their native placement. Unsupported inputs produce diagnostics or fail package validation. Future record types need explicit parsing, resource accounting, negative tests and Word rendering checks. The importer cannot promise fidelity for every file with an EMF or WMF extension. Template size limits, body removal and the disclosure audit still apply.

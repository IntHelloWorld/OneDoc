# ADR-0014: Passive line drawings and transparent wrapping anchors in editable paragraphs

- **Status** Accepted
- **Related decisions** [ADR-0010](./0010-security-boundaries-and-image-policy.md), [ADR-0012](./0012-native-word-drawings.md)
- **Contracts** [ODXML](../specs/OD_FORMAT_AND_ODXML.md) and [Word](../specs/STYLE_AND_OOXML.md)

## Context

A legacy drawing may have an independent display image beside an embedded object. Editable documents need a way to place that artwork after the original package has been removed. Some drawings also use transparent shapes to reserve vertical space before ordinary paragraph text. The fixed-story vector validator deliberately rejects metafile escapes, and ordinary image assets are raster only.

## Decision

Provide a separate, explicit authoring path for a standalone placeable WMF display. The author selects just the display file. The reader accepts no package, links or object wrapper. It never reads or activates an embedding. Parse a closed vocabulary of drawing commands into a bounded, typed paragraph property. Discard non-drawing metadata, padding and comments. Recognize only the framed legacy comment subtype with the fixed marker, exact sizes, bounded geometry and count. All other escape records and unsupported operations fail the whole import.

The representation describes paths, rectangular fills, monochrome patterns, clipped text with explicit advances, a small set of fonts and the graphics state needed to draw them. Check integer coordinates, state transitions, live objects, saved selections, text encoding, command and rendering budgets. Never accept arbitrary bytes, opcodes, font names or XML. Generate a fresh header, records, padding and end marker in Rust from validated commands at export. Native templates, JPEG/PNG inputs and their existing security checks remain independent. No extra image type enters the WebView or general image resolver.

Allow either a single inline display in an otherwise empty body paragraph or an ordered pair or single transparent top-and-bottom wrapping anchor before its text. Resolve paragraph layout and reflow through the normal body emitter. Store no artwork in template styles. Use the same validation on save, load and export. Keep each paragraph one ledger element and reject unsupported tracked changes. Require explicit editing and a visible indication in approximate views. Microsoft Word is the fidelity check.

## Consequences

The static display can move or be replaced independently of any object server. Object editing and general metafile support remain outside this contract. Unsupported files require another authored asset. New operations require validation on both sides of the boundary, negative tests and native Word comparisons.

# ADR-0003: Fast/Slow Dual-Channel Preview Architecture (AST-to-CSS + `docx-preview`)

- **Status:** Accepted (Amended — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-003

---

## Context

Heavy browser-based Office suites (such as ONLYOFFICE or SuperDoc) or building a custom Canvas typesetting engine from scratch (like `canvas-editor`) introduce major drawbacks: the former bundles tens or hundreds of megabytes of assets under AGPLv3 licensing constraints, while the latter requires reimplementing CJK/Latin line breaking, glyph metrics, and complex table border collapsing, causing reflow stutter during AI token streaming or live style-slider adjustments.

## Decision

Adopt a **fast/slow dual-channel architecture**:
- **Fast Channel (interactive editing & AI streaming):** [PagedPreview.tsx](../../src/components/preview/PagedPreview.tsx) + [style/cssMapper.ts](../../src/lib/style/cssMapper.ts) map `DocBlock[] + StyleProfile` directly into lightweight DOM sheets scaled to true millimeter dimensions (`210mm x 297mm`, etc.), achieving 60fps updates with zero disk I/O; source mode uses virtualized CodeMirror 6 ([CodeEditor.tsx](../../src/components/CodeEditor.tsx)).
- **Slow Channel (final export & external `.docx` viewing):** Final exports compile asynchronously in Rust to standard OOXML; external third-party `.docx` files in the workspace render faithfully via `docx-preview` in [DocxPreviewPane.tsx](../../src/components/docx/DocxPreviewPane.tsx).

## Consequences

- **Benefits:** Fast iteration velocity, zero viral license risk, and highly responsive interactive editing.
- **Limitations:** The fast preview relies on CSS box-model approximations (an elastic single-sheet canvas marking explicit `page_break` blocks), whereas exact automatic page breaks and running headers/footers remain authoritative in exported `.docx` rendered by Word/WPS or `docx-preview`.

---

## Amendments

- **2026-11 (Live Architecture):**
  1. The fast channel `PagedPreview.tsx` evolved into an interactive paper canvas supporting visual page metrics, per-section orientation/header/footer previews, zoom scaling, inline block editing, and block-level Diff overlays synchronized bidirectionally with CodeMirror 6 ODXML source mode.
  2. Added an on-demand **Live True-DOCX Preview** channel: `compile_od_preview_base64` compiles the active `.od` AST to `.docx` bytes in Rust memory and renders via double-buffered `docx-preview`, enabling exact pagination and Word field verification without writing export files to disk.

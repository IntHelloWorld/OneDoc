# ADR-0009: Byte-Preserving Lossless `.docx` Patching & AST Redline Export

- **Status:** Accepted (2026-11; Amended 2026-12)
- **Related Specifications:** [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) · [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)

---

## Context

While [ADR-0001](./0001-ooxml-deterministic-compiler.md) establishes "semantic AST + deterministic compilation" for newly authored documents, real-world workflows frequently require reviewing and revising third-party `.docx` contracts, tenders, and official notices. Such files often contain complex themes, logos in headers/footers, SmartArt, field codes, floating shapes, or macros—importing them into OneDoc's semantic AST and re-compiling from scratch would silently discard unsupported OOXML parts, violating legal and enterprise requirements for zero collateral damage.

At the same time, when reviewing AI edits inside native OneDoc `.od` manuscripts, users need to export standard Word Track Changes `.docx` deliverables that external collaborators can accept or reject directly in Microsoft Word or WPS.

## Decision

1. **Enforce "read-only isolation + byte-preserving surgical patching" for external `.docx` (`inspect_docx_paragraphs` + `patch_docx`):**
   - Frontend and Agent layers treat workspace `.docx` files strictly as read-only (`od_*` tools refuse modification unless explicitly converted to `.od` by the user).
   - `docx_patcher` validates source archives via [zip_guard.rs](../../src-tauri/src/common/zip_guard.rs), scans exact byte offsets of `<w:p>` elements in `word/document.xml`, rewrites only targeted paragraph slices back into the original byte stream, and copies all untouched ZIP entries (themes, media, SmartArt, headers/footers, relationships) **byte-for-byte verbatim** into a separate output file (default `_patched.docx`).
   - Supports 5 `DocxPatchOperation` types (`replace_paragraph`, `find_replace`, `insert_after`, `delete_paragraph`, `add_comment`), defaulting to native Word `<w:ins>` / `<w:del>` Track Changes via CJK-aware token LCS (bounded by DP limit `400_000` to avoid pathological runtimes).
   - Enforces two critical OOXML integrity guards: (a) `insert_after` MUST strip `<w:sectPr>` when cloning `<w:pPr>` to avoid splitting sections inadvertently; (b) hard-deleting the sole remaining paragraph inside a `<w:tc>` table cell MUST retain an empty `<w:p>` placeholder and emit a warning so Word never flags the output as corrupt.
2. **Export AST Track Changes redlines for `.od` (`export_docx_redline`):**
   - Compiles `base_doc` and `proposed_doc` into `.docx` bytes in memory (accepting `od_path: Option<String>` to embed `.od` assets), maps top-level `w:body` slices deterministically to `DocBlock`s, aligns via block ID + CJK Bigram Dice similarity, and emits native Word Track Changes.

## Consequences

- **Benefits:** Enables genuinely lossless review and commenting on complex third-party `.docx` files alongside Word/WPS-ready redline deliverables for native `.od` manuscripts.
- **Costs & Red Lines:** `export_docx_redline` depends directly on `docx_compiler`'s deterministic `w:body` element emission order (including post-table spacer paragraphs and leading section fusion), making emission order an untouchable invariant locked by G2 + G4 Golden tests.

## Amendments

- **2026-12 (External `.docx` surgical patching retired):** Removed decision item 1 (`inspect_docx_paragraphs`, `patch_docx`, `docx_patcher/{patch.rs,comments.rs}`, `DocxPatchModal`, and the `inspect_docx_structure` / `patch_existing_docx` Agent tools) so OneDoc stays strictly focused on `.od` authoring, editing, and `.od` AST Track Changes redline export (`export_docx_redline`). External `.docx` files remain strictly read-only inputs for truth/approximate viewing, external app opening (`open_local_file`), reverse style extraction, and conversion into `.od`.

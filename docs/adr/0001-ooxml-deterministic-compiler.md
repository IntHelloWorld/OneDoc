# ADR-0001: Semantic AST + Deterministic Style Compiler Instead of LLM-Emitted OOXML or Python Scripts

- **Status:** Accepted (Amended — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-001

---

## Context

Common AI-driven Word authoring solutions typically follow one of two approaches:
1. Asking an LLM to generate or mutate raw OOXML fragments inside `.docx` directly.
2. Asking the model to emit and execute ad-hoc `python-docx` scripts on the fly.

In real-world document workflows—especially Chinese official documents (`GB/T 9704`), academic theses, and commercial bid proposals—both approaches exhibit structural weaknesses: OOXML depends on tight cross-part consistency across `styles.xml`, `numbering.xml`, and relationship IDs (`rId`), which models frequently corrupt; meanwhile, generating ad-hoc scripts causes fonts, line spacing, indentation, and table styling to drift across documents and forces the desktop app to bundle a full Python runtime.

## Decision

- Introduce a **semantic document model (`DocDocument` / `DocBlock`)** as the single intermediate representation shared across the Agent, UI preview, and file persistence.
- Introduce a **declarative style contract (`StyleProfile`)** describing page geometry, fonts, line spacing, indentation, heading numbering rules, and table styles independently of content.
- Compile `DocDocument + StyleProfile` deterministically into `.docx` via a pure-Rust compiler ([docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs)).

## Consequences

- **Benefits:** Formatting quality is 100% deterministic and reproducible; Agents avoid wasting tokens calculating points and TWIPS; any manuscript can switch cleanly between report, official-document, thesis, or bid layouts in under a second.
- **Limitations:** Phase 1 focuses on structured generation and clean export; importing external `.docx` files containing complex SmartArt, VBA macros, or floating drawings simplifies them into supported semantic blocks (lossless incremental patching of existing `.docx` files is planned for Phase 2).

---

## Amendments

- **2026-11 (Live Architecture):**
  1. The semantic document model now comprises **13 `DocBlock` variants**, and disk persistence uses `.od` ZIP containers with constrained XHTML (ODXML), documented in [ADR-0007](./0007-od-zip-container-and-odxml.md) and [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md).
  2. Lossless incremental patching and AST Track Changes redline export for existing `.docx` files are shipped in `docx_patcher` (see [ADR-0009](./0009-lossless-docx-patcher-and-redline.md)).
  3. Shared foundation modules (`src-tauri/src/common/` and `src-tauri/src/ooxml/`) cleanly decouple `docx_compiler` from `od_format`; `export_docx`, `export_docx_redline`, and `export_pdf` all accept `od_path: Option<String>` to render embedded `.od` images end-to-end.

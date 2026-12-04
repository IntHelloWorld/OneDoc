# ADR-0004: Isomorphic Deterministic Multi-Level Heading Numbering

- **Status:** Accepted (Amended — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-004

---

## Context

Microsoft Word's native `w:numbering` multi-level list XML is notoriously fragile across different versions of Word and WPS—especially when mixed with Chinese official/proposal conventions such as `一、`, `（一）`, or `第X章`—frequently leading to lost prefixes, misaligned indents, or corrupted restart state.

## Decision

- Declare 4-level numbering templates explicitly inside `StyleProfile.numbering` (supporting both `{zh1}` Chinese numerals and `{n1}` Arabic placeholders).
- Implement an **identical counter state machine and duplicate-prefix guard** in both frontend ([style/cssMapper.ts](../../src/lib/style/cssMapper.ts)) and backend ([docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs)) so headings with matching prefixes are never double-prefixed, emit computed numbering text directly into heading runs at compile time, and preserve `<w:outlineLvl>` so Word's Navigation Pane and automatic TOC remain fully functional.
- Instruct the Agent via its system prompt ([agent/index.ts](../../src/lib/agent/index.ts)) to emit clean, unprefixed titles in `heading.text`.

## Consequences

- **Benefits:** Heading numbering matches 100% between OneDoc preview and Microsoft Word / WPS across Chinese official documents and bid proposals; switching style templates instantly rewrites all headings cleanly across styles such as `1.1`, `一、（一）`, or `第一章`.
- **Limitations:** If a user manually drags and reorders headings inside Word after export, text-baked numbers must be updated in Word (or re-compiled from OneDoc).

---

## Amendments

- **2026-11 (Native Rust & TS Isomorphic Engine):**
  1. Extended the state machine with `schemeId`, `suffix` (`"none" | "space"`), `unnumberedTitles`, H1 unnumbered subtree propagation (`inUnnumberedH1`), anti-false-strip protection for 4-digit years/decimals/phrases, and stale cross-reference detection (full spec in [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)).
  2. Extracted a native Rust L1 numbering engine ([src-tauri/src/numbering/mod.rs](../../src-tauri/src/numbering/mod.rs): `numerals`, `parser`, `plan`, `cross_ref`) consumed directly by `docx_compiler/` and `docx_patcher::export_docx_redline` (removing legacy `format_heading_number`), locked to [src/lib/numbering/index.ts](../../src/lib/numbering/index.ts) via 5 shared Golden fixtures in `src-tauri/tests/fixtures/numbering/*.json` ([numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs)).
  3. Removed the temporary frontend pre-compile injector `prepareDocForCompile` from `src/lib/tauri/documentApi.ts`, achieving true end-to-end native isomorphism.

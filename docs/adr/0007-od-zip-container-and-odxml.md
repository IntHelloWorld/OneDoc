# ADR-0007: `.od` ZIP Container, Constrained XHTML (ODXML) & Native Crash Recovery

- **Status:** Accepted (2026-11)
- **Superseded by ADR-0017** in part. Decision 2 on ID omission and tolerant XML reads changes only for [multi-body writing](./0017-multi-body-writing.md).
- **Related Specifications:** [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) · [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md)

---

## Context

Early OneDoc prototypes stored documents as flat JSON (`.onedoc.json`) or plain Markdown. As document size and formatting richness grew, four structural bottlenecks emerged:
1. **Payload bloat from inline images:** Embedding Base64 images inside a single text file inflated documents to megabytes, slowing editors and polluting AI Agent context windows.
2. **Missing layout snapshot isolation:** Storing only a `styleProfileId` without the bound template snapshot and local overrides caused silent layout drift across machines or after global template updates.
3. **Brittle LLM edits over raw JSON:** JSON syntax is fragile under model edits (escaping, trailing commas, deep nesting) and ill-suited to line- or section-addressed MultiEdit workflows.
4. **Browser `localStorage` limits for crash recovery:** `localStorage` imposes a ~5 MiB quota and blocks the main thread synchronously, failing or losing drafts on large or image-heavy documents.

## Decision

1. **Adopt `.od` standard ZIP single-file containers:** Each `.od` file is an unencrypted DEFLATE ZIP archive containing 4 top-level metadata/source entries (`manifest.json`, `doc.xml`, `style.json`, `overrides.json`) plus content-addressed binaries under `assets/<sha256_16>.<ext>`, bounded at `20 MiB` per entry, `64 MiB` total uncompressed, and `1024` entries via [zip_guard.rs](../../src-tauri/src/common/zip_guard.rs).
2. **Represent body text as constrained XHTML (ODXML) stripped of presentation markup:** `doc.xml` encodes only the 13 semantic `DocBlock` elements without visual `style`/`font`/`class`/`id` attributes, following a **read-lenient / write-strict** policy (lenient sanitization with warnings on read; canonical Rust-aligned serialization on write, omitting `<num>` when auto-numbering is enabled) verified by 16 profile-less cross-language Golden fixtures in `src-tauri/tests/fixtures/odxml/`.
3. **Use Rust atomic disk persistence as sole authority:** `write_od_file` and `create_od_file` write via sibling temp files + `sync_all()` + atomic replacement while deduplicating assets and garbage-collecting unreferenced `assets/*`.
4. **Persist crash-recovery drafts natively in Rust ([recovery.rs](../../src-tauri/src/recovery.rs)):** Retire `localStorage` draft recovery completely in favor of `<app_data_dir>/recovery/{path|doc}_<sha256_32hex>.json` (`save_recovery_draft` / `load_recovery_draft` / `clear_recovery_draft`) with a `20 MiB` XML limit, Windows path-key normalization, fail-fast corrupt JSON reporting, and zero silent `localStorage` fallback.

## Consequences

- **Benefits:** Portable single-file sharing with self-contained images and template snapshots, clean readable semantic XML for AI Agents free of Base64 noise, and reliable crash recovery unconstrained by browser storage quotas.
- **Costs:** Both Rust and TypeScript maintain ODXML codecs and `DocBlock` definitions, requiring continuous enforcement via the 16 cross-language fixtures, `verify-docs.mjs` `INV-3`, and compile-time exhaustiveness (no Rust `_ =>` wildcards; TypeScript `assertNever`).

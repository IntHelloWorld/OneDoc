# ADR-0008: Global `.ods` Style Library & Document-Scoped RFC 6901 Overrides

- **Status:** Accepted (Partially Superseded by [ADR-0011](./0011-odtpl-unified-template-and-studio.md) — 2026-12)
- **Related Specifications:** [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)

---

## Context

Document authors require two orthogonal styling capabilities:
1. **Cross-workspace template reuse:** Official document (`GB/T 9704`), academic thesis, bid proposal, and corporate report templates should be configured once, shared across every workspace on the machine, and importable/exportable as `.ods` files.
2. **Document-scoped adjustments without global side effects:** Tweaking a header string, font size, or heading numbering toggle on one manuscript must never mutate the global template or alter unrelated documents.

Earlier iterations stored styles inside workspace `.onedoc/styles/` folders or browser `localStorage`, preventing cross-workspace sharing and conflating global template upgrades with per-document tweaks.

## Decision

1. **Move machine-global custom styles to `<app_data_dir>/styles/<styleId>.ods`:**
   - Wrap profiles in UTF-8 JSON `OdStyleFile { format: "onedoc-style", schemaVersion: 1, profile: StyleProfile }` (`5 MiB` file limit) written via `atomic_write`.
   - Enforce `validate_style_id` (1–128 ASCII `[A-Za-z0-9_-]`, blocking path separators and Windows reserved device names) and `validate_style_profile` (positive dimensions and usable content bounds).
   - Reject ZIP magic (`PK\x03\x04`, etc.) and NUL bytes in `parse_ods_file` to block accidental LibreOffice Calc `.ods` imports; auto-rename colliding IDs against the 4 built-in presets to `custom-<id>-<6hex>`.
   - Migrate legacy `.onedoc/styles/` and `localStorage` styles via one-time read-only `migrate_legacy_styles`, and remove legacy `load_workspace_styles` / `save_workspace_style` IPC commands.
2. **Enforce two-layer "template snapshot + RFC 6901 Overrides" isolation inside `.od` packages:**
   - Each `.od` archive stores `style.json` (baseline template snapshot) alongside `overrides.json` (flat `Record<JsonPointer, Value>` following RFC 6901 `~1`→`/` before `~0`→`~` decoding, prototype-pollution guards, and wholesale array replacement).
   - Maintain a synchronized optional-pointer allowlist (`is_known_optional_style_pointer`) across Rust and TypeScript so overriding omitted `None`/`undefined` fields never triggers false orphan warnings.
   - Compute deterministic `manifest.json.templateHash` via key-sorted Canonical JSON + pure-Rust / pure-TS FIPS 180-4 SHA-256 to surface precise upgrade conflict prompts when a global template evolves.

## Consequences

- **Benefits:** Complete decoupling between machine-wide templates and single-document tweaks; portable rendering across machines via `style.json`; precise upgrade conflict detection instead of silent overwrites.
- **Costs:** `compute_style_hash` (Canonical JSON float normalization + SHA-256) and the optional-pointer allowlist form sensitive cross-boundary contracts that MUST remain synchronized across Rust and TypeScript via Golden fingerprint tests.

---

## Amendments

- **2026-12 (Partial Supersession by [ADR-0011](./0011-odtpl-unified-template-and-studio.md)):**
  1. **Decision Item 1 (global `<app_data_dir>/styles/*.ods` library & 6 `.ods` IPC commands) is superseded by [ADR-0011](./0011-odtpl-unified-template-and-studio.md):** External template exchange, import, export, and sharing unify on `.odtpl` (sanitized OOXML `.dotx` ZIP + single managed `customXml/item1.xml`), while `style_store/{ods_codec.rs,store.rs}`, `template_pkg/migrate.rs`, `OdStyleFile`, legacy `localStorage` migration keys, and the 6 `.ods` IPC commands (`list_installed_styles`, `save_installed_style`, `delete_installed_style`, `export_style_ods`, `import_style_ods`, `migrate_legacy_styles`) are retired (`56 -> 50` commands). OneDoc stops reading `<app_data_dir>/styles/*.ods` while strictly never silently deleting pre-existing user `.ods` files on disk.
  2. **Decision Item 2 remains active:** Document-scoped `.od` isolation (`style.json` bound template snapshot + RFC 6901 `overrides.json`), the synchronized optional-pointer allowlist (`is_known_optional_style_pointer`), post-merge `validate_style_profile` validation, and deterministic `compute_style_hash` (Canonical JSON + pure-Rust / pure-TS FIPS 180-4 SHA-256) remain active and unchanged.

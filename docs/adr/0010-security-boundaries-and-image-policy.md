# ADR-0010: Security Boundaries, Image Whitelist Policy, Known Limitations & Local Gates

- **Status:** Accepted (2026-11)
- **Related Specifications:** [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) · [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) · [AGENTS.md](../../AGENTS.md)

---

## Context

OneDoc is a desktop application combining local filesystem I/O, ZIP/OOXML unpacking, WebView rendering, child-process invocation (Node Sidecar, LibreOffice, Edge/Chrome, Word COM), and AI Agent tool execution. To keep engineering invariants explicit during ongoing maintenance, the project separates:
1. **Enforced security boundaries** implemented at parse and IPC edges that MUST NEVER regress.
2. **Out-of-scope Known Limitations** representing intentional local-development trade-offs (not accidental bugs) slated for dedicated hardening prior to public distribution rather than opportunistic fixes inside unrelated PRs.
3. **Authoritative local verification gates** for Windows desktop development.

## Decision

### 1. Enforced Security Defenses (Non-Regressable)
1. **Unified image `src` whitelist ([common/image.rs](../../src-tauri/src/common/image.rs)):**
   - `doc.xml` parsers, `.od` writers, DOCX compilers, and PDF HTML exporters share `classify_safe_img_src`, allowing only empty placeholders, strict single-segment `assets/[A-Za-z0-9._-]+` (legacy multi-segment `assets/...` tolerated read-only with Zip-Slip checks and warning), base64 raster `data:image/(png|jpeg|jpg|gif|webp|bmp);base64,...`, and non-auto-fetched `http(s)://` URLs.
   - Local filesystem paths, Windows UNC (`\\host\share`), `file://`, `javascript:`, `vbscript:`, `data:image/svg+xml`, and `data:image/tiff` (on write) are blocked cleanly.
2. **UI-exclusive local image picker:** `read_local_image_data_uri` rejects UNC paths, enforces `fs::canonicalize` workspace containment when `workspace_root` is provided, caps reads at `20 MiB`, validates raster magic bytes, and **MUST NOT** be exposed as an Agent tool.
3. **Unified archive security guard ([common/zip_guard.rs](../../src-tauri/src/common/zip_guard.rs)):** Both `.od` and `.docx` readers block Zip-Slip paths (absolute paths, backslashes, drive letters, NUL, `.`/`..`) and decompression bombs (default `20 MiB`/entry, `64 MiB` total, `1024` entries).
4. **Sensitive IPC & credential defenses:**
   - `delete_workspace_file` canonicalizes paths to assert strict workspace containment.
   - `open_external_url` allows `http://`/`https://` only and passes the URL on Windows through `$env:ONEDOC_OPEN_URL` to prevent shell injection.
   - `auth.json` cross-process locking rejects unsafe path-level stale `rmdir` (`ELOCKSTALE`), refuses to overwrite corrupt JSON, and creates files with current-user-only Windows DACLs; `onedoc.customEndpointDraft.v1` strips and scrubs plaintext `apiKey` fields.
   - Crash-recovery drafts ([recovery.rs](../../src-tauri/src/recovery.rs)) derive filenames exclusively from SHA-256 hashes, preventing path traversal and Windows reserved-name bugs.

### 2. Formally Registered Out-of-Scope Known Limitations
These three baselines apply during the local desktop development phase and **MUST NOT** be modified opportunistically in unrelated refactoring PRs; each will be resolved in a dedicated milestone prior to public end-user installer distribution:
1. **Permissive WebView CSP:** [tauri.conf.json](../../src-tauri/tauri.conf.json) sets `"security": { "csp": null }`.
2. **Unconfined basic file read/write IPCs:** `read_text_file`, `write_text_file`, and `read_file_base64` accept arbitrary absolute paths without enforcing workspace-root containment (unlike `delete_workspace_file` and `read_local_image_data_uri`).
3. **Sidecar host `node` dependency:** [pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) depends on host `node` (or `ONEDOC_NODE_PATH`) at runtime; `agent-sidecar/dist/server.js` and a Node runtime are not yet bundled inside the installer.

### 3. Local Windows Verification Gates & Legacy Doc Retirement
- **No cloud CI workflows:** This repository intentionally omits `.github/workflows/`; all PRs and milestones are gated locally on Windows via `npm run verify` (frontend/Sidecar typecheck & unit tests, cycle checks, Vite build, Rust `cargo test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `node scripts/verify-docs.mjs`) plus the 12-step `npm run tauri dev` desktop smoke checklist.
- **Zero-stub legacy cleanup:** Legacy documents (`docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`) were removed directly with zero redirect stubs once superseded by the structured `docs/` layout and `ADR-0001`–`ADR-0010`.

## Consequences

- **Benefits:** Keeps active security defenses non-negotiable while preventing scope creep around unscheduled CSP, IPC confinement, or Sidecar bundling work, aligned with the local Windows development workflow.
- **Costs:** Before shipping public end-user installers, dedicated milestones MUST address all three Known Limitations and record superseding ADRs.

## Amendments

- **2026-12** The unused `delete_workspace_file` command and its deletion implementation were removed. The local image reader retains its workspace containment check. The file I/O limitations above remain unchanged.

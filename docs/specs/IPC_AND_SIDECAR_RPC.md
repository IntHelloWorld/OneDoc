# OneDoc Tauri IPC & Pi Sidecar RPC Protocol Specification

> This document is the **Single Source of Truth (SSOT)** for OneDoc's Tauri Commands, Tauri Events, wire serialization contracts, crash-recovery persistence, Pi Sidecar JSONL RPC protocol (`@onedoc/agent-protocol`), and three-channel authentication / credential locking. Verified against [lib.rs](../../src-tauri/src/lib.rs), [commands/mod.rs](../../src-tauri/src/commands/mod.rs), [recovery.rs](../../src-tauri/src/recovery.rs), [render_service/mod.rs](../../src-tauri/src/render_service/mod.rs), [pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs), [workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs), [src/lib/tauri/index.ts](../../src/lib/tauri/index.ts), [odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts), [rpc.ts](../../agent-sidecar/src/protocol/rpc.ts), [runtime.ts](../../agent-sidecar/src/runtime.ts), [streamRouter.ts](../../agent-sidecar/src/streamRouter.ts), [authManager.ts](../../agent-sidecar/src/authManager.ts), [credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts), and [providerUtils.ts](../../src/lib/providerUtils.ts). For the 13 Agent tool contracts and `docLinter`, see [AGENT_TOOLS_AND_LINTER.md](./AGENT_TOOLS_AND_LINTER.md).

---

## 1. Tauri Commands Contract (56 Active Commands)

### 1.1 Auto-Verified Command Index

<!-- AUTO-GEN:IPC-COMMANDS -->
> **Auto-verified Tauri Commands Index (56 total, alphabetical):** `analyze_docx_styles` · `apply_role_mapping_to_profile` · `audit_dotx_template_leak` · `cancel_dotx_edit_copy` · `cancel_render` · `check_installed_fonts` · `clear_recovery_draft` · `close_studio_draft_session` · `commit_dotx_upgrade` · `compile_od_preview_base64` · `create_od_file` · `create_sample_workspace` · `delete_dotx_template` · `delete_workspace_file` · `export_docx` · `export_docx_redline` · `export_dotx_edit_copy` · `export_odtpl_template` · `export_pdf` · `extract_docx_style_profile` · `extract_docx_text` · `extract_od_text` · `extract_pdf_text` · `get_render_engines` · `get_workspace_watch_status` · `import_docx_to_ast_with_mapping` · `import_dotx_template` · `install_embedded_dotx_from_od` · `list_dotx_templates` · `load_recovery_draft` · `open_external_url` · `open_local_file` · `open_studio_draft_session` · `pi_send_command` · `pi_sidecar_status` · `pi_start_sidecar` · `pi_stop_sidecar` · `read_file_base64` · `read_local_image_data_uri` · `read_od_file` · `read_text_file` · `read_workspace_file` · `reload_dotx_edit_copy` · `render_docx_pdf` · `render_studio_draft_pdf` · `save_document_as_dotx_template` · `save_recovery_draft` · `save_studio_template` · `scan_workspace` · `search_workspace` · `unwatch_workspace` · `update_dotx_heading_numbering_mode` · `update_dotx_template_payload` · `watch_workspace` · `write_od_file` · `write_text_file`
<!-- /AUTO-GEN:IPC-COMMANDS -->

> **Cross-boundary contract lock:** [ipcContract.golden.test.ts](../../tests/contracts/ipcContract.golden.test.ts) asserts strict **56 == 56** bidirectional set equality between Rust `generate_handler!` and all `invoke()` calls across `src/lib/tauri/*.ts`; `node scripts/verify-docs.mjs` (`INV-1`) locks the Rust handler registry against this specification. All legacy unreferenced commands, the 6 retired `.ods` style library commands, and `llm_proxy.rs` are permanently removed.

### 1.2 Commands by Domain

#### A. Workspace Files & Directory Watching (11 Commands · [workspaceApi.ts](../../src/lib/tauri/workspaceApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `scan_workspace` | `async` (`spawn_blocking`) | `rootPath` | `FileTreeNode[]` | Recursively scans supported extensions (`.od`/`.docx`/`.doc`/`.pdf`/`.md`/`.txt`/`.json`), max depth `6`, ignores hidden & dependency dirs; errors `[WORKSPACE_NOT_FOUND]` / `[NOT_A_DIRECTORY]` / `[PERMISSION_DENIED]` |
| `watch_workspace` | `async` (`spawn_blocking`) | `rootPath` | `number` (`watchId`) | Starts recursive `notify` watch; tears down any prior handle before rebinding to prevent zombie watchers; returns monotonic `watchId` |
| `unwatch_workspace` | `async` | `watchId` | `boolean` | Stops the watch only when `watchId` matches the active or pending watch and returns `true` |
| `get_workspace_watch_status` | `async` | `watchId` | `WorkspaceWatchStatus` | Reports watch lifecycle state (`active` / `stopped` / `superseded` / `detached_emit_error` / `detached_task_exited` / `unknown`) |
| `read_workspace_file` | `async` (`spawn_blocking`) | `path` | `WorkspaceFileContent` | Classifies extension; `.od`/`.docx` return empty text (handled by dedicated commands), `.pdf` extracts text via `lopdf`, other types read UTF-8 |
| `read_text_file` | `async` (`spawn_blocking`) | `path` | `string` | Reads UTF-8 text file directly (Known Limitation: accepts arbitrary absolute paths; see [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md)) |
| `write_text_file` | `async` (`spawn_blocking`) | `path`, `content`, `createNew?` | `void` | Writes UTF-8 text; when `createNew: true`, fails if target already exists, otherwise creates parent dirs and overwrites |
| `read_file_base64` | `async` (`spawn_blocking`) | `path` | `string` | Reads file bytes as standard Base64 (used to feed read-only `.docx` to `docx-preview`) |
| `delete_workspace_file` | `async` (`spawn_blocking`) | `workspaceRoot`, `filePath` | `void` | Runs `fs::canonicalize` on both paths and **MUST** verify `target.starts_with(root)`, blocking path-traversal deletes |
| `search_workspace` | `async` (`spawn_blocking`) | `rootPath`, `query`, `maxResults?`, `caseSensitive?` | `WorkspaceSearchHit[]` | Full-text search across `.od`/`.docx`/`.pdf`/`.md`/`.txt`/`.json`; max depth `8`, plain-text cap `2 MiB` per file, `maxResults` clamped to `[1, 500]` (default `50`) |
| `create_sample_workspace` | `async` (`spawn_blocking`) | `targetDir` | `string` | Generates sample workspace (sample `.od`, `.docx`, `.md` files) and returns canonical directory path |

#### B. `.od` Package & Restricted Local Image Reader (6 Commands · [documentApi.ts](../../src/lib/tauri/documentApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `read_od_file` | `async` (`spawn_blocking`) | `path` | `OdPackagePayload` | Unpacks and validates `.od` ZIP (`<= 20 MiB`/entry, `<= 64 MiB` total, `<= 1024` entries, Zip-Slip guard); parses `manifest.json` / `doc.xml` / `style.json` / `overrides.json` / `assets/*` and optional `template.dotx` metadata |
| `write_od_file` | `async` (`spawn_blocking`) | `path`, `doc`, `templateSnapshot`, `docOverrides?`, `workspaceRoot?`, `sourceOdPath?`, `fallbackAssets?`, `nativeTemplateId?`, `nativeShellHash?`, `nativeTemplateRevision?` | `OdSaveResult` | Normalizes `doc.xml` via authoritative Rust writer, deduplicates `assets/*`, preserves/pins or embeds optional `template.dotx` (clearing explicitly when `nativeTemplateId == ""`, inheriting embedded snapshot when pinned `shellHash` and optional `nativeTemplateRevision` match, or embedding upgraded pure-metadata snapshots by revision), garbage-collects unreferenced assets, and atomically replaces file (JS wrapper dispatches `createNew` to `create_od_file`) |
| `create_od_file` | `async` (`spawn_blocking`) | `path`, `doc`, `templateSnapshot`, `docOverrides?`, `workspaceRoot?`, `nativeTemplateId?`, `nativeShellHash?`, `nativeTemplateRevision?` | `OdSaveResult` | Exclusive creation (`create_new: true`); resolves exact pinned/library `.dotx` shell (by revision when supplied) when bound and fails if target exists or pinned version mismatches |
| `compile_od_preview_base64` | `async` (`spawn_blocking`) | `doc`, `style`, `odPath?`, `workspaceRoot?`, `nativeTemplateId?`, `nativeShellHash?`, `headingNumberingMode?` | `string` | Compiles high-fidelity `.docx` bytes in memory (resolving `NativeShell` with embedded `.od` -> `_pinned` -> library priority) and returns Base64 for the Live True-DOCX Preview channel |
| `extract_od_text` | `async` (`spawn_blocking`) | `path` | `string` | Extracts plain text from an `.od` archive for reference file reading and workspace search |
| `read_local_image_data_uri` | `async` (`spawn_blocking`) | `imagePath`, `workspaceRoot?` | `string` | **UI file picker only; MUST NOT be exposed to Agent tools.** Rejects UNC paths, enforces workspace containment (`canonicalize`), caps at `20 MiB`, and validates PNG/JPEG/GIF/WebP/BMP magic bytes |

#### C. Native Crash-Recovery Draft Persistence (3 Commands · [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `save_recovery_draft` | `async` (`spawn_blocking`) | `draft: RecoveryDraft` | `RecoveryDraft` | Atomically writes `<app_data_dir>/recovery/{path\|doc}_<sha256_32hex>.json`; requires non-empty `docId`/`xml` with `xml <= 20 MiB`; fills UTC ISO `savedAt` when missing |
| `load_recovery_draft` | `async` (`spawn_blocking`) | `filePath?`, `docId?` | `RecoveryDraft \| null` | Requires at least one lookup key; prefers `filePath` then `docId`; `24 MiB` read cap; malformed JSON returns an explicit error instead of failing silently |
| `clear_recovery_draft` | `async` (`spawn_blocking`) | `filePath?`, `docId?` | `boolean` | Removes candidate drafts for `filePath` and/or `docId`; returns `true` if at least one file was deleted, `false` when idempotently absent |

#### D. Global Template Library (`.odtpl` & `<app_data_dir>/templates/*.dotx` · 14 Commands · [styleApi.ts](../../src/lib/tauri/styleApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `list_dotx_templates` | `async` (`spawn_blocking`) | None | `DotxTemplateEntry[]` | Strictly read-only enumeration of `<app_data_dir>/templates/*.dotx` via `read_dotx_entry_from_bytes` (`<= 8 MiB` `MAX_DOTX_ARCHIVE_BYTES`; never rewrites files or reads legacy `<app_data_dir>/styles/*.ods`) |
| `import_dotx_template` | `async` (`spawn_blocking`) | `sourcePath`, `nameOverride?` | `DotxTemplateEntry` | Supports `.odtpl` (`<= 8 MiB`, `<= 64` entries, strict `validate_managed_odtpl_bytes` requiring managed metadata and rejecting `shell_refreshed` drift as `[ODTPL_HASH_DRIFT]`) and raw Word sources `.dotx`/`.docx`/`.doc`/`.dot` (leading-magic routing, up to `32 MiB` / `512` entries source intake sanitized down to `<= 8 MiB` / `<= 64` entries; rejects `.docm`/`.dotm` and `OLE2` `.docx`/`.dotx` as `[ENCRYPTED_DOCX]`), remaps colliding built-in IDs to `tpl-<8hex>`, writes `<app_data_dir>/templates/<id>.dotx`, and pins verified snapshot in `_pinned/` |
| `delete_dotx_template` | `async` (`spawn_blocking`) | `templateId` | `boolean` | Validates `templateId` and deletes `<app_data_dir>/templates/<templateId>.dotx` |
| `install_embedded_dotx_from_od` | `async` (`spawn_blocking`) | `odPath`, `overwrite?` | `DotxTemplateEntry` | Extracts optional `template.dotx` embedded inside an `.od` archive, installs it into `<app_data_dir>/templates/`, and pins its verified snapshot in `_pinned/` |
| `update_dotx_heading_numbering_mode` | `async` (`spawn_blocking`) | `templateId`, `mode`, `expectedRevision?` | `DotxTemplateEntry` | Serializes per `templateId` (`with_template_write_lock`), enforces optional whole-package CAS (`[TEMPLATE_CAS_CONFLICT]`), and persists `"native" \| "suppress" \| "none"` heading numbering strategy into the `.dotx` dual-channel metadata |
| `export_dotx_edit_copy` | `async` (`spawn_blocking`) | `templateId`, `odPath?`, `expectedShellHash?`, `openExternally?` | `TemplateEditCopySessionInfo` | Converts bound `.dotx` snapshot into an editable `.docx` copy under `<app_data_dir>/template-edits/`, registers an active edit session with baseline SHA-256, `baseTemplateRevision`, and mtime, and optionally launches external Word/WPS |
| `reload_dotx_edit_copy` | `async` (`spawn_blocking`) | `sessionId`, `currentDocFields?` | `TemplateReloadDiff` | Checks Windows OS sharing lock & Office `~$...` lockfiles, validates & sanitizes the modified copy, rejects missing/corrupt OneDoc metadata fail-fast, stages candidate bytes under a single-use `candidateToken`, and returns fixed-zone, style, field-schema, and reuse-payload diffs |
| `commit_dotx_upgrade` | `async` (`spawn_blocking`) | `sessionId`, `candidateToken`, `expectedBaseShellHash`, `applyToLibrary?`, `expectedBaseRevision?` | `DotxTemplateEntry` | Verifies active session, single-use `candidateToken`, baseline `shellHash`, and optional `expectedBaseRevision`, enforces per-`templateId` write lock + live disk CAS (`[TEMPLATE_CAS_CONFLICT]`), fail-fast pins prior & upgraded snapshots into `_pinned/` + `_pinned/rev/`, optionally saves to `<app_data_dir>/templates/<id>.dotx` when `applyToLibrary` is true (default), and cleans up temporary session state |
| `cancel_dotx_edit_copy` | `async` (`spawn_blocking`) | `sessionId` | `boolean` | Discards staged candidate bytes and deletes the temporary edit-copy `.docx` file cleanly |
| `update_dotx_template_payload` | `async` (`spawn_blocking`) | `templateId`, `skeleton?`, `clearSkeleton?`, `snippets?`, `clearSnippets?`, `expectedRevision?` | `DotxTemplateEntry` | Serializes per `templateId`, enforces optional whole-package CAS (`[TEMPLATE_CAS_CONFLICT]`), validates Heading-only `skeleton` (`DocBlock::Heading` or `[]`) and pure-text/table `snippets` (rejecting `Image`, snippet count `<= 64`, per-snippet JSON `<= 256 KiB`, `customXml/item1.xml <= 2 MiB`), and updates `<skeletonJson>`/`<snippetsJson>` inside single `customXml/item1.xml` |
| `save_document_as_dotx_template` | `async` (`spawn_blocking`) | `request: SaveAsTemplateRequest` | `DotxTemplateEntry` | Creates a new sanitized `<app_data_dir>/templates/<id>.dotx` carrying baked styles/slot `sectPr` (`bake_style_into_shell` with `SplitDerived`), optional pure-text/table initial `skeleton` + `snippets`, and optional base `.dotx` fixed zones while stripping customer field values & images |
| `audit_dotx_template_leak` | `async` (`spawn_blocking`) | `request: TemplateLeakAuditRequest` | `TemplateLeakAuditReport` | Runs L1 read-only pre-save leak audit (`scan_template_leak_audit`) across library `.dotx`, `.od` snapshots, or external `.odtpl`/`.dotx`/`.docx` files (enforcing `8 MiB`/`32 MiB` caps & macro rejection), returning fixed-zone literals (excluding placeholders & dynamic fields), embedded media PNG/JPEG/WEBP dimensions & referencing parts, skeleton outline headings, `docProps/custom.xml` field usage, sanitization notices, and complex header/footer lock status |
| `save_studio_template` | `async` (`spawn_blocking`) | `request: StudioTemplateSaveRequest` | `StudioTemplateSaveResult` | Surgically bakes `effectiveProfile` into `word/styles.xml` (`basedOn`-cascade-safe + optional `table` style) and body-slot `slot_sect_pr_xml` (`bake_style_into_shell`) while protecting cover `prefix_xml`, trailing 3-section `sect_pr_xml`, native `word/numbering.xml`, and complex headers/footers; enforces `[BUILTIN_READONLY]`, whole-package CAS (`[TEMPLATE_CAS_CONFLICT]`), `[SHARED_STYLE_CONFLICT]` vs `SplitDerived`, and Mode B split confirmation (`applyToLibrary` / `upgradeCurrentDocument`) |
| `export_odtpl_template` | `async` (`spawn_blocking`) | `templateId`, `outputPath`, `expectedRevision?`, `profileOverride?` | `string` | Validates `templateId` & optional CAS `expectedRevision` (or synthesizes a managed `.odtpl` package for built-in presets, verifying optional `profileOverride.id` matches), enforces `validate_managed_odtpl_bytes`, and atomically writes standalone `.odtpl` |

#### E. DOCX / PDF Compilation, Import & Font Checks (10 Commands · [documentApi.ts](../../src/lib/tauri/documentApi.ts) & [styleApi.ts](../../src/lib/tauri/styleApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `export_docx` | `async` (`spawn_blocking` + optional `render_service` TOC pre-pass) | `doc`, `style`, `outputPath`, `workspaceRoot?`, `odPath?`, `nativeTemplateId?`, `nativeShellHash?`, `headingNumberingMode?` | `string` | When `DocBlock::Toc` is present and an active un-broken render engine exists, runs up to 2 `BookmarkInjectionMode::Preview` convergence passes (`RenderServiceManager::converge_toc_hints_for_export` -> `pdf_reader::extract_pdf_bookmark_pages` -> `compute_printed_heading_pages` honoring `IndependentPage` cover and `SectionBreak.page_number_start` offsets while unconditionally removing `<cache_dir>/tmp/` and one-shot `export-toc:*` cache artifacts); then deterministically compiles the final `.docx` in pure Rust (`BookmarkInjectionMode::Disabled`, never `Word.SaveAs`) resolving embedded `.od` -> `_pinned` -> library `NativeShell` and `.od` `assets/*`, omitting `w:dirty="true"` and `<w:updateFields>` once converged |
| `export_docx_redline` | `async` (`spawn_blocking`) | `baseDoc`, `proposedDoc`, `style`, `outputPath`, `author?`, `odPath?`, `nativeTemplateId?`, `nativeShellHash?`, `headingNumberingMode?` | `string` | Compiles base and proposed docs (preserving pinned `NativeShell` when applicable) and generates `.docx` with native Word `<w:ins>`/`<w:del>` revisions |
| `export_pdf` | `async` (`spawn_blocking`) | `doc`, `style`, `outputPath`, `workspaceRoot?`, `htmlContent?`, `odPath?`, `nativeTemplateId?`, `nativeShellHash?`, `headingNumberingMode?` | `PdfExportResult` | Resolves `.od` embedded `assets/*` and pinned `NativeShell`; fallback chain: `Word COM (Windows)` → `LibreOffice` → `Edge/Chrome Headless` → `{ ok: false, fallbackPrint: true }` |
| `check_installed_fonts` | `async` (`spawn_blocking`) | `fonts: string[]` | `FontCheckResult[]` | Inspects system OpenType `name` tables (including localized `zh-CN` families) via pure-Rust `fontdb` with CJK/English alias equivalence groups and reports 3-state `status` (`"exact" \| "alias" \| "missing"`), `installed`, optional `resolvedFamily?`, and optional `matchedFile?` |
| `extract_docx_style_profile` | `async` (`spawn_blocking`) | `path`, `baseProfile` | `ExtractedStyleResult` | Resolves `.doc`/`.dot` via `RenderServiceManager::ensure_docx_from_word_file`, then runs `analyze_docx_styles` to return auto-mapped `StyleProfile` and summary |
| `analyze_docx_styles` | `async` (`spawn_blocking`) | `path`, `baseProfile` | `DocxStyleAnalysis` | Resolves `.doc`/`.dot` via leading-magic routing / cached `ConvertDocToDocx`, then inspects `.docx` theme, style inheritance (`<= 10` levels), numbering, and page layout to produce deterministic `InferredRoleCluster`s |
| `apply_role_mapping_to_profile` | Sync | `analysis`, `mapping` | `StyleProfile` | Synthesizes final `StyleProfile` from confirmed cluster-to-role mapping |
| `import_docx_to_ast_with_mapping` | `async` (`spawn_blocking`) | `path`, `styleProfileId`, `roleOverrides?` | `DocDocument` | Resolves `.doc`/`.dot` via leading-magic routing / cached `ConvertDocToDocx` and converts into semantic `DocDocument` AST using confirmed role mapping |
| `extract_docx_text` | `async` (`spawn_blocking`) | `path` | `string` | Resolves `.doc`/`.dot` via leading-magic routing / cached `ConvertDocToDocx` and safely extracts plain text |
| `extract_pdf_text` | `async` (`spawn_blocking`) | `path` | `string` | Extracts readable text from `.pdf` via pure-Rust `lopdf` |

#### F. Pi Sidecar Supervision & External Launch (6 Commands · [sidecarApi.ts](../../src/lib/tauri/sidecarApi.ts) & [workspaceApi.ts](../../src/lib/tauri/workspaceApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `pi_sidecar_status` | `async` | None | `PiSidecarStatus` | Returns `{ running, instanceId, entryPath?, lastError? }` |
| `pi_start_sidecar` | `async` | None | `PiSidecarStatus` | Serialized by `lifecycle_lock` to idempotently spawn `node agent-sidecar/dist/server.js`, allocate monotonic `instanceId`, and start stdout/stderr readers |
| `pi_send_command` | `async` | `commandJson`, `expectedInstanceId?` | `number` (`deliveredInstanceId`) | Writes one JSONL line to Sidecar stdin; when `expectedInstanceId` is given, rejects mismatches with `[SIDECAR_INSTANCE_MISMATCH]` and **MUST NOT auto-restart** |
| `pi_stop_sidecar` | `async` | None | `void` | Stops child process with a 3s bounded wait; if kill or wait times out while alive, retains handle and returns `[SIDECAR_STOP_FAILED]` |
| `open_external_url` | Sync | `url` | `void` | Permits `http://` and `https://` only; on Windows, passes URL via `$env:ONEDOC_OPEN_URL` to hidden PowerShell `Start-Process` to eliminate shell injection and `&` truncation |
| `open_local_file` | Sync | `path`, `app?` | `void` | Rejects empty and UNC (`\\`/`//`) paths, verifies an existing regular file (`is_file()`), and allowlists `.docx`/`.doc`/`.dotx`/`.pdf`/`.od` extensions; when `app` (`"word" \| "wps" \| "libreOffice"`) is omitted, launches via OS default handler (`$env:ONEDOC_OPEN_PATH` + hidden PowerShell `Start-Process` on Windows, `open` on macOS, `xdg-open` on Linux), and when `app` is provided, resolves the installed executable and spawns it directly with the validated path |

#### G. Truth Preview Worker & Render Cache (3 Commands · [renderApi.ts](../../src/lib/tauri/renderApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `render_docx_pdf` | `async` | `request: RenderDocxPdfRequest` | `RenderDocxPdfResult` | Coalesces per `docKey` (retaining only latest unstarted job), compiles `.od` via `docx_compiler` with `BookmarkInjectionMode::Preview` (resolving pinned/embedded `.dotx` `NativeShell` via optional `nativeShellHash` and `headingNumberingMode` when active) or routes external Word files by leading magic bytes (`50 4B 03 04` `ZipOoxml`, `D0 CF 11 E0` `.doc` via ADS-stripped `tmp/` -> isolated `WorkerOp::ConvertDocToDocx` -> `render-cache/legacy-docx/<sha256>.docx`, while `D0 CF 11 E0` `.docx`/`.dotx` fails fast as `[ENCRYPTED_DOCX]`, forcing `fields: "none"`), injects `odp<n>` into read-only external `.docx` bytes in memory and stages temporary `.docx` inputs strictly inside `<cache_dir>/tmp/` guarded by `TempFileCleanup` (stale `tmp/` entries swept during cache eviction), hashes staged bookmarked bytes into `:bm1`-suffixed cache keys under bounded LRU `<app_data_dir>/render-cache/`, resolves optional explicit `engine` override (`"word" \| "wps" \| "libreOffice"`) or detected system default with per-engine circuit breaker isolation, and renders via pool-1 `onedoc.exe --render-worker` (`Word`/`WPS` COM `CreateBookmarks = 2` or `LibreOffice` `writer_pdf_Export` `ExportBookmarks` + `ExportBookmarksToPDFDestination`); returns local `pdfPath` consumed via Tauri Asset Protocol `convertFileSrc` without Base64 |
| `cancel_render` | `async` | `docKey`, `requestId?` | `CancelRenderResult` | Drops queued job for `docKey` if pending and kills active worker + tracked Office PIDs if matching in-flight job without tripping circuit breaker |
| `get_render_engines` | `async` (`spawn_blocking`) | None | `RenderEnginesStatus` | Probes effective Windows default `.docx` host (`UserChoiceLatest\ProgId` -> `UserChoice\ProgId` -> `HKCR\.docx`, supporting `Word`, `WPS`, and `LibreOffice`), installed engine metadata, and default-engine circuit-breaker state |

#### H. Template Studio Draft-Truth Compare Session (3 Commands · [studioApi.ts](../../src/lib/tauri/studioApi.ts))

| Command | Execution Model | Core Arguments (JS camelCase) | Return Type | Semantics & Security Constraints |
| :--- | :---: | :--- | :--- | :--- |
| `open_studio_draft_session` | `async` (`TemplateStudioSessionManager`) | `request: OpenStudioDraftSessionRequest` | `StudioDraftSessionInfo` | Initializes a controlled temporary session under `<app_data_dir>/studio-sessions/<session_id>/` (cleaning orphaned dirs on startup, never touching `templates_dir` or creating `.od`), resolves `.doc`/`.dot` via `ensure_docx_from_word_file` (explicit prompt when no engine & no cache), rejects `.docm`/`.dotm`, normalizes `.dotx` `[Content_Types].xml` (`template.main+xml` -> `document.main+xml`, `<= 32 MiB`) in memory into session temp storage while leaving user `.docx` files untouched (`studio-src:<sessionId>` + `ExternalDocx` `RenderCache` reuse), and returns imported body AST, `StudioConversionDiagnostic` losses, and `odp<n>` -> `DocBlock` `StudioAnchorMapping` hints |
| `render_studio_draft_pdf` | `async` (`TemplateStudioSessionManager` + `RenderServiceManager`) | `request: RenderStudioDraftPdfRequest` | `RenderStudioDraftPdfResult` | Enforces monotonic `revision` rejection (returning `superseded: true` for stale requests), bakes `effectiveProfile` / `zoneSelection` / optional `previewScope` against the immutable sanitized source shell via `PrebuiltDocxBytes` on `docKey = "studio-draft:<sessionId>"`, and uses **Coalesce-Only** queueing (never calling `cancel_render` on ordinary edits; canceling only on explicit engine switch or session close) |
| `close_studio_draft_session` | Sync (`TemplateStudioSessionManager` + `RenderServiceManager`) | `sessionId` | `boolean` | Cancels pending/active `studio-src:<sessionId>` and `studio-draft:<sessionId>` render jobs, removes `<app_data_dir>/studio-sessions/<session_id>/` cleanly (also swept in `RunEvent::Exit` via `stop_sync()`), and returns `true` when an active session was closed |

### 1.3 Zero-`null` Wire Contract & Crash-Recovery Normalization

1. **Zero-`null` IPC wire contract:**
   - Every cross-boundary Rust DTO `Option<T>` field MUST carry `#[serde(skip_serializing_if = "Option::is_none")]` (deserializers on `DocBlock` accept both `camelCase` and `snake_case` aliases), keeping Rust serialized JSON aligned with TypeScript `?:` optional properties with zero explicit JSON `null` values.
   - 10 G1 Golden fixtures in `src-tauri/tests/fixtures/ipc/*.json` (`doc_document`, `style_profile`, `od_package_payload`, `docx_style_analysis`, `pdf_export_result`, `font_check_result`, `workspace_search_hit`, `pi_sidecar_status`, `workspace_watch_status`, `recovery_draft`) are checked symmetrically by [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) and [ipcContract.golden.test.ts](../../tests/contracts/ipcContract.golden.test.ts) for round-trip parity and recursive zero-`null` enforcement.
   - `FontCheckResult` wire DTO: `{ font: string, installed: boolean, status: "exact" | "alias" | "missing", resolvedFamily?: string, matchedFile?: string }`, where `installed` is `true` for `"exact"` and `"alias"` and `false` for `"missing"`, and `Option::None` fields (`resolvedFamily`, `matchedFile`) are omitted on the wire.
   - `FieldCacheHints` DTO (`src-tauri/src/models/document.rs` / `src/types/document.ts`): `{ headingPages: Record<string, number>, totalPages?: number, converged: boolean }` (`skip_serializing_if = "Option::is_none"` on `total_pages`), carrying converged printed heading page hints between `render_service::toc_converge` and `docx_compiler`.
2. **Crash-recovery path normalization & atomic writes:**
   - Drafts are stored exclusively in `<app_data_dir>/recovery/` with filenames derived solely from the first 32 lowercase hex digits of SHA-256 over the normalized path or `docId` (`path_<32hex>.json` / `doc_<32hex>.json`), eliminating traversal and Windows reserved-name issues.
   - Windows path normalization (`normalize_recovery_path_key`, matching `src/lib/pathUtils.ts`) strips `\\?\` / `\\?\UNC\` prefixes, converts backslashes to forward slashes, trims trailing slashes (except drive roots), and lowercases so distinct path spellings map to one draft; POSIX preserves case sensitivity.
   - Persistence uses `common::fs_io::atomic_write` (sibling temp file + `sync_all()` + atomic replace), and [odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts) serializes all save/load/clear calls through a FIFO IPC queue over [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts) with zero `localStorage` fallback.

---

## 2. Tauri Events Contract (6 Backend Push Events)

| Event Name | Rust Emitter | TS Subscriber Wrapper | Payload Schema (camelCase) | Concurrency & Ordering Semantics |
| :--- | :--- | :--- | :--- | :--- |
| `workspace-changed` | [workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs) | `subscribeWorkspaceChanged` | `{ rootPath: string, watchId: number }` | 250ms debounce + 1000ms max-wait batching; filters ignored dirs, unsupported extensions, and depth `> 7`; frontend drops events whose `watchId` is stale |
| `workspace-watch-error` | [workspace/watcher.rs](../../src-tauri/src/workspace/watcher.rs) | `subscribeWorkspaceWatchError` | `{ rootPath: string, watchId: number, kind: "not_found" \| "permission" \| "io_error" \| "watcher", message: string }` | Bounded error channel (`16`) prioritized via `select!`; if `app.emit` fails, backend detaches the watcher and records `detached_emit_error` |
| `onedoc://render-progress` | [render_service/manager.rs](../../src-tauri/src/render_service/manager.rs) | `subscribeRenderProgress` | `{ docKey: string, requestId?: number, instanceId: number, stage: RenderStage, engine?: RenderEngineKind, cached?: boolean, durationMs?: number, message?: string }` | Monotonic `instanceId` fence across worker restarts, 40ms debounce on non-terminal stages (`queued` / `compiling` / `checkingCache` / `rendering`), and immediate emission on terminal stages (`completed` / `cancelled` / `failed`) |
| `pi-agent-event` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiAgentEvent` | `SidecarRpcEvent` (`RpcEvent & { instanceId: number, sidecarInstanceId: number }`) | Forwards all stdout JSONL events except `tool_call_request`; Rust authoritatively overwrites monotonic `instanceId` (plus `sidecarInstanceId` alias) |
| `pi-tool-request` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiToolRequest` | `{ callId: string, name: string, args: unknown, instanceId: number, sidecarInstanceId: number }` | Dedicated channel for `type === "tool_call_request"` so tool dispatches are not head-of-line blocked by streaming text events |
| `pi-sidecar-exit` | [pi_sidecar/events.rs](../../src-tauri/src/pi_sidecar/events.rs) | `subscribePiSidecarExit` | `{ instanceId: number, reason: string, lastError?: string }` | Strictly deduplicated to once per `instanceId` (bounded exited set `64` + monotonic `evicted_exit_watermark`); late EOF from an old instance MUST NOT overwrite a newer running instance |

---

## 3. Pi Sidecar Process Supervision & JSONL RPC Protocol

### 3.1 Entrypoint Resolution, Lifecycle & Transport

- **Protocol SSOT:** [agent-sidecar/src/protocol/rpc.ts](../../agent-sidecar/src/protocol/rpc.ts) and [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts) are consumed unidirectionally by both Sidecar and frontend via `@onedoc/agent-protocol`.
- **Entrypoint resolution order (`resolve_sidecar_entry`):** `ONEDOC_PI_SIDECAR_PATH` env var → `<cwd>/agent-sidecar/dist/server.js` → `<cwd>/../agent-sidecar/dist/server.js` → `<exe_dir>/agent-sidecar/dist/server.js` → `<resource_dir>/agent-sidecar/dist/server.js`.
- **Spawn & clean shutdown:** Launches via `ONEDOC_NODE_PATH` (defaulting to host `node`) with `kill_on_drop(true)` (and `CREATE_NO_WINDOW` on Windows). Stdin/stdout exchange UTF-8 newline-delimited JSON; non-empty stderr lines update `lastError`; `RunEvent::Exit` invokes `PiSidecarManager::stop_sync()` and `WorkspaceWatcherManager::stop_sync()` for clean teardown.

### 3.2 Inbound `RpcCommand`s (20 Commands · `KNOWN_RPC_COMMAND_TYPES`)

Every inbound frame passes `validateInboundRpcCommand()` before dispatch; non-objects, unknown commands, malformed `requestId` values, or missing fields fail immediately with `command_result(ok: false)` / `test_connection_result(ok: false)` / `error`:

| Group | Command (`type`) | Key Fields & ACK Behavior |
| :--- | :--- | :--- |
| **Config & State** | `configure` | `SidecarProviderConfig` + `requestId?` + `configRevision?`; serialized through `configureQueue`, validates model, emits `state` + ACKs `{ mode, provider, model, api, configRevision }` |
| | `get_state` | `requestId?`; awaits draining `configureQueue` and `sessionQueue`, emits `state`, and ACKs snapshot (including `configRevision` and `maxSeenConfigRevision`) |
| | `test_connection` | `requestId` (required), `mode?`, `provider`, `api`, `baseUrl`, `apiKey`, `model`; isolated connection probe emitting `test_connection_result` (separate from `command_result`) |
| **Providers & Auth** | `list_providers` | `requestId?`; probes dual-channel auth across built-in providers, emits `providers_catalog`, and ACKs metadata |
| | `login_start` / `login_prompt_response` / `login_cancel` | `loginId`, `providerId`, `authType: "oauth" \| "api_key"` / `promptId`, `value?`, `cancelled?`; drives async interactive OAuth/API login state machine |
| | `logout` | `requestId?`, `providerId`, `authType?`; atomically removes matching credential from `auth.json` and ACKs `{ removed, reason, committed: true, catalogRefreshed, catalogError? }` |
| | `set_api_key` / `clear_api_key` | `requestId?`, `providerId`, (`apiKey`); atomically writes or clears local `key` under credential lock (empty string triggers clear semantics) while preserving concurrent `env` auth fields |
| **Run Control** | `prompt` | `requestId?`, `message`, `systemPrompt`, `expectedConfigRevision?`; verifies config revision & idle state before starting `agent.prompt()`, ACKs `{ started: true, configRevision, sessionId, model, mode }` |
| | `steer` / `follow_up` | `message`; injects mid-run steering (`steeringMode: "one-at-a-time"`) or post-turn follow-up (`followUpMode: "one-at-a-time"`) |
| | `abort` | No extra fields; immediately triggers current run's `AbortSignal` |
| | `compact` | `requestId?`; runs on `sessionQueue` when idle, compacts earlier turns (preserving recent 6 messages), atomically rewrites `.jsonl` and `.meta.json`, and emits `compacted` |
| **Session Persistence** | `reset` | `requestId?`, `sessionId?`, `docKey?`; aborts active stream if running, clears in-memory context, allocates a fresh `sessionId`, and emits `state` |
| | `list_sessions` | `requestId?`, `workspacePath?`, `docKey?`, `unfiltered?`; awaits `sessionQueue` and scans `<workspace>/.onedoc/sessions/`; `unfiltered: true` enables strict parsing for authoritative reconciliation without broadcasting `sessions_list` |
| | `load_session` | `requestId?`, `workspacePath?`, `sessionId`; verifies session exists first, aborts prior run, rebuilds system prompt and history, updates `workspaceBindingSeq`, and emits `session_loaded` + `state` |
| | `delete_session` | `requestId?`, `workspacePath?`, `sessionId`, `docKey?`; adds ID to `suppressedPersistenceSessionIds` before aborting and awaiting idle so `agent_end` never resurrects the deleted file |
| **Host Tool Result** | `tool_call_result` | `callId`, `result: string`, `isError?: boolean`; resolves the pending `HostToolBridge` tool promise |

### 3.3 Outbound `RpcEvent`s (16 Event Frames)

- **Lifecycle & command status:** `ready` (`version: "1.6.0"`, `tools: string[]`), `state` (`sessionId`, `isStreaming`, `messageCount`, `tools`, sanitized `config` with `hasApiKey`, `configRevision`, `maxSeenConfigRevision`), `command_result` (`requestId`, `command`, `ok`, `error?`, `data?`), `error`.
- **Providers & auth flow:** `providers_catalog` (`authFilePath`, `authStoreError?`, `providers: ProviderSummary[]`), `auth_event` (`auth_url` / `device_code` / `info` / `progress`), `auth_prompt` (`text | secret | select | manual_code`), `auth_prompt_cancelled` (dismisses manual prompt if local callback finishes first), `auth_complete`, `auth_error`.
- **Agent streaming & tools:** `agent_event` wrapping 10 `NormalizedAgentEvent` kinds (`agent_start`, `turn_start`, `text_delta`, `thinking_delta`, `toolcall_start`, `tool_execution_start`, `tool_execution_end`, `turn_end`, `agent_end`, `error`), `tool_call_request`, `compacted`, `test_connection_result`.
- **Sessions:** `sessions_list`, `session_loaded` (including `requestId?` and `RestoredUiMessage[]` with merged consecutive assistant turns).

### 3.4 Distributed Consistency & Anti-Reordering Invariants

1. **`requestId` ACKs & unknown-outcome reconciliation ([rpcTransport.ts](../../src/lib/agent/rpcTransport.ts) / [reconciler.ts](../../src/lib/agent/reconciler.ts)):**
   - `sendPiCommandWithAckMeta` tags critical RPC commands with a globally incrementing `requestId` and validates incoming `command_result` frames on four checks: (a) matching `instanceId`, (b) `typeof ok === "boolean"`, (c) `ev.command === waiter.command`, and (d) command-specific payload validator (`validateConfigureAck`, `validatePromptAck`, `validateDeleteSessionAck`, etc.).
   - Failures classify precisely into 5 `RpcCommandError.outcome` modes: `rejected`, `transport_error`, `unknown_disconnected`, `unknown_timeout` (tracked in a 60s `timedOutRpcCommands` window to absorb late ACKs), and `unknown_invalid_ack`. Any `unknown_*` outcome enqueues a bounded domain reconciliation (`scheduleStateReconcileAfterUnknownOutcome` invoking `list_providers` / `get_state` / `list_sessions(unfiltered: true)`) rather than assuming success or clearing UI state.
2. **`expectedInstanceId` strict process fence:**
   - Rust `pi_send_command` rejects writes when `running == false || instance_id != expected` with `[SIDECAR_INSTANCE_MISMATCH]` and **MUST NOT** implicitly restart the process.
   - Frontend drops inbound events (including `pi-tool-request`) lacking a valid current `instanceId` via `acceptInboundSidecarInstance`, and re-verifies `reqInstanceId` before sending `tool_call_result` so slow tools never inject results into a restarted Sidecar instance.
3. **`configRevision` & `maxSeenConfigRevision` monotonic epoch lock:**
   - Sidecar tracks `committedConfigRevision` and high-watermark `latestRequestedConfigRevision`. Even if an earlier `configure(rev=N)` validation failed, `maxSeenConfigRevision` stays at `N`; on reconnect to an already-running Sidecar, the frontend calls `get_state` first to fast-forward `configRevisionCounter` to `max(configRevision, maxSeenConfigRevision)`.
   - `configure` checks revisions both before and after async `validateModel()`: stale revisions fail with `[CONFIG_REVISION_STALE]`, differing configs at the same revision fail with `[CONFIG_REVISION_CONFLICT]`, and identical fingerprints replay idempotently. `prompt` requires `expectedConfigRevision` matching committed config or rejects with `[CONFIG_REVISION_MISMATCH]`.
   - Each run freezes `{ model, signal }` inside `WeakMap<AbortSignal, ActiveRunBinding>`; context compaction (`transformContext`, threshold `messages.length > 24 || estTokens > 60000`, keeping recent 8 messages) reads only that immutable binding, never a mutated later `agent.state.model`.
4. **`steer` / `follow_up` vs. `prompt` dispatch:**
   - Sidecar rejects concurrent `prompt` calls while `agent.state.isStreaming || Boolean(agent.signal)` with `[AGENT_BUSY]`.
   - Frontend `sendAgentPrompt` routes messages sent while `isAgentRunning === true` through `steerAgentPrompt` (bound to `activeAssistantInstanceId`), and host tools execute sequentially (`toolExecution: "sequential"`).

---

## 4. Three-Channel Authentication & Credential Isolation

### 4.1 Channel & Protocol Matrix

| Channel (`ActiveProviderMode`) | Provider & Credential Source | Supported Protocols | Desktop / Browser Availability |
| :--- | :--- | :--- | :--- |
| **`oauth`** (Subscription Login) | `@earendil-works/pi-ai` built-in OAuth providers; tokens persisted in `auth.json` and auto-refreshed by `pi-ai` | All 10 `BUILTIN_API_PROTOCOLS` (compile-time parity with `KnownApi`) | Tauri desktop (Sidecar) only |
| **`apikey`** (Built-in API Providers) | Local `key` in `auth.json`, explicit env vars (`envApiKeySource`), or ambient cloud identity (`ambientAuthSource` / `cred.env`) | All 10 `BUILTIN_API_PROTOCOLS` | Tauri desktop (Sidecar) only |
| **`custom`** (Private Endpoint / Ollama) | User-supplied `baseUrl` + optional `apiKey` (local/LAN hosts allow blank key via `"ollama"` placeholder) | All 4 `CUSTOM_API_PROTOCOLS`: `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai` | All 4 on desktop; browser preview supports `openai-completions` only (`fetch` with `redirect: "error"` & origin guard) |

> **Legacy `"builtin"` migration guard:** `parseStoredProviderConfig` flags pre-existing `onedoc.providerConfig.v1` configs carrying legacy `mode: "builtin"` or omitted `mode` with `needsCatalogMigration: true`, blocking outbound requests until the first `providers_catalog` arrives and `completeLegacyBuiltinMigration` resolves the selection explicitly into `"oauth"` or `"apikey"` while stripping leftover `baseUrl`/`apiKey`.

### 4.2 Channel Isolation & Immutable Execution Binding ([streamRouter.ts](../../agent-sidecar/src/streamRouter.ts))

1. **Per-channel model registries (`createChannelRegistries`):** Wraps the shared `FileCredentialStore` in 4 scoped views—`piModels` (full catalog), `oauthModels` (`type === "oauth"` only), `apiKeyModels` (`type === "api_key"` only), and `envOnlyModels` (empty credential store exposing only process env and ambient cloud identities)—so `oauth` and `apikey` auth state never cross-bleed.
2. **Strict distinction across three API identity kinds:** `hasRealStoredApiKey` is `true` only for non-empty `type === "api_key"` keys; Vertex ADC, AWS profiles, and ECS Task Roles report as `hasStoredConfig` / `ambientAuthSource`. Auto-adoption on initial launch **adopts only** signed-in OAuth, stored real API keys, or explicit env API keys—never mistaking ambient cloud credentials for a manual API key. `clear_api_key` on an entry with `env` strips only `key` and preserves `env` (`reason: "key_cleared_env_preserved"`).
3. **Zero shared mutable custom-endpoint state:** `createCustomRequestContext` allocates a fresh frozen `Model` and isolated `MutableModels` per resolution or `test_connection`. `validateCustomBaseUrl` enforces `http://` / `https://`, valid hostname, no `user:pass`, no `?query` or `#hash`, and zero origin drift after normalization and `anthropic-messages` trailing `/v1` stripping.
4. **Immutable `WeakMap` channel binding:** `resolveActiveModel` freezes the returned model and binds `executionChannelsByModel: WeakMap<Model, BoundExecutionChannel>`. `createPiStreamFn` routes strictly through that binding without passing overriding `options.apiKey` for built-in models (preserving `pi-ai` OAuth refresh), failing fast on unbound or mismatched identities.

### 4.3 Cross-Process `auth.json` Locking & Atomic Persistence ([credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts))

- **Shared path & symlink canonicalization:** Defaults to `$PI_CODING_AGENT_DIR/auth.json` (`~/.pi/agent/auth.json`, or `%USERPROFILE%\.pi\agent\auth.json` on Windows), shared with native `pi` CLI. `resolveRealAuthFilePath` resolves symlinks up to 40 hops across file and ancestor directories so aliases serialize on the same `<realpath>.lock` directory lock.
- **Two-tier serialization + single-flight read coalescing:** In-process requests serialize per canonical path via `fileQueues`, and concurrent read snapshots coalesce through `pendingReadSnapshots` (immediately invalidated whenever a write enters the queue or cross-process lock).
- **Pi-CLI-compatible `proper-lockfile` directory locks:**
  - `30_000 ms` acquisition wait and stale threshold with `3_000 ms` heartbeat renewal (compatible with both synchronous `pi` CLI `10_000 ms` stale windows and async `30_000 ms` windows), plus up to 5 backoff retries on transient Windows `EPERM`.
  - Records lock directory `ino` and `mtime`, re-verifying `verifyOwnership()` before every commit and release—aborting with `ECOMPROMISED` without deleting another owner's lock directory if stolen.
  - **Refuses unsafe path-based stale `rmdir`:** Unheld lock directories never trigger blind path-level `rmdir`, returning `ELOCKSTALE` instead to prevent deleting another live process's lock.
- **Strict reads, atomic writes & secret hygiene:**
  - `readAuthMapSync` returns `{}` only on `ENOENT`; malformed JSON, non-object roots, or invalid credential entries throw immediately and surface via `providers_catalog.authStoreError` without overwriting the file.
  - Writes use sibling temp files + `fsync` + atomic replacement (`0o600` on POSIX; newly created with current-user-only ACL on Windows so there is no permissive permission window).
  - [authManager.ts](../../agent-sidecar/src/authManager.ts) decouples credential commit from catalog refresh (`committed: true, catalogRefreshed: false, catalogError` on refresh failure), and frontend `onedoc.customEndpointDraft.v1` strictly omits and scrubs any legacy plaintext `apiKey` (`scrubLegacyCustomDraftApiKey`).

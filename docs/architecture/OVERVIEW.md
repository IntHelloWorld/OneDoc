# OneDoc System Architecture Overview

> This document is the **Single Source of Truth (SSOT)** for OneDoc's full-stack layered topology, Rust / Frontend / Sidecar module map, three-channel preview pipeline, disk and `localStorage` persistence layout, and Out-of-Scope Known Limitations. Frontend state slices and render isolation are detailed in [FRONTEND_AND_STATE.md](./FRONTEND_AND_STATE.md); wire schemas and format rules are specified in `docs/specs/` via [docs/INDEX.md](../INDEX.md) (do not duplicate IPC signatures, tool parameter schemas, or `DocBlock`/`StyleProfile` fields here).

---

## 1. Full-Stack Layered Architecture

This overview covers the repository root application. [OneDoc Next](../../onedoc-next/README.md) has its own desktop identity, dependency roots, data locations and versioned formats under [ADR-0020](../adr/0020-onedoc-next-isolation.md). Its [separate Pi sidecar](../adr/0021-onedoc-next-pi-agent.md) has independent commands, process identity, credentials and protocol.

OneDoc separates **semantic document content** (`.od` / `DocBlock[]`) from **declarative layout contracts** (`StyleProfile` / `.odtpl` + RFC 6901 overrides) across a layered desktop architecture: a React + Zustand workbench handles interactive editing and orchestration, an isolated Node.js Pi Agent Sidecar executes multi-provider reasoning and three-channel auth over JSONL stdio, and a pure-Rust zero-C-dependency core performs deterministic OOXML compilation, reverse style analysis, AST Track Changes redline export, `.od` container persistence, and filesystem watching. Named heading layouts extend the profile. Each heading can opt in by stable ID, so page geometry follows the heading when authors reorder the document.

```mermaid
flowchart TD
  subgraph FE_UI["Frontend UI Layer (src/App.tsx, src/hooks/*, src/components/*)"]
    APP["App.tsx (56L Thin Shell)"]
    HOOKS["src/hooks/* (useWorkspaceSync / useGlobalShortcuts / useJumpToBlock)"]
    UI_COMMON["components/common/* (ModalDialog / FormControls / ColorPickerField)"]
    UI_FEAT["Feature Modules (titlebar / sidebar / canvas / preview / docx / style-studio / settings / agent)"]
    UI_PDF["Shared PDF viewer (pdf/PdfJsSurface)"]
  end

  subgraph FE_STATE["Frontend State & Agent Orchestration"]
    STORE["src/store/* (7 Zustand Slices + Domain Services + effectiveStyle)"]
    EVENTS["store/services/storeEvents.ts (Typed IoC Bus)"]
    AGENT["src/lib/agent/* (rpcTransport / toolRegistry / executors / reconciler)"]
  end

  subgraph FE_CORE["Frontend Pure Core & Bridge"]
    TAURI_API["src/lib/tauri/* & odPreviewController.ts"]
    PURE_LIB["src/lib/* Pure Core (odxml / numbering / markdown / style / paginator / workspace / docDiff / docLinter / docSearch / imagePolicy / templatePayload / crypto)"]
    TYPES["src/types/* & src/presets/*"]
  end

  subgraph SIDECAR["Pi Agent Sidecar & Protocol SSOT (agent-sidecar/)"]
    PROTO["agent-sidecar/src/protocol/* (@onedoc/agent-protocol)"]
    SC_RT["agent-sidecar/src/* (server / runtime* / tools / streamRouter / providerCatalog / authManager / credentials/* / sessionStore)"]
  end

  subgraph RUST_L43["Rust IPC & Orchestration (src-tauri/src/ L4-L3)"]
    R_L4["lib.rs & commands/*"]
    R_L3["workspace/* · pdf_exporter/* · render_service/*"]
  end

  subgraph RUST_L2["Rust Document Engines (src-tauri/src/ L2)"]
    R_COMP["docx_compiler/*"]
    R_INSP["docx_inspector/*"]
    R_PATCH["docx_patcher/* (redline -> docx_compiler)"]
    R_OD["od_format/*"]
  end

  subgraph RUST_L10["Rust Foundations & Contracts (src-tauri/src/ L1-L0)"]
    R_L1["ooxml/* · style_store/* · template_pkg/* · numbering/* · recovery · font_checker · pdf_reader · pi_sidecar/*"]
    R_L0["models/* & common/*"]
  end

  APP --> UI_FEAT & UI_COMMON & HOOKS
  UI_FEAT --> UI_PDF & UI_COMMON & HOOKS & STORE & AGENT & PURE_LIB
  HOOKS --> STORE & AGENT & TAURI_API & PURE_LIB
  AGENT --> EVENTS & STORE & TAURI_API & PURE_LIB & PROTO
  STORE --> EVENTS & TAURI_API & PURE_LIB & TYPES
  TAURI_API --> PURE_LIB & TYPES & PROTO
  SC_RT --> PROTO
  TAURI_API -- "Tauri invoke / Events" --> R_L4
  R_L4 --> R_L3 & R_COMP & R_INSP & R_PATCH & R_OD & R_L1 & R_L0
  R_L3 --> R_COMP & R_INSP & R_OD & R_L1 & R_L0
  R_PATCH --> R_COMP & R_L1 & R_L0
  R_COMP --> R_L1 & R_L0
  R_INSP --> R_L1 & R_L0
  R_OD --> R_L1 & R_L0
  R_L1 --> R_L0
  R_L1 -- "JSONL stdio" --> SC_RT
```

---

## 2. Module Map & Acyclic Boundaries

The [heading text contract](../specs/OD_FORMAT_AND_ODXML.md) is shared by the editor, template skeletons and Rust document model. Only the plain title drives structure. Direct character formatting travels with the heading through numbering changes and export.

Paragraphs, list items, table cells and heading titles share the optional superscript mark. The model retains text and formatting independently so search and numbering see the original characters.

[Inline typography](../specs/OD_FORMAT_AND_ODXML.md) stores only directly assigned character properties on document runs. Ordinary runs continue to inherit from the active style. Keep direct formatting separate from the reusable style fingerprint.

The optional [table grid](../specs/OD_FORMAT_AND_ODXML.md) shares one text model across ODXML, preview, templates and export. Only the origin of each span owns content. The physical Word representation also includes any vertical continuation cells.

Named [table layouts](../specs/STYLE_AND_OOXML.md#named-table-layouts) belong to the profile. An editable grid stores a reference. Template and document persistence validate the referenced column count against the effective profile, including overrides.

[Paragraph layouts](../specs/STYLE_AND_OOXML.md#named-paragraph-layouts) use the same profile and document boundaries. Each level-specific heading layout may reuse a named paragraph base. The paragraph, heading and grid identifier spaces are independent.

### 2.1 Rust 5-Layer Acyclic Core (`src-tauri/src/` — All 18 Top-Level Modules)

[lib.rs](../../src-tauri/src/lib.rs) serves as the desktop launcher. It declares the **18 `pub mod` modules** below, manages `PiSidecarManager`, `RenderServiceManager`, `WorkspaceWatcherManager`, `TemplateEditSessionManager` and `TemplateStudioSessionManager` state, registers all Tauri commands using full module paths inside `tauri::generate_handler!`, and tears down child processes and watchers synchronously on `RunEvent::Exit` (see [AGENTS.md](../../AGENTS.md) for DAG rules and [ADR-0002](../adr/0002-tauri-v2-pure-rust-zero-c-deps.md) for the zero-C-dependency invariant).

| Layer | Top-Level Module (`pub mod`) | Entrypoint | Core Responsibilities & Dependency Boundaries |
| :---: | :--- | :--- | :--- |
| **L4** | `commands` | [commands/mod.rs](../../src-tauri/src/commands/mod.rs) | Tauri IPC boundary for document, workspace, render, template, Studio and Agent operations. Runs heavy I/O via `async` + `spawn_blocking` and coordinates `compile_od_preview_base64` (see [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md)) |
| **L3** | `workspace` | [workspace/mod.rs](../../src-tauri/src/workspace/mod.rs) | Workspace rules (`rules`), tree scanning and file I/O (`fs_ops`), sample workspace generation (`sample`), cross-format full-text search (`search`), and `notify` v8 directory watching (`watcher` / `watcher_loop`) |
| **L3** | `pdf_exporter` | [pdf_exporter/mod.rs](../../src-tauri/src/pdf_exporter/mod.rs) | Validates the template and embedded assets before selecting an [export engine](../specs/IPC_AND_SIDECAR_RPC.md#12-commands-by-domain). The Windows Word exporter closes its read-only document and calls `Quit` with `wdDoNotSaveChanges` by reference only for its own unused, hidden Word instance. |
| **L3** | `render_service` | [render_service/mod.rs](../../src-tauri/src/render_service/mod.rs) | Pool-1 truth-preview scheduler (`onedoc.exe --render-worker` pure-Rust Windows COM `Word`/`WPS` + `LibreOffice` fallback), Windows `UserChoice` default `.docx` host detection + explicit engine override, per-`docKey` queue coalescing, watchdog timeout + per-engine circuit breaker, bounded `<app_data_dir>/render-cache/` LRU PDF disk cache, and legacy `.doc`/`.dot` leading-magic routing with isolated `ConvertDocToDocx` (`Zone.Identifier` ADS stripping + `legacy-docx/<sha256>.docx` cache) |
| **L2** | `docx_compiler` | [docx_compiler/mod.rs](../../src-tauri/src/docx_compiler/mod.rs) | Deterministic pure-Rust OOXML compiler (`style_builder`, `styles_patch`, `ooxml_patch`, `native_shell`, `numbering_xml`, `sections`, `block_emitters`, `table_renderer`, `media_renderer`); **zero dependency on `od_format`** |
| **L2** | `docx_inspector` | [docx_inspector/mod.rs](../../src-tauri/src/docx_inspector/mod.rs) | Reverse parsing of external `.docx`/`.dotx` themes, style inheritance chains, numbering, headers/footers, and double-numbering detection (`dotx_inspect`, `dotx_recover`, `dotx_diff`, `double_numbering`); statistical role clustering (`role_cluster` / `role_assign` / `style_analysis`) and AST import (`ast_import`) |
| **L2** | `docx_patcher` | [docx_patcher/mod.rs](../../src-tauri/src/docx_patcher/mod.rs) | AST Track Changes redline export for `.od` (`redline` / `redline_pkg` / `redline_xml` / `alignment` / `diff` / `xml_helpers`; sole L2 module allowed to call `docx_compiler`) |
| **L2** | `od_format` | [od_format/mod.rs](../../src-tauri/src/od_format/mod.rs) | `.od` ZIP packaging and unpacking (`container`), embedded image ingestion and GC (`assets`), authoritative ODXML writing (`xml_writer`), and lenient parsing (`xml_parser*`); **zero dependency on `docx_compiler`** |
| **L1** | `ooxml` | [ooxml/mod.rs](../../src-tauri/src/ooxml/mod.rs) | Shared OOXML primitives: unit conversion constants (`spec`), HSL/hex color utilities (`color`), XML writer helpers (`xml_writer`), and guarded ZIP archive helpers (`package`) |
| **L1** | `style_store` | [style_store/mod.rs](../../src-tauri/src/style_store/mod.rs) | ID & geometry validation (`validation`), canonical SHA-256 fingerprint, RFC 6901 overrides (`overrides`), and built-in presets (`presets`); **zero `tauri` dependency** |
| **L1** | `template_pkg` | [template_pkg/mod.rs](../../src-tauri/src/template_pkg/mod.rs) | Unified `.odtpl`/`.dotx` whitelist archive sanitizer (`sanitize_source_word_bytes` `<= 32 MiB`/`512` entries raw intake -> `<= 8 MiB`/`64` deliverable `.dotx`, `xml_sanitize` / `xml_doc_parts`, macro/OLE/external-link/field blocking), dual-channel metadata (`customXml` strict single-item scan + `docProps/custom.xml`), pure text/table payload limits (`payload_limits`), source-order body inspection, original paragraph and run addressing, bookmark validation, pinned snapshot cache (`snapshot_pin`), editable `.docx` export & lock guard (`edit_copy`), canonical `shellHash`, and atomic `templates/*.dotx` I/O + validation (`validate_managed_odtpl_bytes`, `validate_template_dotx_bytes`); **zero `tauri` dependency** |
| **L1** | `numbering` | [numbering/mod.rs](../../src-tauri/src/numbering/mod.rs) | Isomorphic multi-level heading numbering engine (`numerals`, `parser`, `pattern_matcher`, `plan`, `unnumbered`) and cross-reference scanner (`cross_ref*`), aligned with TS via 5 shared fixtures |
| **L1** | `recovery` | [recovery.rs](../../src-tauri/src/recovery.rs) | Native crash-recovery draft persistence (`<app_data_dir>/recovery/`) using SHA-256 derived filenames, cross-platform path normalization, and atomic replacement |
| **L1** | `font_checker` | [font_checker.rs](../../src-tauri/src/font_checker.rs) | Pure-Rust `fontdb` OpenType family scanning (including localized `zh-CN` `name` tables), CJK/English alias equivalence matching, and 3-state (`exact` / `alias` / `missing`) reporting |
| **L1** | `pdf_reader` | [pdf_reader.rs](../../src-tauri/src/pdf_reader.rs) | Pure-Rust `lopdf` PDF text extraction |
| **L1** | `pi_sidecar` | [pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) | Node.js Pi Sidecar process supervision (`process`), monotonic `instanceId` tagging and deduplicated event forwarding (`events`), and protocol guards (`protocol`) |
| **L0** | `models` | [models/mod.rs](../../src-tauri/src/models/mod.rs) | Domain and IPC DTO models (`document`, `style`, `ipc`) enforcing zero-`null` `Option<T>` wire serialization |
| **L0** | `common` | [common/mod.rs](../../src-tauri/src/common/mod.rs) | Domain-agnostic utilities: pure-Rust FIPS 180-4 SHA-256 (`crypto`), atomic writes (`fs_io`), unified image policy & BMP/raster magic-byte sniffing (`image`), ZIP security guard (`zip_guard`), and XML/text helpers (`xml` / `text`) |

> **Crate baseline ([Cargo.toml](../../src-tauri/Cargo.toml)):** `tauri` v2 (`protocol-asset`), `tauri-plugin-dialog`, `serde` / `serde_json`, `zip` (pure-Rust `deflate` only), `quick-xml`, `lopdf`, `walkdir`, `base64`, `uuid`, `tokio`, `notify` v8, `fontdb`, `png` and `jpeg-decoder` (default features disabled for JPEG), plus Windows-target-only `winreg`, `windows` (`0.62`), `windows-core`, and `windows-implement` — zero C, C++, or CMake build dependencies.

### 2.2 Frontend 6-Layer Acyclic Architecture (`src/`)

[scripts/check-cycles.mjs](../../scripts/check-cycles.mjs) (`npm run check:cycles`) enforces **0 circular dependencies and 0 DAG violations** on frontend source changes and full verification runs:

- **Strict downward layers:** `UI (App.tsx, components/*, hooks/*)` → `Agent (lib/agent/*)` → `Store (store/*)` → `Tauri API (lib/tauri/*)` → `PureLib (lib/* pure algorithms)` → `Types & Presets (types/*, presets/*)`.
- **Subsystem roles:**
  - `src/types/`: TypeScript contracts aligned with Rust `models` and `@onedoc/agent-protocol`.
  - `src/presets/`: 4 built-in style presets (`stylePresets.ts`), color palette (`colorPalette.ts`), and welcome document (`welcomeDocument.ts`).
  - `src/lib/`: Pure subsystems (`odxml/`, `numbering/`, `markdown/`, `style/`, `paginator/`, `workspace/`, `crypto/canonicalHash.ts`, `imagePolicy.ts`, `assertNever.ts`, `docDiff.ts`, `docLinter.ts`, `docSearch.ts`, `docUtils.ts`, `paneLayout.ts`, `pathUtils.ts`, `providerCatalog.ts`, `providerValidation.ts`, `renderDisplay.ts`, `templateFields.ts`, `templatePayload.ts`), IPC bridges (`tauri/*`), live preview controller (`odPreviewController.ts`), provider storage & status helpers (`providerUtils.ts`), and Agent client/tool executors (`agent/*`).
  - `src/store/`, `src/hooks/`, `src/components/` follow the [frontend dependency rules](./FRONTEND_AND_STATE.md). The shared PDF viewer exposes `pdf/PdfJsSurface` to the canvas, document panes and Studio. Export and Save As use the same output path resolver in `src/lib/pathUtils.ts`.

### 2.3 Pi Agent Sidecar Architecture (`agent-sidecar/`)

An isolated Node.js ESM service (built artifact `agent-sidecar/dist/server.js`, supervised by Rust `pi_sidecar` over stdin/stdout JSONL):

- **Single protocol source:** [agent-sidecar/src/protocol/](../../agent-sidecar/src/protocol/index.ts) (`rpc.ts`, `toolSchemas.ts`), shared via `@onedoc/agent-protocol` with both the Sidecar and the frontend.
- **Entrypoint & runtime:** [server.ts](../../agent-sidecar/src/server.ts) (47 lines) wires [runtime.ts](../../agent-sidecar/src/runtime.ts), [runtimeConfig.ts](../../agent-sidecar/src/runtimeConfig.ts), [runtimeSessionHandlers.ts](../../agent-sidecar/src/runtimeSessionHandlers.ts), and [transport.ts](../../agent-sidecar/src/transport.ts).
- **Three-channel routing & credentials:** [streamRouter.ts](../../agent-sidecar/src/streamRouter.ts), [channelRegistries.ts](../../agent-sidecar/src/channelRegistries.ts), [providerCatalog.ts](../../agent-sidecar/src/providerCatalog.ts), [customEndpoint.ts](../../agent-sidecar/src/customEndpoint.ts), [authManager.ts](../../agent-sidecar/src/authManager.ts), and [credentials/](../../agent-sidecar/src/credentials/index.ts) (`fileCredentialStore`, `lockManager`, `atomicReplaceWindows`, `atomicReplacePosix`, `pathAndSchema`, `types`).
- **Tool bridge & session store:** [tools.ts](../../agent-sidecar/src/tools.ts) (`HostToolBridge` invoking host tools sequentially with exact boolean `isError`), [sessionStore.ts](../../agent-sidecar/src/sessionStore.ts), and [sessionCompaction.ts](../../agent-sidecar/src/sessionCompaction.ts).

---

### 2.4 Local verification

[The verification runner](../../scripts/verify.mjs) operates outside the application. It shares the frontend import parser with the dependency checker, maps emitted Sidecar modules to source and pairs Rust module consumers with cross-language contracts. Linked worktrees share successful full-run evidence under the Git common directory. Incremental TypeScript state stays under `node_modules/.cache/`. Neither location is application data. See the [selection and reuse rules](../guides/DEVELOPMENT_AND_TESTING.md#21-selecting-tests-during-development).

## 3. Three-Channel Preview & Editing Pipeline

Studio can inspect individual Word pages using [a private pagination](../specs/IPC_AND_SIDECAR_RPC.md#studio-word-pages). Each refresh prints once through the existing isolated worker. PDF.js draws individual pages from the same output on demand. The preview does not populate the persistent render cache.

For a retained native contents field, the source scanner supplies temporary cache diagnostics to Studio. The sanitized shell carries only the managed insertion point and validated layout. The compiler resolves live fixed and editable headings and the Word render worker measures their printed pages. See [native shell rules](../specs/STYLE_AND_OOXML.md).

[Inline equations](../adr/0013-inline-office-math.md) share the text-run sequence. The interactive editor uses MathML and Word export emits native Office Math. Acceptance distinguishes editability from visual equality. The legacy reader uses the pure Rust `cfb` crate in strict read mode on a size-limited in-memory buffer. Only decoded equation text leaves the reader.

[Passive artwork](../adr/0014-passive-body-artwork.md) stays in typed paragraph data. Pure Rust `encoding_rs` handles the restricted GBK round trip for labels in freshly encoded display media. No native metafile decoder is called on imported bytes.

[DocumentCanvas.tsx](../../src/components/canvas/DocumentCanvas.tsx) routes the active document according to file kind and `ViewMode` (`"preview" | "docx_preview" | "split" | "source"`) across three complementary rendering channels (design rationale in [ADR-0003](../adr/0003-dual-channel-preview-architecture.md)):

```mermaid
flowchart LR
  AST["Active DocDocument + effectiveStyle + odAssets"] --> FAST["Channel 1: Fast AST-to-CSS\nPagedPreview + style/cssMapper"]
  AST --> LIVE["Channel 2: Truth-First Page Preview\nLiveOdDocxPreview -> render_docx_pdf -> PdfJsSurface\n(fallback: useApproxDocxFallback -> docx-preview + paginator)"]
  SRC["ODXML / Markdown / Text Source"] <-->|"Bidirectional Sync"| AST
  SRC --> CM["CodeMirror 6 (CodeEditor)\nsource / split ViewMode"]
  EXT_DOCX["External .docx (Read-Only)"] --> DOCX_PANE["Channel 3a: DocxPreviewPane\nrender_docx_pdf (fields='none') -> PdfJsSurface\n(+ Approx Fallback & open_local_file)"]
  EXT_PDF["External .pdf (Read-Only)"] --> PDF_PANE["Channel 3b: PdfPreviewPane\nPdfJsSurface (convertFileSrc + Search) + Import to .od"]
```

1. **Fast Channel (Interactive AST → CSS Paper Canvas):** [PagedPreview.tsx](../../src/components/preview/PagedPreview.tsx) + [cssMapper.ts](../../src/lib/style/cssMapper.ts) project `DocBlock[]` and atomically derived `effectiveStyle` into millimeter-proportioned paper sheets for 60fps style tuning, inline editing (`BlockInlineEditor`), block-level Agent Diff review (`DiffReviewBlock`), and `@media print` browser print fallback.
2. **Truth-First Page Preview Channel (`.od` High-Fidelity Preview):** [LiveOdDocxPreview.tsx](../../src/components/canvas/LiveOdDocxPreview.tsx) coalesces updates by content/style/asset key ([odPreviewController.ts](../../src/lib/odPreviewController.ts)), defers background renders while Agent streams (`1500ms` idle debounce when hidden, `400ms` when visible, `0ms` on open/reload), calls `render_docx_pdf` (`render_service` COM/LibreOffice worker honoring `renderEnginePreference` + LRU PDF cache), and presents the PDF via double-buffered offline [PdfJsSurface.tsx](../../src/components/pdf/PdfJsSurface.tsx) (`pdfjs-dist` worker bundled with Vite `?url` + Tauri Asset Protocol `convertFileSrc`). When no truth engine is available or circuit-broken, [useApproxDocxFallback.ts](../../src/components/canvas/useApproxDocxFallback.ts) smoothly degrades to `compile_od_preview_base64` + `docx-preview` + [src/lib/paginator/](../../src/lib/paginator/index.ts).
3. **External Read-Only & Source Channels:** External `.docx` files render in [DocxPreviewPane.tsx](../../src/components/docx/DocxPreviewPane.tsx) via truth-first `render_docx_pdf` (`fields: "none"`, user-selectable `Word`/`WPS`/`LibreOffice` or system default) + [PdfJsSurface.tsx](../../src/components/pdf/PdfJsSurface.tsx) with smooth `docx-preview` approximate fallback, `open_local_file` multi-app external launch (System Default / Word / WPS / LibreOffice), style extraction, and `.od` conversion; external `.pdf` files render natively in [PdfPreviewPane.tsx](../../src/components/docx/PdfPreviewPane.tsx) via [PdfJsSurface.tsx](../../src/components/pdf/PdfJsSurface.tsx) (`PDFFindController` search, zoom/page tracking, `@`-reference, and `.od` import); [CodeEditor.tsx](../../src/components/CodeEditor.tsx) (CodeMirror 6) powers ODXML, Markdown, and plain-text source/split editing.

---

### Protected writing boundary

The store validates a complete proposed document before publishing state or history. Source reconciliation and Agent review retain the identity of each protected block even when its text occurs elsewhere. On disk, `od_format` verifies the capability set and fixed edge bindings in the writing snapshot before exposing document state or compiling output. See [ADR-0015](../adr/0015-direct-template-authoring.md) and the [writing contract](../specs/OD_FORMAT_AND_ODXML.md). These checks govern OneDoc operations. They cannot prevent a separate program with file access from replacing the archive.

The [structured writing tools](../specs/AGENT_TOOLS_AND_LINTER.md#38-structured-writing-actions) reuse the desktop and browser `od_tree` and `od_edit` channels. The host owns operation validation, identity allocation, replay and the review decision. The Sidecar receives only information available to a writer.

### Word page inspection

The direct Studio workspace owns one Word page surface. Its optional source-first review keeps the reference read-only. The render service checks complete source members and physical cut boundaries before any writing proposal can proceed. The optional confirmation creates a session-bound selection receipt. Only the selected span enters the ordinary converter. The checked native fragments remain in the embedded writing shell. The authoring renderer and master save share validation, conversion of the pinned source, shell preparation and master round-trip checks. The editor opens a saved master independently of the original file. The [format inspector](../specs/IPC_AND_SIDECAR_RPC.md#editing-a-direct-master) reuses that compiler to verify an edited selection. Reusable text and picture settings travel through the existing profile snapshot. The legacy comparison workspace retains the explicit range workflow.

[Inline fields](../adr/0016-inline-writing-fields.md) add typed references to protected writing copies. The master retains the proof. A detached document keeps only an immutable binding plan, typed runs and its own values. The compiler receives a validated copy with values resolved. Fixed form cells reuse these references at the logical origin of each merge. Paragraph boundaries remain part of the immutable table. The capability uses the existing archive, recovery and IPC paths. The pure Rust `unicode-segmentation` crate verifies grapheme boundaries in master selections.

Protected form tables may declare `repeat-rows-v1` alongside `fixed-edges-v1` and `inline-fields-v1`. One fixed pattern and insertion boundary per eligible table govern blank additions. The detached document stores only the additional row identities and independent values alongside the original immutable grid. Rendering projects the pattern at the approved boundary. These edits follow normal save and autosave. As with other valid protected edits, no recovery checkpoint is emitted before saving. A source recovery draft must match the pinned disk revision and retain the saved rows and values.

The [multi-body contract](../specs/OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans) has a separate native archive reader, policy and strict ODXML codec. The models compare a complete candidate against an authorized baseline. The format layer preserves identities before any legacy normalization and reopens prospective bytes before publication. On Windows the existing `windows` crate provides `Win32_Storage_FileSystem` for volume and file IDs, handle-based rename and stage cleanup. The shared raster decoder lives in `template_pkg` so both archive verification and Studio can validate pictures. The [desktop session](../specs/IPC_AND_SIDECAR_RPC.md#checked-writing-sessions) serializes changes before acquiring the document write lock. Multi-body drafts use `<app_data_dir>/recovery/multi_<32 hex digits>.json`, keyed by the normalized source path. The separate namespace has no document-ID fallback.

Studio uses a native review bound to the current Word print to change the fixed ranges between writable spans. Confirmed operations replay within the originating session. Saving a changed partition creates a separate master and preserves the original library revision.

The [multi-body library](../specs/STYLE_AND_OOXML.md#creating-and-upgrading-independent-copies) keeps the live master at `<app_data_dir>/templates/<id>.dotx` and immutable copies under `<app_data_dir>/templates/_authoring/<id>/<revision>.odtpl`. Only the live file appears in the library. Studio can prepare a new revision through a verified paragraph-strip selection and native impact review. It saves the result as a new template without replacing the original. A portable master includes examples. Each created document contains a detached writing snapshot and only the media needed by its live blocks. Reviewed upgrades require a matching library pin and publish a separate file. Normal save, recovery and export remain independent of the library.

The [Agent registry](../specs/AGENT_TOOLS_AND_LINTER.md#37-checked-multi-body-writing) resolves versioned block and field targets against the active writing session. For native regions, the host limits the initial tree to writable and selected blocks and field hosts. Explicit reads, search and revision checks use the full working copy. Sidecar and browser calls stage edits through the same Store transaction and native proposal replay as the editor. The shared [text projection](../../src/lib/multiBodyText.ts) expands visible values for search without modifying the canonical source.

[Multi-body Word assembly](../specs/STYLE_AND_OOXML.md#compiling-a-multi-body-document) runs in `render_service`. It joins a checked archive with its committed native document, drives the measurement rounds and calls `docx_compiler` with a validated template projection. The compiler and archive reader remain independent. The [output command](../specs/IPC_AND_SIDECAR_RPC.md#checked-writing-output) binds each result to its current writing session. The isolated worker handles temporary Word inputs and PDFs outside the ordinary preview cache. The session retains at most one prepared export until the next preparation, edit, save or close.

On request the isolated Word worker captures selected physical pages and story ranges in the same print operation. Studio binds these to the source or compiled ledger and the verified PDF. Layout evidence and hit maps are transient. See [Studio Word pages](../specs/IPC_AND_SIDECAR_RPC.md#studio-word-pages).

## 4. Persistence Layout (Disk & `localStorage`)

### 4.1 Disk Persistence Paths

The [local Word comparison command](../guides/DEVELOPMENT_AND_TESTING.md#15-local-word-comparisons) runs outside the application and uses only disposable files under `.agent-acceptance/`. It opens original and exported DOCX copies in separate Microsoft Word processes and compares complete PDF pages. It shares neither render workers nor cached previews with the application. The private input inventory and optional comparison tools are independent of desktop installation and normal verification.

| Location / Pattern | Owner Module | Format & Write Semantics | Purpose |
| :--- | :--- | :--- | :--- |
| `<workspace>/**/*.od` | `od_format` / `commands/od` | Bounded ZIP (`manifest.json` + `doc.xml` + `style.json` + `overrides.json` + `assets/*` + optional `template.dotx`), atomic replacement | Primary semantic document package and optional self-contained native `.dotx` shell (see [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md)) |
| `<app_data_dir>/templates/*.dotx` & `_pinned/<id>__<hash16>.dotx` | `template_pkg` / `commands/style` / `commands/template_ops` | Sanitized OPC `.dotx` (`customXml` + `docProps/custom.xml`), ID validation + atomic replacement; verified pinned snapshot cache bounded to 32 newest entries | Unified `.odtpl` / native Word `.dotx` template library and version-pinned snapshots for bound `.od` docs. Native numbering metadata preserves explicit per-level indent resets (see [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)) |
| `<app_data_dir>/templates/_authoring/<id>/<revision>.odtpl` | `commands/authoring` | Private snapshot of the previous direct master on replacement | Only the installed master supplies initial content. Writing resolution excludes these authoring snapshots. See [ADR-0015](../adr/0015-direct-template-authoring.md). |
| `<app_data_dir>/template-edits/*.docx` | `template_pkg` / `commands/template_ops` | Temporary editable `.docx` copy staged during an active `TemplateEditSessionManager` transaction | Isolated Word/WPS fixed-zone editing buffer cleaned on confirm/cancel |
| `<app_data_dir>/recovery/{path\|doc}_<sha256_32hex>.json` | `recovery` / `commands/od` | JSON (`RecoveryDraft`), SHA-256 filename + `atomic_write` | Native `.od` crash-recovery drafts serialized through a frontend FIFO IPC queue (no `localStorage` draft fallback) |
| `<app_data_dir>/render-cache/<sha256>.{pdf,meta.json}` & `legacy-docx/<sha256>.docx` | `render_service` / `commands/render` | `atomic_write` PDF + LRU metadata (`256 MiB` / `200` entries max); `legacy-docx/<sha256>.docx` via raw-byte ADS-stripped `tmp/` staging | Bounded truth-preview PDF disk cache keyed by DOCX SHA-256, engine/version, font fingerprint, markup, and fields, plus SHA-256-cached `.doc`/`.dot` -> `.docx` conversions |
| `<workspace>/.onedoc/sessions/*.jsonl` & `*.meta.json` | `agent-sidecar/src/sessionStore.ts` | JSONL message stream + metadata JSON (atomic rewrite on `compact`) | Workspace-scoped multi-turn Pi Agent session history and compaction snapshots |
| `$PI_CODING_AGENT_DIR/auth.json` (default `~/.pi/agent/auth.json`, `%USERPROFILE%\.pi\agent\auth.json` on Windows) | `agent-sidecar/src/credentials/*` | JSON protected by `proper-lockfile` cross-process directory lock + atomic replacement (Windows private DACL / POSIX `0o600`) | OAuth tokens and built-in provider API keys shared safely with native `pi` CLI |

### 4.2 Complete Frontend `localStorage` Key Inventory (7 Keys, Guarded by `INV-6`)

| Key | Definition File | Stored Payload & Security / Lifecycle Constraints |
| :--- | :--- | :--- |
| `onedoc.autoSaveEnabled.v1` | [autoSaveController.ts](../../src/store/services/autoSaveController.ts) | Boolean string (`"true"` / `"false"`) controlling 1500ms desktop auto-save |
| `onedoc.customEndpointDraft.v1` | [providerUtils.ts](../../src/lib/providerUtils.ts) | Non-sensitive custom endpoint draft (`baseUrl` / `model` / `api`); **strips and actively scrubs any legacy plaintext `apiKey`** (keys remain UI-memory-only) |
| `onedoc.lastWorkspace.v1` | [workspaceHelpers.ts](../../src/store/services/workspaceHelpers.ts) | Absolute path of the most recently opened local workspace for auto-restore on launch |
| `onedoc.paneWidths.v1` | [useWorkbenchPaneWidths.ts](../../src/hooks/useWorkbenchPaneWidths.ts) | Persisted JSON `{ leftWidth, rightWidth }` (px) for user-resized three-pane workbench layout, clamped against minimum center-canvas width |
| `onedoc.providerConfig.v1` | [providerUtils.ts](../../src/lib/providerUtils.ts) | Three-channel AI provider selection (`oauth` / `apikey` / `custom`, provider ID, model ID, thinking level, endpoint metadata) |
| `onedoc.recentColors.v1` | [colorPalette.ts](../../src/presets/colorPalette.ts) | Up to 8 uppercase `#RRGGBB` recent swatch entries for color pickers |
| `onedoc.renderEnginePreference.v1` | [renderPreference.ts](../../src/store/services/renderPreference.ts) | User-selected truth-preview backend (`"auto" \| "word" \| "wps" \| "libreOffice"`, defaulting to `"auto"`) |

---

## 5. Out-of-Scope Known Limitations

The following three constraints are formally recorded in [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md) as explicit, documented baselines for the current local desktop development stage (**MUST NOT** be altered opportunistically inside unrelated PRs; they will be addressed via dedicated security/packaging milestones prior to public end-user distribution):

1. **Permissive WebView CSP:** [src-tauri/tauri.conf.json](../../src-tauri/tauri.conf.json) currently sets `"security": { "csp": null }`.
2. **Unconfined basic file read/write IPCs:** `read_text_file`, `write_text_file`, and `read_file_base64` accept arbitrary absolute paths without asserting workspace root containment. The separate `read_local_image_data_uri` command checks canonical containment when a workspace root is supplied.
3. **Sidecar runtime depends on host `node`:** [pi_sidecar/process.rs](../../src-tauri/src/pi_sidecar/process.rs) requires host `node` (or `ONEDOC_NODE_PATH`) at runtime; `tauri.conf.json` does not yet bundle `agent-sidecar/dist/server.js` or a stripped Node runtime via `externalBin` / `resources`.

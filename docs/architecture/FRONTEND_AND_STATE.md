# OneDoc Frontend Architecture & State Management

> This document is the **Single Source of Truth (SSOT)** for OneDoc's frontend state architecture (Zustand 7 slices + domain services), typed IoC event bus, render isolation patterns, `ModalDialog` nested modal stack, and UI module dependency rules. Full-stack layering, Rust modules, and persistence paths are covered in [OVERVIEW.md](./OVERVIEW.md); IPC commands and Sidecar RPC are specified in [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md).

---

## 1. State Architecture: Zustand 7 Slices + Domain Services

[src/store/useAppStore.ts](../../src/store/useAppStore.ts) (59 lines) is a thin store composition entrypoint that partitions state and actions across **7 domain slices** ([src/store/slices/](../../src/store/slices/)) backed by orthogonal domain services ([src/store/services/](../../src/store/services/)), with shared store types unified in [src/store/types.ts](../../src/store/types.ts).

### 1.1 Zustand 7-Slice Responsibilities

| Slice File | Core State Fields | Core Responsibilities |
| :--- | :--- | :--- |
| [workspaceSlice.ts](../../src/store/slices/workspaceSlice.ts) | `workspacePath`, `fileTree`, `activeFilePath`, `activeFileKind`, `isLoadingWorkspace`, `workspaceWatchDegraded`, `unsavedPrompt` | Workspace loading/refresh, opening/creating/deleting files, importing PDF to `.od`, save-template-to-`.od` orchestration (`createOdFromSavedTemplate` / `confirmCreateFromTemplate`), unsaved-changes guard, save orchestration (delegates to `fileOpenService`, `fileSaveService`, `fileCreationService`, `studioDocCreateService`) |
| [documentSlice.ts](../../src/store/slices/documentSlice.ts) | `document`, `rawText`, `odDocXml`, `odAssets`, `isDirty`, `editRevision`, `docContentVersion`, `odManifest`, `odCorruptError`, `pendingOdRecoveryDraft`, `undoStack`, `redoStack`, `selectedBlockIds` | Document AST, `document.fields` (`updateDocumentField`/`updateDocumentFields`), & source updates, full replacement, heading renumbering, block selection/insertion, undo/redo (`HistoryManager`), crash-recovery draft restore/discard, and unreferenced asset pruning |
| [styleSlice.ts](../../src/store/slices/styleSlice.ts) | `stylesLoaded`, `activeStyleId`, `dotxTemplates`, `activeNativeTemplate`, `pendingClearDotxOnSave`, `pendingDoubleNumbering`, `resolvedDoubleNumberingKeys`, `templateSnapshot`, `docOverrides`, `effectiveStyle`, `templateUpgradeBanner`, `activeEditCopySession`, `pendingTemplateReloadDiff`, `saveAsTemplateModalOpen`, `pendingStyleAnalysis`, `styleVersion` | Unified `.odtpl` / `<app_data_dir>/templates/*.dotx` library init, save/import/delete CRUD, double-numbering resolution & session tracking (`styleLibraryService`), edit-copy reload diff, Heading-only (`U2`) reuse payloads, leak audit, Mode B atomic save (`commitStudioTemplateSave`), and `.odtpl` export (`templateEditService`), template switching and RFC 6901 overrides, external `.docx` reverse analysis and conversion mapping (`docxImportService`) |
| [diffSlice.ts](../../src/store/slices/diffSlice.ts) | `pendingDiff` | Construct block-level & optional `proposedFields` Diff proposals from Agent edits (preserving user `document.fields` when `proposedFields === undefined` or on partial/rejected review), accept/reject individual or all hunks, and sync `odAssets` & recovery state |
| [lintAndExportSlice.ts](../../src/store/slices/lintAndExportSlice.ts) | `lintReport`, `isExporting`, `printRequestedNonce` | Run `docLinter` checks and auto-fixes; drive `.docx`, redline `.docx`, `.pdf`, and browser print fallback exports |
| [agentSlice.ts](../../src/store/slices/agentSlice.ts) | `providerConfig`, `providerCatalog`, `authFlow`, `agentMessages`, `agentSessions`, `activeSessionId`, `isAgentRunning`, `sidecarStatus` | Persist and sync three-channel AI configuration; host Pi Sidecar streaming messages, thinking blocks, tool execution status, and session lists |
| [uiSlice.ts](../../src/store/slices/uiSlice.ts) | `viewMode`, `zoom`, `renderEnginePreference`, `sidebarCollapsed`, `sidebarTab`, `agentPanelOpen`, `pendingCreateFromTemplate`, `styleStudioOpen`, `templateStudioContext`, `settingsOpen`, `findReplaceOpen`, `scrollToBlockRequest`, `toast` | Three-pane layout visibility (`setAgentPanelOpen`), canvas view mode, persisted truth-render engine preference, context-aware Template Studio entry (`openTemplateStudio` / `closeTemplateStudio`), guarded template-to-`.od` confirmation state (`pendingCreateFromTemplate`), find/replace state, block jump signals, and global Toast notifications |

### 1.2 Core Domain Services & Design Invariants (`src/store/services/`)

1. **Atomic `effectiveStyle` & `useActiveStyle()` ([styleHelpers.ts](../../src/store/services/styleHelpers.ts) / [useAppStore.ts](../../src/store/useAppStore.ts)):**
   - Every mutation to `templateSnapshot` or `docOverrides` atomically updates `effectiveStyle` inside the same `set(...)` transaction via pure `deriveEffectiveStyle(templateSnapshot, docOverrides)` (returning `templateSnapshot` directly by reference when overrides are empty or invalid, avoiding unnecessary allocations).
   - Components subscribe via `useActiveStyle()` (`useAppStore(selectActiveStyle)`), eliminating stale module caches or dummy selector hacks.
2. **Independent `HistoryManager` & Lazy File-Kind Serialization ([historyManager.ts](../../src/store/services/historyManager.ts) / [documentHelpers.ts](../../src/store/services/documentHelpers.ts)):**
   - `HistoryManager` retains up to `MAX_UNDO_STEPS = 50` snapshots, applying a `DEFAULT_UNDO_COALESCE_MS = 800ms` coalescing window for continuous source/field typing (`kind: "typing-raw" | "typing-xml" | "typing-fields"`) while keeping structured actions (`kind: "discrete"`, such as block edits, template switches, and Diff acceptance) as distinct undo frames.
   - `deriveDocumentRepresentations()` synchronizes text representations lazily by active file kind (preserving `document.fields` via `<od-fields>`): `.od` updates only canonical `odDocXml` (skipping redundant `astToMarkdown`; `rawText` stays empty), `.md` / `.txt` updates only `rawText` (`odDocXml` serialized on demand by Agent tools), and the built-in `welcome` document keeps both synchronized. Pure field helpers reside in [templateFields.ts](../../src/lib/templateFields.ts).
3. **`odAssets` Reference Stability & Live Undo Retention ([assetManager.ts](../../src/store/services/assetManager.ts)):**
   - Empty asset maps reuse the frozen singleton `EMPTY_OD_ASSETS = Object.freeze({})`, and unchanged maps preserve object identity via `areAssetMapsEqual` to prevent redundant preview renders; revoked or replaced `blob:` URLs are released with `URL.revokeObjectURL`.
   - `reconcileSavedOdAssets` and `collectLiveDocumentBlockLists` scan **current `document`, `pendingDiff` (base & proposed), `undoStack`, and `redoStack`**: even after disk GC prunes an unreferenced image on save, any `assets/*` entry still referenced by undo history stays alive in memory so "save → undo → save" restores the asset cleanly via `fallbackAssets`.
4. **Native Crash-Recovery FIFO IPC Queue ([odRecoveryStorage.ts](../../src/store/services/odRecoveryStorage.ts)):**
   - Desktop builds persist recovery drafts exclusively through [recoveryApi.ts](../../src/lib/tauri/recoveryApi.ts) into Rust `<app_data_dir>/recovery/` (500ms debounced writes) with **zero `localStorage` fallback**.
   - All `save`, `load`, and `clear` calls serialize through a single FIFO promise chain (`enqueueRecoveryOp`, where single-op failures never poison later ops), eliminating out-of-order overwrites across Tokio `spawn_blocking` threads.
5. **IoC Event Bus ([storeEvents.ts](../../src/store/services/storeEvents.ts)):**
   - To eliminate runtime cycles between `src/store/` and `src/lib/agent/`, store slices and file services MUST NOT import `src/lib/agent/*`; instead they emit typed `"workspace:loaded"` and `"document:switched"` events onto `storeEvents`.
   - On startup, [useWorkspaceSync.ts](../../src/hooks/useWorkspaceSync.ts) calls `bindAgentStoreLifecycle()` (from [src/lib/agent/index.ts](../../src/lib/agent/index.ts)) to subscribe and coordinate Sidecar session refreshes and document switches.

---

## 2. UI Topology & Lifecycle Hooks

### 2.1 Thin Entrypoint & Global Hooks

- **[src/App.tsx](../../src/App.tsx):** Pure layout assembly shell mounting the draggable resizable three-pane workbench (plus sidebar collapse and AI panel visibility toggles), 6 top-level modals, `ToastViewport`, and lifecycle hooks:
  - **[useWorkbenchPaneWidths.ts](../../src/hooks/useWorkbenchPaneWidths.ts):** Manages persisted `{ leftWidth, rightWidth }` (`onedoc.paneWidths.v1`), tracks workbench container width via `ResizeObserver`, and clamps sidebars via [paneLayout.ts](../../src/lib/paneLayout.ts) to preserve minimum center-canvas width.
  - **[useWorkspaceSync.ts](../../src/hooks/useWorkspaceSync.ts):** Sole owner of app-wide side effects — binds `bindAgentStoreLifecycle()`, starts `initPiSidecar()` and `initInstalledStyles()`, exclusively manages `startWorkspaceWatchSession` (native `notify` watcher + 120ms debounced focus/visibility tree refresh and watch health check), protects dirty documents on `beforeunload` (flushing `flushOdRecoveryDraft()` immediately on corrupt `.od`), and handles non-Tauri print triggers.
  - **[useGlobalShortcuts.ts](../../src/hooks/useGlobalShortcuts.ts):** Binds `Ctrl/Cmd+S` (save), `Ctrl/Cmd+F` & `H` (find/replace, disabled on read-only `.docx`/`.pdf`), and `Ctrl/Cmd+Z` / `Y` / `Shift+Z` undo/redo outside text inputs, short-circuiting immediately while `styleStudioOpen` is `true` so Template Studio sessions never trigger background document actions.
  - **[useJumpToBlock.ts](../../src/hooks/useJumpToBlock.ts):** Shared block-selection and smooth-scroll hook used by Outline and Lint panels.

### 2.2 `src/components/` Module Topology

| Directory / Root File | Role & Boundaries | Key Modules |
| :--- | :--- | :--- |
| [common/](../../src/components/common/) | **Zero business logic, zero Store imports** | `BrandIcons.tsx`, `ModalDialog.tsx`, `FormControls.tsx`, `ColorPickerField.tsx`, `PaneResizeHandle.tsx`, `PreviewZoomControl.tsx`, `StyleRoleMappingForm.tsx`, `useAnchoredPopover.ts`, `ReadOnlyExternalNotice.tsx`, `ToastViewport.tsx` |
| [titlebar/](../../src/components/titlebar/) | 44px 6-cluster frameless top bar navigation, drag-region & desktop window controls, quick style switching, view modes, split export & overflow menus | `TitleBar.tsx`, `TitleBarPopovers.tsx`, `WindowControls.tsx` |
| [sidebar/](../../src/components/sidebar/) | Left 3-tab workspace sidebar (Files / Outline / Lint) & collapsed rail | `FileTreeSidebar.tsx`, `FileTreeRow.tsx`, `CollapsedSidebarRail.tsx`, `OutlinePanel.tsx`, `LintPanel.tsx` |
| [canvas/](../../src/components/canvas/) | Center workspace container (`split` defaults to left semantic editor + right persistent `LiveOdDocxPreview` truth pane with `页面 | 源码` switch and `useSplitSync` bidirectional scroll/click sync), warning banners, `文档字段` form, bounded page-1 truth `Word 原生固定区` band, truth-first live `.od` page preview (`最终状态` / `全部标记` markup toggle, `lastRenderedBlocks` & `layoutMap` tracking), & approximate fallback (suspended and cancelled via `useLiveOdTruthRender` while `styleStudioOpen` is `true`) | `DocumentCanvas.tsx`, `CanvasBanners.tsx`, `DocumentFieldsForm.tsx`, `FixedZonePreviewBand.tsx`, `LiveOdDocxPreview.tsx`, `LiveOdDocxChrome.tsx`, `useLiveOdTruthRender.ts`, `useApproxDocxFallback.ts`, `useSplitSync.ts` |
| [preview/](../../src/components/preview/) | Interactive AST paper canvas (`OneDoc 可编辑正文`, slot-injected `topSlot`/`bottomSlot`, pure-props `Word 第 N 页` dashed page-break lines & `待同步` stale truth badges with zero `canvas/`/`pdf/` imports), 13-block renderers, inline editing & Diff review | `PagedPreview.tsx`, `BlockCard.tsx`, `BlockContent.tsx`, `BlockInlineEditor.tsx`, `DiffReviewBlock.tsx`, `InlineRenderers.tsx`, `LocalImageView.tsx`, `SectionChrome.tsx`, `SectionSheetChrome.tsx`, `usePreviewBlockActions.ts`, `previewHelpers.ts` |
| [pdf/](../../src/components/pdf/) | Double-buffered offline `pdfjs-dist` viewer surface (`convertFileSrc`, zoom, text search, `forwardRef` `PdfJsSurfaceHandle` with `scrollToPageRatio`/`getViewportPagePosition`, `.page` click hit-testing, standby-swap `blockId` anchor restoration, debounced `ResizeObserver`, read-only `disableTextSelection` mode via `textLayerMode: 0` + `.onedoc-pdf-surface--no-select` / `.onedoc-pdf-surface--targetable` `cursor: pointer` + selection-ignoring `onSelectTargetAnchor` `PdfTargetAnchorMeta` emitting `odp<n>` or margin `zoneHint?: "header" \| "footer"`, & `LayoutMap` extraction backed by `src/lib/pdf/{layoutMap,scrollSync,dualCompareSync}.ts`) | `PdfJsSurface.tsx`, `pdfSurfaceHelpers.ts`, `pdf-surface.css` |
| [docx/](../../src/components/docx/) | Read-only external `.docx`/`.pdf` viewers (truth-first with `最终状态` / `全部标记` markup toggle + shared `useDocxViewport` approx fallback + `open_local_file`), shared truth-engine & external-app menus, template creation entrypoint (`制作模板`), and independent `.docx` -> `.od` conversion (`mode === "convert"`) reusing `common/StyleRoleMappingForm.tsx` | `DocxPreviewPane.tsx`, `DocxPreviewChrome.tsx`, `RenderEngineSelector.tsx`, `OpenInExternalAppMenu.tsx`, `PdfPreviewPane.tsx`, `useExternalApproxDocx.ts`, `useDocxViewport.ts`, `DocxConvertModal.tsx`, `StyleRoleMappingModal.tsx` |
| [style-studio/](../../src/components/style-studio/) | `TemplateStudioOverlay` hosts the manual template editor outside the dialog stack at `z-40`. `useStyleStudioDraft` owns the editable profile, numbering decisions, snippets and outline. `TemplateStudioTopBar` keeps template switching, the library manager, the editing target and draft actions available. See [Template Studio](#template-studio) below. |
| [settings/](../../src/components/settings/) | Three-channel AI provider settings, interactive OAuth flow & connection testing | `SettingsModal.tsx`, `useSettingsDrafts.ts`, `SettingsNavRail.tsx`, `OAuthProvidersTab.tsx`, `ApiKeyProvidersTab.tsx`, `CustomEndpointTab.tsx`, `AuthFlowBanner.tsx`, `InferenceControls.tsx`, `ProviderMicroIcon.tsx` |
| [agent/](../../src/components/agent/) | Right-side Pi Agent chat panel, streaming view, session history & Diff strip | `AgentPanel.tsx`, `AgentHeader.tsx`, `SessionHistoryPopover.tsx`, `AgentMessageList.tsx`, `AgentMessageItem.tsx`, `PendingDiffStrip.tsx`, `AgentComposer.tsx` |
| Top-level shared components | Cohesive cross-view units kept intact (≤620 lines) | [CodeEditor.tsx](../../src/components/CodeEditor.tsx), [FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx), [UnsavedChangesModal.tsx](../../src/components/UnsavedChangesModal.tsx), [docx-preview.css](../../src/components/docx-preview.css) |

---

### Template Studio

- `from_exemplar` starts with the selected base and an unassigned body. `useStudioZoning` keeps the first endpoint transient. Only a completed range or an explicit style-only choice enables a source-backed save. `attach_exemplar` compares references without replacing an existing template's shell until the author selects a zone. `edit_saved_template` keeps saved role mappings, field keys, labels and locks. `browse_builtin` uses generated examples. `tune_active_doc` stages changes separately from document history.
- `StudioVerticalTrackRail` presents a collapsible document tree. `StudioInspectorPanel` exposes segment, field and global style tabs. `StudioDualComparePane` shares selection with the tree and inspector. A displays the read-only source. While unassigned, B labels a second copy of the source as context. A new manual range waits for a preview action. Each viewer keeps its own page, scroll position and zoom when switching sides at narrow widths. Loss diagnostics and engine notices remain available.
- `useStudioHistory` keeps at most 80 undo steps per draft. Snapshots share immutable style, range, exclusion and field operation data. Session field batches are replayed from source before committing a restore. Reset returns a new draft to its chosen base in one undoable operation. Hover, selection, navigation, rendering and validation do not create history. Keyboard undo and redo defer to editable controls and modal dialogs. Dirty state covers unsaved style, structure and session field changes independently of the displayed preview. While a draft is dirty, `useStudioWindowClose` intercepts the native close request. Cancel keeps the draft. Discard unregisters the listener before closing the application through the ordinary window API. Pending field rewrites and saves block close during the transaction.
- `useStudioZoning` separates navigation from mutations. The tree expands a group into original top-level children. Endpoints are inclusive in the UI and stored as a half-open range. The tree, boundary pickers and reference overlay use the same legal cuts. Tables remain whole. A retained bookmark reference prevents removal of its target. Clearing the body leaves a manual draft unassigned.
- `StudioSourceZoningOverlay` uses `studioSourceGeometry` to measure A page rectangles and reject ambiguous anchors. Both A and the tree read the same normalized session copy. `useStudioRangeDrag` handles pointer capture and keyboard adjustments. The read-only PDF remains mounted when the layer is hidden. Dragging stages a tentative range until release. Uncertain targets require a tree, cell or header/footer choice. Page parity cannot resolve a section story after a numbering restart.
- `useStudioRangeGuard` confirms disjoint replacements and lists affected keys before applying changes. `planRangeFields` maps surviving marks by original child and paragraph position within that child. Header and footer marks retain their story part. The guard inspects the proposed shell for surviving story paths so a duplicate key in another part cannot mask a lost occurrence. A link blocks removal of its target only if the referring story remains. The guard replays the retained batches in the native session and commits the range and marks together for local undo. A rejected replay keeps the previous draft.
- `StudioSourceSelection` reads the original child or the author-selected header/footer variant in the segment inspector. `StudioSourceFormatCard` starts with an empty comparison role. Choosing a comparison target changes no draft values. An explicit edit opens that role in the global style inspector and retains the source selection for comparison and return. Changing the target or session invalidates earlier responses. `studioFormatComparison` compares representable values with the selected typography entry, keeps native precision available and labels unknown or mixed properties.
- `StudioQuickStyles` exposes heading and body controls alongside the full typography editor. Resetting one role copies just that role from the selected base. Native style sharing, locked stories, numbering decisions and the save destination remain visible to the author. Style edits, undo and navigation never request a draft render.
- `StudioPreviewControls` separates `新建效果` and `排版样张` from tab selection. A view choice commits the requested mode and increments one refresh counter. `useStudioDualCompare` owns the reference session. `useStudioTruthPreview` handles standalone previews and the separate before/after document keys. When tuning the active document, previews, numbering checks and header/footer locks use its matching embedded template and source path. The independent library write still checks the installed revision. The single-view pipeline is suspended while a comparison or empty import screen is active. The reference renderer determines the engine for B. Failure preserves the last successful result and offers retry. Request order and session identity reject late responses. A changed content signature marks the displayed result stale even when an edit happens during rendering. Engine and sample labels stay outside the page. `useStudioPdfFrame` retains the last successful metadata during a standby load. A superseded load can release only the PDF it owns. A new manual source uses its inspected story locks even before the template has a library entry.
- `FixedZoneTextSelector` resolves deliberate selections by paragraph, character offsets and occurrence. `GlobalFieldsInventoryView` shows existing keys. `FixedZoneReloadDiffModal` and `ReloadFieldClassificationList` distinguish matched, relocated and invalidated fields on Word copy reload. `StudioModeBConfirmModal` separates saving a template from upgrading a document. `TemplateLeakAuditModal` supports inspection and export checks. `useStudioNumberingSafety` stages a double-numbering choice against the active source or saved template. The save dialog carries that choice in the save payload. Document-only application copies the active native entry and changes its numbering metadata without changing the library entry. Export and its audit share the selected output mode. Cancelling a follow-up dialog leaves the library unchanged.

## 3. Render Isolation & Performance Discipline

During rapid typing, AI token streaming (10–60 tokens/s), and large workspace trees, the frontend enforces four render-isolation patterns:

1. **Mount-gated shells eliminate off-screen subscriptions:**
   - [SettingsModal.tsx](../../src/components/settings/SettingsModal.tsx), [TemplateStudioOverlay.tsx](../../src/components/style-studio/TemplateStudioOverlay.tsx), and [FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx) subscribe **solely to a single boolean flag** (`settingsOpen` / `styleStudioOpen` / `findReplaceOpen`) and `return null` when closed, ensuring zero heavy selector subscriptions, zero `useMemo` computations, and zero side effects while hidden.
2. **`React.memo` list and block boundaries:**
   - [FileTreeRow.tsx](../../src/components/sidebar/FileTreeRow.tsx) is a pure-props `memo` component receiving selection/rename flags from its parent, avoiding `O(N)` row-level store subscriptions.
   - [AgentMessageItem.tsx](../../src/components/agent/AgentMessageItem.tsx) and [AgentMessageList.tsx](../../src/components/agent/AgentMessageList.tsx) memoize historical turns so token streaming only re-renders the active tail message.
   - [BlockCard.tsx](../../src/components/preview/BlockCard.tsx) and [BlockContent.tsx](../../src/components/preview/BlockContent.tsx) use `memo` to isolate single-block focus/editing from the rest of the document.
3. **Localized input draft state:**
   - [AgentComposer.tsx](../../src/components/agent/AgentComposer.tsx) owns prompt input state locally so typing never re-renders the message list.
   - [BlockInlineEditor.tsx](../../src/components/preview/BlockInlineEditor.tsx) owns inline block edits locally and commits once on blur or confirmation.
4. **Atomic style selection & print DOM isolation:**
   - Preview, outline, titlebar, and canvas consume derived `effectiveStyle` exclusively via `useActiveStyle()`.
   - Print fallback relies on `@media print`, `.no-print`, and `.onedoc-print-sheet` DOM classes; preview refactors MUST preserve that wrapper hierarchy.

---

## 4. `ModalDialog` Nested Modal Stack Specification

All modals render through [src/components/common/ModalDialog.tsx](../../src/components/common/ModalDialog.tsx), which coordinates `Escape` handling and backdrop clicks through a module-level global stack. Feature modals **MUST NOT** attach raw `window.addEventListener("keydown", ...)` listeners for `Escape`.

### 4.1 Layer Tiers & Arbitration Rules

| `layer` Prop | Rank (`layerRank`) | Tailwind `z-index` | Typical Modals |
| :--- | :---: | :---: | :--- |
| `"base"` | `10` | `z-50` | Primary workspaces: `SettingsModal`, `DocxConvertModal` (`TemplateStudioOverlay` mounts full-screen at `fixed inset-0 z-40` outside the `ModalDialog` stack so `getModalStackDepth()` remains `0`, closing only via `返回工作区` or drawer-only `Escape` below `1120px`) |
| `"stacked"` | `20` | `z-[55]` | Secondary workflows: `TemplateLibraryManagerModal`, `TemplateLeakAuditModal`, `StudioModeBConfirmModal`, `StyleRoleMappingModal` (strictly for `.docx` -> `.od` conversion), `TemplateUpgradeDiffModal`, `SaveAsTemplateModal` |
| `"confirm"` | `30` | `z-[60]` | Highest-priority confirmations: `StudioUnsavedExitDialog`, `HeadingMigrationDialog`, `DotxDoubleNumberingDialog`, `UnsavedChangesModal` (guards both file switches and save-template-to-`.od` transitions) |

- **Top-modal resolution (`getTopModalEntry`):** Highest `layerRank` wins; ties within the same layer resolve to the highest monotonic registration sequence (`seq`, last opened).
- **Safe dismissal & non-passthrough:** Pressing `Escape` or clicking the backdrop invokes **only the topmost modal**; when the topmost modal sets `closeDisabled={true}` (e.g., active OAuth login or pending style analysis), keystrokes are consumed without leaking down to underlying modals. Global `keydown` listeners unregister automatically once the stack becomes empty.

---

## 5. Frontend Dependency Boundaries (`npm run check:cycles`)

[scripts/check-cycles.mjs](../../scripts/check-cycles.mjs) statically analyzes `src/` production source on every `npm run verify:fe` and `npm run verify` run (baseline: `KNOWN_CYCLES = []`, `KNOWN_DAG_VIOLATIONS = []`) and enforces **8 DAG rules**:

| Rule ID | Forbidden Edge | Architectural Rationale |
| :--- | :--- | :--- |
| `store-no-agent` | `src/store/*` → `src/lib/agent/*` | Prevents `store ↔ agent` runtime cycles; cross-layer notifications go through `storeEvents` |
| `store-no-components` | `src/store/*` → `src/components/*` / `App.tsx` | Keeps state strictly decoupled from view components |
| `pure-lib-no-store` | `src/lib/*` (pure modules) → `src/store/*` | Keeps pure algorithms testable in Node Vitest without UI or Store state |
| `pure-lib-no-tauri` | `src/lib/*` (pure modules) → `src/lib/tauri/*` | Prevents pure modules from invoking desktop IPC directly (`odPreviewController.ts` and `providerUtils.ts` are the explicit non-pure exceptions) |
| `pure-lib-no-localstorage` | `src/lib/*` (pure modules) accessing `localStorage` | Prevents implicit coupling of pure algorithms to browser storage |
| `common-no-store` | `src/components/common/*` → `src/store/*` | Ensures shared primitives remain pure props-driven and reusable |
| `common-no-feature-components` | `src/components/common/*` → other `src/components/*` | Prevents common UI primitives from depending on feature components |
| `types-no-upward` | `src/types/*` → non-`src/types/*` relative imports | Keeps type contracts at the bottom layer with zero upward runtime imports |

> **Additional UI constraints:** Presentational child components MUST NOT call `useAppStore.setState` or write-to-disk IPC directly; cross-feature imports are prohibited except `canvas/` assembling root entrypoints from `preview/`, `pdf/`, and `docx/`.

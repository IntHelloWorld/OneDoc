# Extending OneDoc

> This guide targets contributors and AI Agents extending OneDoc with a new `DocBlock` variant, Tauri Command, Agent tool, or built-in `StyleProfile` preset. OneDoc catches cross-layer omissions at compile and test time via **exhaustive Rust `match` (no `_ =>`)**, **fail-fast TypeScript `assertNever`**, **`Record<OneDocToolName, ToolExecutor>` compile-time registry enforcement**, and **automated cross-boundary docs checks**. Refer to `docs/specs/` for complete field schemas.

---

## 1. Adding a New `DocBlock` Variant

The current 13 `DocBlock` variants are specified in [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md). When adding a new block variant, **update both Rust and TypeScript types first, then run `cargo check` and `npm run typecheck`** so both compilers enumerate every required touchpoint—never bypass exhaustiveness checks with wildcard arms.

### 1.1 Rust Touchpoints (Wildcard `_ =>` on `DocBlock` Is Forbidden)

| Stage | File Path(s) | Required Changes |
| :--- | :--- | :--- |
| **1. Model definition** | [src-tauri/src/models/document.rs](../../src-tauri/src/models/document.rs) | Add enum variant to `DocBlock` (`#[serde(rename = "...")]` + `#[serde(skip_serializing_if = "Option::is_none")]` on all `Option<T>` fields), and implement `DocBlock::id()` and `plain_text()` |
| **2. ODXML codec & container** | [od_format/xml_writer.rs](../../src-tauri/src/od_format/xml_writer.rs) · [xml_parser.rs](../../src-tauri/src/od_format/xml_parser.rs) · [xml_parser_active.rs](../../src-tauri/src/od_format/xml_parser_active.rs) · [xml_parser_state.rs](../../src-tauri/src/od_format/xml_parser_state.rs) · [container.rs](../../src-tauri/src/od_format/container.rs) | Implement authoritative XML serialization, lenient parser state-machine branch, and plain-text extraction; update [od_format/assets.rs](../../src-tauri/src/od_format/assets.rs) if embedded media is involved |
| **3. DOCX compiler & media** | [docx_compiler/block_emitters.rs](../../src-tauri/src/docx_compiler/block_emitters.rs) · [media_renderer.rs](../../src-tauri/src/docx_compiler/media_renderer.rs) | Implement OOXML emission without disturbing existing `w:body` element emission order (evaluate `docx_compiler/sections.rs` if section boundaries are affected) |
| **4. DOCX reverse import & redline** | [docx_inspector/ast_import.rs](../../src-tauri/src/docx_inspector/ast_import.rs) · [docx_patcher/alignment.rs](../../src-tauri/src/docx_patcher/alignment.rs) | Construct the new block in `ast_import.rs` if imported from external `.docx`, and add its alignment summary arm in `alignment.rs` |
| **5. Cross-refs & PDF HTML** | [numbering/cross_ref_tokens.rs](../../src-tauri/src/numbering/cross_ref_tokens.rs) · [pdf_exporter/html_renderer.rs](../../src-tauri/src/pdf_exporter/html_renderer.rs) | Implement cross-reference text scanning and exhaustive PDF HTML rendering |
| **6. Fixtures & Golden tests** | [src-tauri/tests/fixtures/odxml/](../../src-tauri/tests/fixtures/odxml) · [fixtures/ipc/doc_document.json](../../src-tauri/tests/fixtures/ipc/doc_document.json) · [docx_compiler_golden.rs](../../src-tauri/tests/docx_compiler_golden.rs) | Extend shared ODXML fixtures, G1 IPC JSON fixtures, and G2 DOCX compiler Golden tests |

### 1.2 TypeScript Touchpoints (Terminate `switch (block.type)` with `assertNever`)

| Stage | File Path(s) | Required Changes |
| :--- | :--- | :--- |
| **1. Type definition** | [src/types/document.ts](../../src/types/document.ts) | Add discriminated interface variant to `DocBlock` matching Rust `models/document.rs` verbatim |
| **2. ODXML pipeline** | [odxml/serializer.ts](../../src/lib/odxml/serializer.ts) · [xmlParser.ts](../../src/lib/odxml/xmlParser.ts) · [converter.ts](../../src/lib/odxml/converter.ts) · [blockConverters.ts](../../src/lib/odxml/blockConverters.ts) · [normalizer.ts](../../src/lib/odxml/normalizer.ts) · [outlineSlice.ts](../../src/lib/odxml/outlineSlice.ts) · [reconcile.ts](../../src/lib/odxml/reconcile.ts) · [search.ts](../../src/lib/odxml/search.ts) | Update serialization (profile-less mode MUST match Rust byte-for-byte), parsing, normalization, word counting, ID reconciliation, and line-level search |
| **3. Markdown & doc algorithms** | [markdown/blockCodec.ts](../../src/lib/markdown/blockCodec.ts) · [docDiff.ts](../../src/lib/docDiff.ts) · [docLinter.ts](../../src/lib/docLinter.ts) · [docSearch.ts](../../src/lib/docSearch.ts) · [numbering/crossReferences.ts](../../src/lib/numbering/crossReferences.ts) | Implement Markdown fallback, Diff text extraction, empty-block linting, search/replace, and cross-reference scanning (guarded by [assertNever.ts](../../src/lib/assertNever.ts)) |
| **4. Preview canvas & editing** | [preview/BlockContent.tsx](../../src/components/preview/BlockContent.tsx) · [BlockInlineEditor.tsx](../../src/components/preview/BlockInlineEditor.tsx) · [FindReplaceBar.tsx](../../src/components/FindReplaceBar.tsx) · [documentSlice.ts](../../src/store/slices/documentSlice.ts) | Add paper canvas rendering and inline editing / replace support as applicable |
| **5. Spec & gate sync** | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) | Document the new tag and attributes in the `VERIFY:DOCBLOCK-VARIANTS` table, then run `node scripts/verify-docs.mjs --write` (`INV-3` verifies TS == Rust == Spec) |

---

## 2. Adding a New Tauri Command

1. **Implement the command in its domain module:** Add `#[tauri::command]` under `src-tauri/src/commands/` (`workspace.rs`, `document.rs`, `style.rs`, `od.rs`, `docx.rs`, or `agent.rs`).
   - **Threading discipline:** Commands performing disk I/O, ZIP work, OOXML/PDF compilation, or subprocess inspection **MUST** be `async` and offload work to `tokio::task::spawn_blocking` so the main UI thread never stalls.
   - **Zero-`null` wire discipline:** Define DTOs in `src-tauri/src/models/` with `#[serde(skip_serializing_if = "Option::is_none")]` on every `Option<T>` field so serialized payloads never emit JSON `null`.
2. **Register in launcher:** Add the handler to `tauri::generate_handler![...]` in [src-tauri/src/lib.rs](../../src-tauri/src/lib.rs) using its **full submodule path** (`commands::<domain>::<cmd_name>`) so Tauri v2 `__cmd__*` macro resolution succeeds.
3. **Add typed frontend wrapper:** Expose an `invoke<ReturnType>("<cmd_name>", ...)` wrapper in the matching `src/lib/tauri/` domain module (`workspaceApi.ts`, `documentApi.ts`, `styleApi.ts`, `recoveryApi.ts`, or `sidecarApi.ts`) and re-export from [src/lib/tauri/index.ts](../../src/lib/tauri/index.ts). Never call bare `invoke()` inside components or Store slices.
4. **Lock cross-boundary contracts:** For new IPC DTOs, add a Golden JSON fixture under `src-tauri/tests/fixtures/ipc/` and add round-trip + zero-`null` assertions in [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) and [ipcContract.golden.test.ts](../../tests/contracts/ipcContract.golden.test.ts) (which also verifies 100% parity between Rust `generate_handler!` and TS `invoke()` command names).
5. **Sync SSOT spec:** Document arguments, execution model, and security bounds in [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md), then run `node scripts/verify-docs.mjs --write` to update `AUTO-GEN:IPC-COMMANDS` (`INV-1`).

---

## 3. Adding a New Agent Tool

1. **Declare schema in protocol SSOT:** Append the tool definition (`name`, `label`, `description`, `parameters`) to `ONEDOC_TOOL_DEFINITIONS as const` in [agent-sidecar/src/protocol/toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts). `OneDocToolName`, `ONEDOC_TOOL_NAMES`, and Sidecar `HostToolBridge` registration in [tools.ts](../../agent-sidecar/src/tools.ts) update automatically. (**Security red line:** never expose unrestricted local file readers or `read_local_image_data_uri` as Agent tools.)
2. **Implement host executor:** Add the `ToolExecutor` under `src/lib/agent/executors/` (`odTools.ts`, `workspaceTools.ts`, or `styleLintExportTools.ts`), returning `toolOk(payload)` (`isError: false`) or `toolErr(payload)` (`isError: true`) from [shared.ts](../../src/lib/agent/executors/shared.ts)—never rely on text-substring matching for error detection.
3. **Bind into compile-time registry:** Register the executor in `TOOL_EXECUTORS: Record<OneDocToolName, ToolExecutor>` inside [src/lib/agent/toolRegistry.ts](../../src/lib/agent/toolRegistry.ts) (omissions fail `npm run typecheck`).
4. **Add automated tests:** Cover happy paths and `isError: true` edge cases in [agentProtocolAndTools.test.ts](../../tests/contracts/agentProtocolAndTools.test.ts), [toolRegistryAndLifecycle.test.ts](../../src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts), and [tools-and-compaction.test.mjs](../../agent-sidecar/test/integration/tools-and-compaction.test.mjs).
5. **Sync SSOT spec:** Document the tool contract in [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md) and run `node scripts/verify-docs.mjs --write` to refresh `AUTO-GEN:AGENT-TOOLS` (`INV-2`).

---

## 4. Adding a Built-in `StyleProfile` Preset

1. **Define preset:** Add the `StyleProfile` entry to `BUILTIN_STYLE_PRESETS` in [src/presets/stylePresets.ts](../../src/presets/stylePresets.ts), satisfying `schemaVersion: 1`, a valid ASCII `id`, all page/margin/font/spacing geometric invariants enforced by [style_store/validation.rs](../../src-tauri/src/style_store/validation.rs), and numbering pattern compatibility with [numbering/patterns.ts](../../src/lib/numbering/patterns.ts) and [numbering/parser.rs](../../src-tauri/src/numbering/parser.rs).
2. **Protect built-in ID from overwrite or deletion:** Register the new ID in `BUILTIN_STYLE_IDS` inside [src-tauri/src/style_store/mod.rs](../../src-tauri/src/style_store/mod.rs) (consumed by `is_builtin_style_id` in [validation.rs](../../src-tauri/src/style_store/validation.rs) and [store.rs](../../src-tauri/src/style_store/store.rs)) so `import_style_ods` auto-renames colliding imports and `delete_installed_style` refuses deletion (mirror in [presets.rs](../../src-tauri/src/style_store/presets.rs) if Rust tests reference the preset).
3. **Verify & sync SSOT spec:** Run `npm run verify` (especially [styleOverrides.golden.test.ts](../../tests/contracts/styleOverrides.golden.test.ts) and `style_store::tests`) and update the preset comparison table in [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md).

---

## 5. Post-Extension Verification Checklist

```powershell
# 1. Refresh all managed AUTO-GEN indexes and run read-only verification
node scripts/verify-docs.mjs --write

# 2. Run the full-stack local gate (typecheck, Vitest, Sidecar, 0 cycles, Vite, Cargo, Clippy, Docs)
npm run verify
```

Before committing, verify [AGENTS.md#code-to-doc-ownership](../../AGENTS.md#code-to-doc-ownership) to confirm all affected SSOT documents are updated, and run targeted desktop smoke steps under `npm run tauri dev`.

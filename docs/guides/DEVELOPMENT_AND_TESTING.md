# OneDoc Local Development, Testing & Smoke Verification Guide

> This document is the **Single Source of Truth (SSOT)** for OneDoc's local Windows development setup, Git line-ending and blame conventions, full-stack automated test matrix, `npm run verify` gate reference, and **12-step desktop core smoke checklist**. Core engineering invariants and Code-to-Doc ownership reside in [AGENTS.md](../../AGENTS.md); architectural rationale resides in [docs/adr/README.md](../adr/README.md).

---

## 1. Local Windows Environment Setup

Per [ADR-0002](../adr/0002-tauri-v2-pure-rust-zero-c-deps.md), OneDoc's Rust backend enforces **zero C/C++/CMake crate dependencies**, so no OpenSSL, SQLite C, or Python toolchain setup is required.

### 1.1 Prerequisites
- **Node.js `>= 20`** (22 or 24 LTS recommended, with `npm`)
- **Rust toolchain** (`rustup` / `rustc` / `cargo` with `rustfmt` and `clippy` components installed)
- **Windows MSVC toolchain:** Visual Studio Build Tools (Desktop development with C++ workload for Rust executable linking and Windows SDK)
- **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 10/11)
- **Optional (for PDF engine verification):** LibreOffice (`soffice`), Microsoft Word (COM), or Microsoft Edge / Google Chrome

### 1.2 Repository Initialization & Git Hygiene

```powershell
# 1. Configure git blame to ignore historical mechanical formatting commits (LF normalization & cargo fmt baseline)
git config blame.ignoreRevsFile .git-blame-ignore-revs

# 2. Install frontend & Pi Agent Sidecar dependencies, then build the Sidecar
npm install
npm --prefix agent-sidecar install
npm run build:sidecar

# 3. Launch the Tauri desktop workbench in hot-reload development mode
npm run tauri dev
```

> **Line endings & encoding discipline:** [.gitattributes](../../.gitattributes) enforces **UTF-8 without BOM and `LF` line endings** across all source files and Markdown documentation (only `*.bat` / `*.cmd` use `CRLF`). Run `git diff --check` before committing to ensure zero trailing whitespace or mixed line endings.

### 1.3 Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `ONEDOC_NODE_PATH` | Overrides the `node` executable path used by Rust `pi_sidecar` when launching the Sidecar (defaults to `node` on `PATH`) |
| `ONEDOC_PI_SIDECAR_PATH` | Overrides the `agent-sidecar/dist/server.js` entrypoint lookup path |
| `PI_CODING_AGENT_DIR` | Overrides the directory containing shared `auth.json` credentials (defaults to `~/.pi/agent`, `%USERPROFILE%\.pi\agent` on Windows) |

---

## 2. Authoritative Local Verification Gates

Per [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md), this repository does **NOT** maintain `.github/workflows/` cloud CI configs; all commits and milestone merges are gated locally on Windows using the scripts in [package.json](../../package.json):

| Script | Scope & Pass Criteria |
| :--- | :--- |
| `npm run verify` | **Authoritative full-stack gate:** runs `verify:fe` → `test:rust` → `check:rust` → `check:docs` sequentially; all stages MUST exit `0` |
| `npm run verify:fe` | Combined frontend & Sidecar gate: `typecheck` → `test:fe` → `test:sidecar` → `check:cycles` → `vite build` |
| `npm run typecheck` | Frontend `tsc --noEmit` + Sidecar `tsc --noEmit -p tsconfig.json` (including `@onedoc/agent-protocol` alias resolution) |
| `npm run test:fe` | Full `vitest run` suite (frontend, cross-boundary contracts, Store, UI, tooling) + `node --test tests/workspace-sync.test.mjs` |
| `npm run test:sidecar` | `npm run build:sidecar` + all 8 `agent-sidecar/test/` `node:test` unit suites + `rpc-smoke.mjs` end-to-end process smoke test |
| `npm run test:rust` | `cargo test --manifest-path src-tauri/Cargo.toml` (all co-located module unit tests + `src-tauri/tests/` black-box & Golden suites) |
| `npm run check:rust` | `cargo fmt --check` (zero formatting diffs) + `cargo clippy --all-targets -- -D warnings` (zero warnings across all targets) |
| `npm run check:cycles` | [scripts/check-cycles.mjs](../../scripts/check-cycles.mjs): asserts **0 circular dependencies and 0 DAG violations** in `src/` |
| `npm run check:docs` | [scripts/verify-docs.mjs](../../scripts/verify-docs.mjs): enforces all 7 documentation invariants (`INV-1`–`INV-7`); pass `--write` to sync `AUTO-GEN` blocks |
| `npm run build` | Builds Sidecar, verifies frontend `tsc --noEmit`, and runs `vite build` |
| `npm run tauri build` | Builds Windows desktop executables/installers (note Known Limitation on host `node` Sidecar runtime in [OVERVIEW.md](../architecture/OVERVIEW.md)) |

---

## 3. Automated Test Matrix

### 3.1 Frontend Vitest, Happy-DOM & Node Tests ([vitest.config.ts](../../vitest.config.ts))

The default Vitest environment is lightweight `node` backed by deterministic in-memory `localStorage` ([tests/setup/memoryStorage.ts](../../tests/setup/memoryStorage.ts)). Only paginator and React component suites opt into `// @vitest-environment happy-dom` with `@testing-library/react`:

| Domain | Test File(s) | Guarded Invariants |
| :--- | :--- | :--- |
| **Cross-boundary IPC & command parity** | [ipcContract.golden.test.ts](../../src/types/__tests__/ipcContract.golden.test.ts) | Validates all 13 `src-tauri/tests/fixtures/ipc/*.json` files against TS types with zero `null`s and asserts bidirectional `43 == 43` equality between Rust `generate_handler!` and TS `invoke()` |
| **16 ODXML Golden fixtures** | [odxmlFixtures.golden.test.ts](../../src/lib/__tests__/odxmlFixtures.golden.test.ts) | Validates `src-tauri/tests/fixtures/odxml/*.{in,out}.xml` in profile-less mode, asserting byte-for-byte parity with Rust |
| **Exhaustiveness & heading numbering** | [assertNeverAndOd1b.test.ts](../../src/lib/__tests__/assertNeverAndOd1b.test.ts) · [headingNumbering.test.ts](../../src/lib/__tests__/headingNumbering.test.ts) · [migration.test.ts](../../src/lib/numbering/__tests__/migration.test.ts) | `assertNever` fail-fast coverage, multi-level numbering state machine, unnumbered subtree propagation, cross-references, and Style Studio numbering migration |
| **Style fingerprints & overrides** | [styleOverrides.golden.test.ts](../../src/lib/__tests__/styleOverrides.golden.test.ts) | FIPS 180-4 SHA-256 / Canonical JSON vector parity with Rust and RFC 6901 override validation |
| **Pure algorithms & paginator** | [reconcileAndMultiEdit.test.ts](../../src/lib/odxml/__tests__/reconcileAndMultiEdit.test.ts) · [docDiff.test.ts](../../src/lib/__tests__/docDiff.test.ts) · [pureUtils.test.ts](../../src/lib/__tests__/pureUtils.test.ts) · [docxPaginator.test.ts](../../src/lib/paginator/__tests__/docxPaginator.test.ts) | Atomic MultiEdit, block ID reconciliation, Diff, search/image policy, and Happy-DOM pagination measurement |
| **Agent protocol & registry** | [agentProtocolAndTools.test.ts](../../src/lib/__tests__/agentProtocolAndTools.test.ts) · [toolRegistryAndLifecycle.test.ts](../../src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts) | Exhaustive 15-tool schema & `TOOL_EXECUTORS` binding, boolean `isError`, instance fencing, and IoC lifecycle |
| **Store & concurrency queues** | [useAppStore.characterization.test.ts](../../src/store/__tests__/useAppStore.characterization.test.ts) · [effectiveStyleAtomic.test.ts](../../src/store/__tests__/effectiveStyleAtomic.test.ts) · [historyLazySyncAndAssets.test.ts](../../src/store/__tests__/historyLazySyncAndAssets.test.ts) · [odRecoveryQueue.test.ts](../../src/store/__tests__/odRecoveryQueue.test.ts) | `.od` open/save loop, atomic `effectiveStyle`, 800ms history coalescing & lazy serialization, `odAssets` undo retention, and serialized FIFO native recovery queue |
| **UI components & modal stack** | [commonFoundation.test.ts](../../src/components/common/__tests__/commonFoundation.test.ts) · [wave5aComponents.test.tsx](../../src/components/__tests__/wave5aComponents.test.tsx) · [wave5bComponents.test.tsx](../../src/components/__tests__/wave5bComponents.test.tsx) | `ModalDialog` nested `Escape` stack, mount-gated shells, outline refresh, Agent panel, and canvas interactions |
| **Workspace sync, DAG & docs checks** | [tests/workspace-sync.test.mjs](../../tests/workspace-sync.test.mjs) · [tests/check-cycles.test.ts](../../tests/check-cycles.test.ts) · [tests/verify-docs.test.ts](../../tests/verify-docs.test.ts) | File watcher state machine, debounce/retry, acyclic DAG verifier unit suite, and documentation verifier unit suite (`INV-1`–`INV-7`) |

### 3.2 Pi Agent Sidecar Tests (`agent-sidecar/test/`)

Built on Node's native `node:test` + `node:assert/strict` (zero external test runner dependencies), executed by `npm run test:sidecar`:
- **Unit suites:** `credential-store.test.mjs`, `auth-channels.test.mjs`, `provider-utils.test.mjs`, `tools-and-compaction.test.mjs`, `unit/protocol.test.mjs`, `unit/runtime.test.mjs`, `unit/transport.test.mjs`, and `agent-engine.test.mjs`.
- **End-to-end process smoke:** `rpc-smoke.mjs` spawns `dist/server.js` as a real child process and exercises JSONL RPC handshake, configuration, tool callback round-trips, and clean shutdown.

### 3.3 Rust Cargo Tests (`src-tauri/`)

- **Black-box integration & cross-language Golden suites (`src-tauri/tests/`):**
  - [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) (G1: 13 `fixtures/ipc/*.json` zero-`null` wire contracts)
  - [docx_compiler_golden.rs](../../src-tauri/tests/docx_compiler_golden.rs) (G2: 13 blocks + multi-section + tables + embedded images verifying `w:body` emission order)
  - [docx_inspector_golden.rs](../../src-tauri/tests/docx_inspector_golden.rs) (G3: deterministic role clustering and mapping import)
  - [docx_patcher_golden.rs](../../src-tauri/tests/docx_patcher_golden.rs) (G4: 5 lossless surgical patch operations and AST redline export)
  - [odxml_fixtures.rs](../../src-tauri/tests/odxml_fixtures.rs) (16 profile-less shared ODXML fixtures)
  - [numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs) (5 shared `fixtures/numbering/*.json` heading numbering fixtures)
- **Co-located unit suites:** Sibling `tests.rs` modules (`#[cfg(test)] mod tests;`, including `style_store/tests.rs`, `od_format/tests.rs`, `docx_compiler/tests.rs`, `pdf_exporter/tests.rs`, `workspace/watcher_tests.rs`, `pi_sidecar/tests.rs`, `common/fs_io_tests.rs`) preserving private module access via `use super::*`.

---

## 4. 12-Step Desktop Core Smoke Checklist (`npm run tauri dev`)

After `npm run verify` passes, any milestone affecting core architecture, IPC, editor canvas, styles, or Agent flows MUST be verified on Windows under `npm run tauri dev` across all **12 core journeys**:

1. **Workspace & `.od` open:** Generate/open a sample workspace and an `.od` file; confirm no spurious template-upgrade banner and no error Toast.
2. **Four-mode view switching without flicker:** Cycle between semantic preview (`preview`), live Word preview (`docx_preview`), split (`split`), and XML source (`source`), confirming smooth double-buffered rendering without blank flashes.
3. **Edit, save & reopen stability:** Perform inline paragraph/heading edits and source edits, save (`Ctrl+S`), switch away, and reopen to confirm intact content, clean initial state, and deterministic bytes.
4. **Template switching & document overrides:** Switch built-in style presets and tweak local overrides; confirm outline numbering prefixes, paper typography, and titlebar style badge update synchronously.
5. **Style Studio sandbox & numbering migration:** Open `StyleStudioModal`, toggle automatic numbering on/off to trigger `HeadingMigrationDialog`, verify Cancel leaves the live document untouched, and confirm Apply updates cleanly.
6. **External style extraction & stacked modal `Escape` order:** Extract styles from an external `.docx` to open `StyleRoleMappingModal` (`stacked` layer); press `Escape` and confirm only the top mapping modal closes without dismissing `StyleStudioModal` (`base` layer).
7. **External `.docx` read-only viewer & lossless patching:** Open an external `.docx` in `docx-preview`, run a paragraph patch or comment via `DocxPatchModal`, and confirm a separate patched copy is produced with untouched styles and media preserved.
8. **Multi-engine export & print:** Test `.docx` export, Track Changes redline `.docx` export, `.pdf` export (including an `.od` containing embedded images), and browser print preview (`@media print`).
9. **External `.pdf` preview & import to `.od`:** Open a workspace `.pdf` and verify text extraction and conversion into an editable `.od` file.
10. **Agent `.od` batch edits & Diff review:** Run an Agent task invoking `od_edit` (including document text containing the literal word `"error"` to verify boolean `isError` accuracy), then accept/reject individual or all hunks on the canvas.
11. **Three-channel settings & session management:** Open `SettingsModal` to inspect OAuth / API Key / Custom Endpoint status, env-var detection, and connection tests; verify session switching and `compact` inside the Agent panel.
12. **Live external filesystem sync:** Create or delete files inside the workspace from Windows Explorer (including deleting the currently open file) and confirm live file-tree updates plus the read-only external-deletion banner when appropriate.

---

## 5. Local Troubleshooting Quick Reference

- **Sidecar fails to start because `dist/server.js` is missing:** Run `npm --prefix agent-sidecar install` followed by `npm run build:sidecar` so `agent-sidecar/dist/server.js` exists.
- **Rust `cargo clippy` formatting or lint failure:** Run `cargo fmt --manifest-path src-tauri/Cargo.toml` and clear every warning reported by `npm run check:rust`.
- **`npm run check:docs` reports `AUTO-GEN` drift:** Verify source and spec prose agree, run `node scripts/verify-docs.mjs --write` to update managed blocks, and re-run `npm run check:docs` read-only.
- **PowerShell 5.1 quoting issues with inline Node scripts:** Write multi-line scripts to a scratch ESM file or pipe via standard input to `node --input-type=module` rather than passing nested double quotes inline.

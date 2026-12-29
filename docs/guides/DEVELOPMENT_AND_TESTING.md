# OneDoc Local Development, Testing & Smoke Verification Guide

> This document is the **Single Source of Truth (SSOT)** for OneDoc's local Windows development setup, Git line-ending and blame conventions, full-stack automated test matrix, `npm run verify` gate reference, and **12-step desktop core smoke checklist**. Core engineering invariants and Code-to-Doc ownership reside in [AGENTS.md](../../AGENTS.md); architectural rationale resides in [docs/adr/README.md](../adr/README.md).

---

## 1. Local Windows Environment Setup

Per [ADR-0002](../adr/0002-tauri-v2-pure-rust-zero-c-deps.md), OneDoc's Rust backend enforces **zero C/C++/CMake crate dependencies**, so no OpenSSL, SQLite C, or Python toolchain setup is required.

### 1.1 Prerequisites
- **Node.js `>= 22.19.0`** with npm (24 LTS recommended). The [locked Sidecar dependencies](../../agent-sidecar/package-lock.json) set the minimum. Node integration tests also use `module.registerHooks` and native TypeScript stripping.
- **Rust toolchain** (`rustup` / `rustc` / `cargo` with `rustfmt` and `clippy` components installed)
- **Windows MSVC toolchain:** Visual Studio Build Tools (Desktop development with C++ workload for Rust executable linking and Windows SDK)
- **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 10/11)
- **Optional office applications** include Word, WPS and LibreOffice for page preview. Use Microsoft Word to verify Word pagination. PDF export tries Word COM, LibreOffice and headless Edge or Chrome before requesting print fallback. Static drawings require Word or LibreOffice.

### 1.2 Repository Initialization & Git Hygiene

Use the [separate setup and verification commands](../../onedoc-next/README.md) inside `onedoc-next/` for OneDoc Next. Install both Next packages from their own locks. The Next gate includes the Next Pi build, runtime tests and RPC smoke. The root commands below cover the original application. For changes to Next, run both sets of checks and use a distinct WebView2 profile and debugging port for each desktop.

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

The [Vite development server](../../vite.config.ts) skips `src-tauri/` and `.agent-acceptance/` when watching for frontend changes. This keeps recorded frames out of the startup scan. OneDoc can still open a writing workspace inside the acceptance directory.

> **Line endings & encoding discipline:** [.gitattributes](../../.gitattributes) enforces **UTF-8 without BOM and `LF` line endings** across all source files and Markdown documentation (only `*.bat` / `*.cmd` use `CRLF`). Run `git diff --check` before committing to ensure zero trailing whitespace or mixed line endings.

### 1.3 Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `ONEDOC_NODE_PATH` | Overrides the `node` executable path used by Rust `pi_sidecar` when launching the Sidecar (defaults to `node` on `PATH`) |
| `ONEDOC_PI_SIDECAR_PATH` | Overrides the `agent-sidecar/dist/server.js` entrypoint lookup path |
| `PI_CODING_AGENT_DIR` | Overrides the directory containing shared `auth.json` credentials (defaults to `~/.pi/agent`, `%USERPROFILE%\.pi\agent` on Windows) |

### 1.4 Google Stitch MCP for UI design (optional)

Contributors can use Google Stitch in Codex to inspect OneDoc designs and explore UI changes. The desktop app, Pi Agent Sidecar, builds and tests run independently of Stitch.

**Check an existing connection.** Run `codex mcp get stitch` to check that the server is enabled and points to `https://stitch.googleapis.com/mcp`. In a new Codex session, ask Stitch to call `list_projects` with `pageSize` set to `1`. A successful response, even an empty list, confirms authenticated access without changing any projects.

**Local Gemini setup.** The configured Windows workstation uses Codex's [`http_headers_helper`](https://developers.openai.com/codex/mcp/) to run `~/.codex/stitch-headers.cjs` with Node.js. The helper reads the Stitch `X-Goog-Api-Key` header from `~/.gemini/config/mcp_config.json` at connection time. Both files live outside the repository. Running the helper directly prints the secret.

**Set up a new workstation.** Create a key in [Stitch](https://stitch.withgoogle.com/) under **Settings → API Keys**. Make `STITCH_API_KEY` available to the process that launches Codex. Add the following [Stitch MCP configuration](https://github.com/google-labs-code/stitch-skills#prerequisites) to `~/.codex/config.toml` if the `stitch` entry is absent, then restart Codex and run the read-only check above. Keep the key out of Git.

```toml
[mcp_servers.stitch]
url = "https://stitch.googleapis.com/mcp"
env_http_headers = { "X-Goog-Api-Key" = "STITCH_API_KEY" }
startup_timeout_sec = 30
tool_timeout_sec = 300
```

**Use local references.** The gitignored `.stitch/` directory can contain the OneDoc Porcelain Azure design system (`DESIGN.md`), project and screen metadata (`metadata.json`), and HTML/PNG mockups under `designs/`. For the manual Style Studio, start with `.stitch/designs/08-studio-direct-zoning.html` and its companion PNG. If the exports are absent, follow the written task requirements. Use the running desktop app for the visual acceptance checks in section 4.

---

### 1.5 Local Word comparisons

For an optional native import diagnostic, set `ONEDOC_DIRECT_INPUT` to a local DOCX and run `cargo test --manifest-path src-tauri/Cargo.toml --lib input_tests::local_direct_replay`. The test reads a private copy into a disposable Studio session, saves and reopens the unmarked master, then compiles a detached writing document after removing its temporary master. Set `ONEDOC_DIRECT_EXPORT` to a fresh local destination to retain the resulting DOCX. The default derives a profile by analyzing the source. Set `ONEDOC_DIRECT_BASE=modern` to use the Modern Report preset directly instead. Clear all three variables before running other tests. This check does not exercise the desktop or establish visual equality.

Use `Word 单页` in the Studio reference footer to inspect the first, middle and final physical pages. Confirm that the page appears before any text mapping. Compare the print output against a full Word reference using the same rasterizer for both PDFs. Capture UI screenshots separately. Refresh a document with a native time field across a digit change. Verify a new pagination and output identity, then test a failed refresh, its stale indicator and retry.

For mixed-format headings, exercise the inline editor, save and reopen the document, then change the title. Check the title in generated contents, the number and first styled character, the next baseline and the full-page comparison. Include a plain control and a heading whose handwritten number crosses a formatting boundary.

For raised text, select repeated digits separately, remove a mark, undo, save and reopen. Compare the first raised glyph and the following normal glyph with their Word baselines. Include an unmarked control and check that a text edit retains unrelated marks.

Use a selection containing spaces to check inline typography. Apply different basic Latin and extended Latin fonts, a script hint, explicit zero spacing and a disabled grid. Check a mixed selection, clear the settings, undo and reopen. Compare both glyph positions and adjacent unformatted text in Word.

For structured tables, test a header that spans into the body, a combined horizontal and vertical merge, both omitted edges and blank paragraphs. Edit an origin, undo and reopen. Compare the exported physical cells, paragraph order, significant spaces, column grid and merge chains in Word. Separately verify legacy ragged tables, untouched fixed tables and tracked export of a change after the first cell paragraph.

In Studio create a layout with a sub-300-twip column, zero margin, explicit false, row height and a cell-specific border. Assign it in a grid, undo, save, reopen and export with Word. Compare the last grid edge, blank-cell marks, cell versus paragraph fill and the baseline following each adjacent table. Check that changing the column count blocks an incompatible save and that clearing a reference restores the unassigned renderer. Verify tracked edits stay on the intended physical cell.

Exercise a paragraph layout on ordinary text, an empty paragraph and a heading. Check exact and minimum line heights, explicit zero spacing, two types of indentation, a marked blank line and tab stops. Save and reopen with a detached profile, undo a change and reject an unavailable base after a template update. Compare several successive baselines in Word and inspect the next page.

Use [compare-word.mjs](../../scripts/compare-word.mjs) from the repository root on a Windows acceptance machine. Rendering requires Microsoft Word, Windows PowerShell 5.1 and Poppler's `pdftoppm` on the path. The portable tests under `tests/scripts/` run without those tools or any private inputs.

The default inventory is `.agent-test-resources/word-templates/cases/manifest.json`. To select a different inventory use `--manifest <root>/cases/manifest.json`. Each entry in the `required` array has a unique `id`, a `path` relative to that root, a byte count `bytes` and a hexadecimal `sha256`. A full run requires exactly six distinct DOCX inputs. A focused run can use a single-entry inventory. Both modes accept only DOCX files. Keep the entire inventory and its files outside version control.

```powershell
npm run compare:word -- --all --check-inputs
npm run compare:word -- --case $caseId --references
npm run compare:word -- --case $caseId --exports $exportDirectory
npm run compare:word -- --all --exports $exportDirectory
```

Set `$caseId` from the inventory. Place independently authored final exports in a separate private directory as `<id>.docx`. Hard links and byte copies of the source are rejected as exports. Run serially with the same printer and fonts. The worker verifies ownership of a new hidden Word instance before opening each disposable copy read-only. It disables macros, link refresh and print-time field updates, requests no explicit field updates in any story and lets Word paginate normally. It exports all pages for print without markup or preview bookmarks. Unsupported active content, data links, automatic refresh, repair or an unavailable engine block measurement.

Each command creates a fresh directory under `.agent-acceptance/<YYYY-MM-DD>-<ID>/` and prints the path to `report.json`. Use `--task E13-T02` or another task ID to override the default `E13-T01`. Keep these files local. Each render records Word build, fonts, printer and export policy. The report includes the rasterizer environment. Both reference renders must agree before the export is compared. Page counts, page boxes and rotation are checked, then full MediaBox pages render to 144 DPI RGB8 with no tolerance or masking. Changed pages include lossless RGB difference PNGs with black for unchanged pixels. Page numbers start at one. Pixel boxes use a zero-based top-left origin.

Exit `0` means the requested operation succeeded. Only `mode=comparison`, `scope=all`, `status=match` demonstrates pixel equality for all six documents. Inventory verification and reference stability are separate operations. A visual difference exits `1`. Missing inputs, unstable references, environment drift or renderer errors exit `2`. A pixel match alone cannot establish authoring provenance or changed-content reflow. Verify both in the desktop journey.

---

## 2. Authoritative Local Verification Gates

Per [ADR-0010](../adr/0010-security-boundaries-and-image-policy.md), this repository does **NOT** maintain `.github/workflows/` cloud CI configs; all commits and milestone merges are gated locally on Windows using the scripts in [package.json](../../package.json):

| Script | Scope & Pass Criteria |
| :--- | :--- |
| `npm run verify:changed` | Development checks selected from the Git diff. Use `-- --dry-run` to inspect the plan or `-- --base <ref>` to set the comparison point. |
| `npm run verify` | **Authoritative full-stack gate:** runs `verify:fe` → `test:rust` → `check:rust` → `check:docs` sequentially; all stages MUST exit `0` |
| `npm run verify -- --reuse` | Repeat the full gate on an already verified commit. Revalidate a matching local result and rerun `check:docs`, or run the full stack on a miss. |
| `npm run verify:fe` | `typecheck:fe` → `test:fe` → `test:sidecar` → `test:integration:built` → `check:cycles` → `check:file-size` → `vite build`. Sidecar's single `tsc -p tsconfig.json` build type-checks and emits JS for both Node suites. |
| `npm run typecheck` | Frontend `tsc --noEmit` (covering `src/`, `tests/contracts/`, `tests/setup/`) + Sidecar `tsc --noEmit -p tsconfig.json` (including `@onedoc/agent-protocol` alias resolution) |
| `npm run test:fe` | Full `vitest run` suite (`src/**/__tests__/`, `tests/contracts/`, `tests/scripts/`) |
| `npm run test:sidecar` | `npm run build:sidecar` + glob-discovered `agent-sidecar/test/{unit,integration}/**/*.test.mjs` (`node:test`) + `test/smoke/rpc-smoke.mjs` |
| `npm run test:integration` | `npm run build:sidecar` + cross-subsystem `node:test` integration suites under `tests/integration/**/*.test.mjs` |
| `npm run test:rust` | `cargo test --manifest-path src-tauri/Cargo.toml` (all co-located module unit tests + `src-tauri/tests/` black-box & Golden suites) |
| `npm run check:rust` | `cargo fmt --check` (zero formatting diffs) + `cargo clippy --all-targets -- -D warnings` (zero warnings across all targets) |
| `npm run check:cycles` | [scripts/check-cycles.mjs](../../scripts/check-cycles.mjs): checks for cycles, layer violations and forbidden [UI imports](../architecture/FRONTEND_AND_STATE.md) in `src/` |
| `npm run check:file-size` | [scripts/check-file-size.mjs](../../scripts/check-file-size.mjs): enforces the **800-physical-line hard cap** across all `.ts`/`.tsx`/`.mts`/`.cts`/`.js`/`.jsx`/`.mjs`/`.cjs`/`.rs`/`.css` files with anti-rot `declarative-data-table`-only `ALLOWLIST` validation (`--top [N]` prints largest files) |
| `npm run check:docs` | [scripts/verify-docs.mjs](../../scripts/verify-docs.mjs): enforces all 8 documentation & task-workspace invariants (`INV-1`–`INV-8`); pass `--write` to sync `AUTO-GEN` blocks |
| `npm run build` | Builds Sidecar, verifies frontend `tsc --noEmit`, and runs `vite build` |
| `npm run tauri build` | Builds Windows desktop executables/installers (note Known Limitation on host `node` Sidecar runtime in [OVERVIEW.md](../architecture/OVERVIEW.md)) |

Git omits empty directories. After the last Epic is archived, `INV-8` allows `.agent-tasks/active/` to be absent only when the board retains its required header and seven-column separator with no task rows. Archive links are still checked.

### 2.1 Selecting tests during development

Run `npm run verify:changed` while iterating. [The planner](../../scripts/verify/changed.mjs) uses the merge base with local `main` on a task branch and the local `origin/main` ref on `main`. Without the remote ref, `main` uses `HEAD`. No fetch occurs. Use `npm run verify:changed -- --base HEAD --dry-run` to preview only local edits. All comparisons include staged, unstaged and non-ignored untracked paths. A missing base fails explicitly. An empty diff reports no work.

| Changed input | Checks selected |
| --- | --- |
| Project Markdown or task records only | Git whitespace checks and `check:docs` |
| Frontend source | Incremental TypeScript check, dependency boundaries and affected Vitest files. An uncovered source expands to the full Vitest suite. CSS also triggers the production Vite build. |
| Sidecar or Node integration | [Reverse imports](../../scripts/verify/node-tests.mjs) map emitted JS to TypeScript. Explicit rules cover generated Agent and workspace entrypoints, IPC mocks and RPC smoke. Shared helpers select their consumers. Unmapped modules expand the relevant Node suites. |
| Rust module or test | [Module consumers and contract pairs](../../scripts/verify/rust.mjs), formatting, one filtered library run and selected integration binaries. A missing library filter expands to all Cargo tests. Filtering reduces test execution and can still require recompiling the crate. |
| Shared fixtures, IPC, numbering, ODXML or style | Pair the native and TypeScript readers even when they load data directly from disk. |
| Core models, shared Agent protocol, verification scripts, configuration, deleted code, renames of code or unknown inputs | Run the full gate. |

The planner combines all changed paths before execution. It uses the existing TypeScript parser for static imports, type dependencies, re-exports and literal dynamic imports so the preview can list the same files Vitest will run. It builds the Sidecar at most once when selected tests need emitted JS. Workspace-only Node tests load frontend sources directly. The standalone `test:sidecar` and `test:integration` commands each build first. Reserve `test:integration:built` for the combined gate.

When adding runtime-generated imports, file readers, native module dependencies or shared fixtures, update the relevant selection rules and the `tests/scripts/verify*.test.ts` regression suites. Static selection can miss these edges. Check the planned tests and run additional suites for the changed behavior when necessary. A targeted pass never substitutes for full verification or the required desktop tier.

### 2.2 Reusing a successful full run

Run `npm run verify` on the final clean task commit after rebasing. After a fast-forward, use `npm run verify -- --reuse` before pushing the same commit. Keep the existing clean-tree, fetch, ancestry, outgoing-diff and independent review checks. For a fresh rerun, milestone verification or Epic archival, omit `--reuse`.

[The full gate](../../scripts/verify/full.mjs) stores a local success record under `<git-common-dir>/onedoc-verify/<HEAD>.json`, shared by linked worktrees. Reuse requires a clean index and working tree, the same commit, matching platform, tool versions, installed npm lock metadata, build environment and local configuration, and a successful result less than six hours old. Rechecking never extends the window. Missing or invalid evidence, changed inputs, linked `node_modules` directories, or external fixture and executable overrides require a fresh run. Recreate dependencies and run fresh if installed files were edited in place. No environment values are stored in the record.

The runner invalidates a reusable result before rechecking, verifies inputs again on completion and always runs the branch-sensitive documentation checks including `INV-8`. Failed, interrupted, dirty, partial and preview runs cannot issue a success record. Reuse certifies the test result only. Build the application separately when a new worktree needs local artifacts.

---

## 3. Test Directory Layout, Constraints & Automated Matrix

Run `cargo test --manifest-path src-tauri/Cargo.toml --lib -- multi_body studio_authoring::ranges` for the native multi-body range and package checks. For compatibility runs, point `ONEDOC_MULTIBODY_FIXTURES` at a fresh absolute `.agent-acceptance/<run>/workspace` directory and run the test `reproducible_masters_create_independent_checked_snapshots_without_private_content`. It writes `master.odtpl` and `master-with-fields.odtpl` exclusively. The inputs are synthetic. Clear the environment variable before full verification.

For the [document compatibility check](../specs/OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans), use a separate fresh workspace under the same ignored root. Copy both masters into it and place each pinned reader's synthetic controls under its short revision (`76b6789`, `771f139`, `f0a6ecb`). Include `letter.odtpl` and `ordinary.od` for all three, `protected.od` for the two later revisions and `inline.odtpl`, `inline.od` and `both.od` for the last. Set `ONEDOC_MULTIBODY_COMPAT_FIXTURES` to that absolute workspace only for the test `emit_native_compatibility_pair_and_verify_earlier_reader_controls`. It checks the controls and exclusively creates both documents and their XML. Run each pinned reader on independent copies and compare every input hash before and after. Keep independent overwrite probes on additional scratch copies. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib -- multi_body legacy_guard commands::od::recovery_tests` without the environment variables for routine regression coverage.

For structural review on the Word source, run `cargo test --manifest-path src-tauri/Cargo.toml --lib source_range::tests` and the `sourceRangeFlow` and `wordRailGestures` Vitest suites. Verify a split bookmark on the source including one that legacy zoning could prune. Try the source-first picker on an input outside ordinary conversion and verify there is no implicit save or ordinary rendering request. Run the native slot tests together with the ordinary inspector and session tests. Confirm a writing span between a native table and a trailing paragraph, compare an unchanged export in Word, then remove the working source, reopen independently and edit the writing span. Check both proofs, detached export, round-trip integrity and explicit rejection of stale confirmations. For a retained native footer, verify the field instruction and cached story, relationship target, content type and style chain. Include a dormant first-page footer and check that neither footer leaks into editable settings. Verify a paired Word replay at 144 DPI, then grow the writing paragraph and confirm that the page count and live page labels advance without changing the fixed XML.

For a native slot between physical sections, include the `slot_inheritance_tests`, `native_slot` and ordinary inspector suites. Exercise adjacent section ends, mixed orientations, a linked footer, an explicit replacement and a page-number restart. Check the slot mirror and the ledger against the actual body order. Test implicit paragraph spacing on a document grid, a paired navigation bookmark and a checked VML image. Invalidate one dependency at a time, including the media bytes, relationship and content type. Recompute the hash for invalid snapshots to check that a valid digest cannot grant additional ownership.

Exercise Studio range confirmation with `cargo test --manifest-path src-tauri/Cargo.toml --lib -- studio_pages_tests::range_tests` and `npx vitest run src/components/style-studio/__tests__/interiorRangeActions.test.tsx tests/contracts/ipcContract.golden.test.ts`. Check cancellation, expired reviews, exact approval and the separate save path before testing independent writing.

The [multi-body contract](../specs/OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans) has its own fixtures under `src-tauri/tests/fixtures/odxml/multi-body/`. Run `npx vitest run tests/contracts/multiBody.golden.test.ts` and `cargo test --manifest-path src-tauri/Cargo.toml --test multi_body` together. Both compare canonical bytes, reject malformed inputs and check the same changes against trusted scopes and source-edit permissions. Keep the sixteen profile-less fixture pairs independent.

For [checked writing sessions](../specs/IPC_AND_SIDECAR_RPC.md#checked-writing-sessions), run `cargo test --manifest-path src-tauri/Cargo.toml --lib -- commands::multi_body commands::od::recovery_tests`. Exercise the desktop with independent copies of both synthetic documents. Stage approved changes on both sides, close, reopen, restore and verify the saved copy. Repeat with a replaced source, a stale recovery revision and an existing Save As destination. Compare prior files and drafts byte for byte. Keep session evidence in `.agent-acceptance/`.

For [multi-body Word assembly](../specs/STYLE_AND_OOXML.md#compiling-a-multi-body-document), run `cargo test --manifest-path src-tauri/Cargo.toml --lib word_tests` to inspect packaged XML, relationships, section carriers and controlled pagination feedback. Run `cargo test --manifest-path src-tauri/Cargo.toml --test multi_body_outline` and `npx vitest run tests/contracts/multiBodyOutline.golden.test.ts` against the shared `multi-body/outline.json` vector in addition to the five numbering fixtures. Measure real Word pages separately during desktop acceptance.

For [checked output](../specs/IPC_AND_SIDECAR_RPC.md#checked-writing-output), run `cargo test --manifest-path src-tauri/Cargo.toml --lib -- commands::multi_body::output writing_tests pdf_reader::word`. Check missing Word, repeated targets, pagination drift and stale delivery. In the desktop, place two identical headings around a growing table. Compare the linked contents, field values, pictures and page order in preview, DOCX, PDF and the isolated print surface. Switch files before the deferred print and verify that no print dialog opens.

Run `npm run build:sidecar` and `node --test tests/integration/multi-body-tools.test.mjs` for the [multi-body Agent workflow](../specs/AGENT_TOOLS_AND_LINTER.md#37-checked-multi-body-writing). This suite sends real Sidecar tools through the production frontend registry and supplies independently specified native replies. A synthetic native report checks the size of the initial tree, field-only discovery, focused reads of two empty paragraphs and access to omitted fixed blocks. The size check measures serialized bytes. Verify the actual context limit separately with an authorized model.

For desktop acceptance repeat the same-heading and duplicate-paragraph case against actual native sessions. Partially accept a proposal, reject its remainder, undo and compare with a manual edit. Verify stale calls after a file switch and inspect both exported files.

For a library round trip, run the [master fixture](../../src-tauri/src/commands/multi_body_fixture.rs), [creation and library checks](../../src-tauri/src/commands/style/multi_body_tests.rs) and [upgrade checks](../../src-tauri/src/commands/multi_body/upgrade/tests.rs) with `cargo test --manifest-path src-tauri/Cargo.toml --lib -- multi_body`. Run `npm run test:fe -- multiBody` for the picker, selection, review and session contracts. These checks use generated data and require no installed Office software.

Run the [interior range review suite](../../src/components/style-studio/__tests__/interiorRangeActions.test.tsx) for complete-host selection, cancellation, stale confirmations, affected fields and history. In the desktop editor select the numbered directions between two narrative areas. Confirm fixing, resizing and releasing the complete range. Verify that a refused release leaves the prior lock intact. Reopen the new template after Save As, create a detached document, edit both sides and reject a crossing edit. Confirm independent Agent targets, recovery and Word and PDF output after reflow. Repeat with only a section break and verify that no second target appears.

In an isolated desktop profile, import the generated `master-with-fields.odtpl` through New document, move the source out of reach, create two documents and remove the live library entry. Compare their IDs, opened content, fields and embedded media. Retain hashes of the master, source and second document. Edit both sides of the first document, review a partial Agent proposal, recover, reopen and check Word output and printed links after reflow. For a third span, construct five alternating owners with separate lineages and two fixed instructions. Use `build_master` with the same verified layout. To exercise upgrade, generate another revision changing only the profile name, then one changing the first interior instruction. Install each by removing the previous live entry and importing the next. Cancel once, create the compatible copy, check the original and require refusal for the changed instruction. Keep prior binaries, synthetic packages and captures in the local evidence directory.

The inline equation grammar shares accepted and rejected expressions under `src-tauri/tests/fixtures/odxml/inline-math.json`. Run `tests/contracts/inlineMath.test.ts` and the Rust `inline_math` tests together. For desktop changes, edit a variable between unchanged text and a number, reopen the saved document, export and verify native editing in Word. For legacy inputs verify the decoded structure and the absence of embedded parts and linked targets in addition to testing the layout warning.

### 3.1 Test Directory Layout & Engineering Constraints

OneDoc partitions automated tests across **four strictly separated zones** enforced automatically on every run by [tests/contracts/testLayout.test.ts](../../tests/contracts/testLayout.test.ts):

```text
OneDoc/
├── src/**/__tests__/                 # Co-located frontend unit, Store & React component tests (Vitest)
│   ├── *.test.ts(x)                  #   Test files directly inside __tests__/
│   └── helpers/*.ts(x)               #   Optional single-level test helpers (no *.test.* / *.spec.*)
├── tests/                            # Repository-level tests (ONLY 4 subdirs; 0 loose root files)
│   ├── setup/                        #   Shared test setup & fixture helpers (no *.test.* files)
│   ├── contracts/                    #   Cross-language Golden & cross-boundary contracts (Vitest, type-checked)
│   ├── integration/                  #   Cross-subsystem / cross-runtime Node suites (node:test)
│   │   ├── *.test.mjs                #     Cross-subsystem test suites
│   │   └── helpers/*.mjs             #     Optional single-level shared harnesses (no *.test.* / *.spec.*)
│   └── scripts/                      #   Repository verification script tests (Vitest)
├── agent-sidecar/test/               # Pure Sidecar tests ONLY (unit/integration/smoke + optional helpers/; 0 loose root files)
│   ├── unit/                         #   Sidecar unit tests (*.test.mjs)
│   ├── integration/                  #   Sidecar credential/auth/tools integration tests (*.test.mjs)
│   ├── smoke/                        #   Child-process JSONL RPC smoke test (rpc-smoke.mjs)
│   └── helpers/                      #   Optional pure Sidecar test helpers (*.mjs; no *.test.* / *.spec.*)
└── src-tauri/                        # Rust backend tests
    ├── src/**/tests.rs (*_tests.rs)  #   Flat co-located white-box module unit suites (#[cfg(test)] mod tests)
    ├── src/<mod>/tests/              #   Co-located Rust unit submodule dirs (mod.rs, helpers.rs, *_tests.rs)
    └── tests/                        #   Black-box integration/Golden suites (*.rs, common/, fixtures/)
```

#### Placement Decision Matrix

| Test Scope | Target Directory | Required Filename Pattern | Runner & Type-Check |
| :--- | :--- | :--- | :--- |
| Top-level `src/lib/*.ts` single-file module | `src/lib/__tests__/` | `<module>.test.ts` | Vitest + `tsc --noEmit` |
| Frontend subsystem (`src/lib/<subsys>/`, `src/store/`, `src/components/`) | `<moduleDir>/__tests__/` | `<feature>.test.ts` / `<feature>.test.tsx` | Vitest + `tsc --noEmit` |
| Co-located frontend test helpers (excl. `src/types/`) | `src/**/__tests__/helpers/` | `*.ts` / `*.tsx` (single level; no `*.test.*` / `*.spec.*`) | `tsc --noEmit` (`tsconfig.json` `"src"`; skipped by `check:cycles`) |
| Cross-language Golden / IPC / layout / protocol contract | `tests/contracts/` | `<domain>.test.ts` or `<domain>.golden.test.ts` | Vitest + `tsconfig.json` `include` |
| Cross-subsystem or frontend-to-Sidecar Node integration harness | `tests/integration/` | `<suite>.test.mjs` | `npm run test:integration` (`node --test`) |
| Cross-subsystem integration test helpers | `tests/integration/helpers/` | `*.mjs` (single level; no `*.test.*` / `*.spec.*`) | Imported by `tests/integration/*.test.mjs` |
| Verification script tests (`scripts/*.mjs`) | `tests/scripts/` | `<script>.test.ts` | Vitest |
| Shared Vitest setup & fixture loaders | `tests/setup/` | `*.ts`, `*.mjs`, `*.d.mts` (no `*.test.*`) | `tsconfig.json` `include` |
| Pure Sidecar unit / integration / RPC smoke | `agent-sidecar/test/{unit,integration,smoke}/` | `*.test.mjs` (`unit`/`integration`), `*.mjs` (`smoke`) | `npm run test:sidecar` (glob discovery) |
| Pure Sidecar test helpers | `agent-sidecar/test/helpers/` | `*.mjs` (single level; no `*.test.*` / `*.spec.*`) | Imported by Sidecar tests (zero `src/` / `"esbuild"` imports) |
| Rust private/module unit vs black-box Golden | `src-tauri/src/**/` vs `src-tauri/tests/` | `tests.rs` / `*_tests.rs` or `<mod>/tests/{mod.rs, helpers.rs, *_tests.rs}` vs `*.rs` + `common/` | `cargo test` |

#### Mandatory Layout & Isolation Rules
1. **Frontend `src/` rules:** Every test file in `src/` MUST sit directly inside a `__tests__/` folder and end with `.test.ts` or `.test.tsx` (`.spec.*`, `.test.mjs`, and arbitrary nested subdirectories inside `__tests__/` are forbidden). An optional single-level `helpers/` subdirectory inside `__tests__/` (`src/**/__tests__/helpers/*.{ts,tsx}`) is permitted for shared test fixtures/mocks, provided it contains zero `*.test.*` / `*.spec.*` files and zero deeper subdirectories. Cross-language `.golden.test.*` suites, `src/types/__tests__/`, and `src/types/__tests__/helpers/` are forbidden inside `src/` (use `tests/contracts/` or `tests/setup/`). Subsystem tests and their `helpers/` MUST live inside `src/lib/<subsystem>/__tests__/` rather than `src/lib/__tests__/`. Transient milestone names (`wave*`, `pr*`) are forbidden. [tsconfig.json](../../tsconfig.json) `"include"` covers `"src"` (so `__tests__/helpers/` stays type-checked), while [scripts/check-cycles.mjs](../../scripts/check-cycles.mjs) skips all `__tests__/` directories (including `__tests__/helpers/`).
2. **Root `tests/` rules:** Only `contracts/`, `integration/`, `scripts/`, and `setup/` are permitted at `tests/` root; loose files are forbidden. Within `tests/integration/`, an optional single-level `helpers/` directory (`tests/integration/helpers/*.mjs`) is permitted for shared Node harnesses (forbidding `*.test.*`, `*.spec.*`, and deeper nesting); all other files under `tests/integration/` MUST match `*.test.mjs`, and at least one test file must exist. Vitest discovers repository-level suites only in `tests/contracts/` and `tests/scripts/`. [tsconfig.json](../../tsconfig.json) MUST include `"src"`, `"tests/contracts"`, and `"tests/setup"` so all contract tests remain strictly type-checked.
3. **Pure Sidecar isolation:** `agent-sidecar/test/` permits the required `unit/`, `integration/`, and `smoke/` directories plus an optional `helpers/` directory (zero loose root files), discovered automatically via globs in [agent-sidecar/package.json](../../agent-sidecar/package.json). When `helpers/` exists, every file inside it MUST sit directly in `helpers/`, match `*.mjs`, and NOT match `*.test.*` or `*.spec.*`. All Sidecar test and helper files (`unit/`, `integration/`, `smoke/`, and `helpers/`) **MUST NOT** import frontend `src/` paths or `"esbuild"` (cross-boundary frontend-to-Sidecar harnesses belong in `tests/integration/`).
4. **Rust layout rules:** `src-tauri/tests/` permits only `*.rs` test targets plus `common/` and `fixtures/{ipc,numbering,odxml}/`. Under `src-tauri/src/`, flat unit-test files MUST be named `tests.rs` or `*_tests.rs`, while co-located Rust unit submodule directories `src-tauri/src/<mod>/tests/` are permitted with direct children matching `mod.rs`, `helpers.rs`, or `*_tests.rs` (top-level `src-tauri/src/tests/` and deeper nesting inside `<mod>/tests/` are forbidden; submodules access host private items via `use super::super::*;` without widening `pub(crate)` visibility).

### 3.2 Frontend Vitest & Node Integration Matrix ([vitest.config.ts](../../vitest.config.ts))

The default Vitest environment is lightweight `node` backed by deterministic in-memory `localStorage` ([tests/setup/memoryStorage.ts](../../tests/setup/memoryStorage.ts)). Only paginator and React component suites opt into `// @vitest-environment happy-dom` with `@testing-library/react`:

| Domain | Test File(s) | Guarded Invariants |
| :--- | :--- | :--- |
| **Cross-boundary IPC & layout contracts** | [ipcContract.golden.test.ts](../../tests/contracts/ipcContract.golden.test.ts) · [testLayout.test.ts](../../tests/contracts/testLayout.test.ts) | Validates all 11 `src-tauri/tests/fixtures/ipc/*.json` files against TS types with zero `null`s, asserts bidirectional command set equality between Rust `generate_handler!` and TS `invoke()`, and enforces 4-zone test layout & Sidecar isolation |
| **16 ODXML Golden fixtures** | [odxmlFixtures.golden.test.ts](../../tests/contracts/odxmlFixtures.golden.test.ts) | Validates `src-tauri/tests/fixtures/odxml/*.{in,out}.xml` in profile-less mode, asserting byte-for-byte parity with Rust |
| **Exhaustiveness & heading numbering** | [assertNeverAndOd1b.test.ts](../../tests/contracts/assertNeverAndOd1b.test.ts) · [headingNumbering.golden.test.ts](../../tests/contracts/headingNumbering.golden.test.ts) · [migration.test.ts](../../src/lib/numbering/__tests__/migration.test.ts) | `assertNever` fail-fast coverage, multi-level numbering state machine, unnumbered subtree propagation, cross-references, and Style Studio numbering migration |
| **Style fingerprints & overrides** | [styleOverrides.golden.test.ts](../../tests/contracts/styleOverrides.golden.test.ts) | FIPS 180-4 SHA-256 / Canonical JSON vector parity with Rust and RFC 6901 override validation |
| **Agent protocol & tool registry** | [agentProtocolAndTools.test.ts](../../tests/contracts/agentProtocolAndTools.test.ts) · [agentRpcProtocol.test.ts](../../tests/contracts/agentRpcProtocol.test.ts) · [toolRegistryAndLifecycle.test.ts](../../src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts) | Exhaustive 13-tool schema & `TOOL_EXECUTORS` binding, boolean `isError`, Sidecar `agent_event` & browser SSE/abort RPC protocol, instance fencing, and IoC lifecycle |
| **Frontend pure algorithms & paginator** | [reconcileAndMultiEdit.test.ts](../../src/lib/odxml/__tests__/reconcileAndMultiEdit.test.ts) · [docDiff.test.ts](../../src/lib/__tests__/docDiff.test.ts) · [providerUtils.test.ts](../../src/lib/__tests__/providerUtils.test.ts) · [pureUtils.test.ts](../../src/lib/__tests__/pureUtils.test.ts) · [renderDisplay.test.ts](../../src/lib/__tests__/renderDisplay.test.ts) · [templatePayload.test.ts](../../src/lib/__tests__/templatePayload.test.ts) · [docxPaginator.test.ts](../../src/lib/paginator/__tests__/docxPaginator.test.ts) | Atomic MultiEdit, block ID reconciliation, Diff, provider config migration & URL validation, search/image policy, truth-preview badge/zoom formatting, pure-text/table template payload & field-diff helpers, and Happy-DOM pagination measurement |
| **Store & concurrency queues** | [useAppStore.characterization.test.ts](../../src/store/__tests__/useAppStore.characterization.test.ts) · [useAppStore.dotx.test.ts](../../src/store/__tests__/useAppStore.dotx.test.ts) · [templateEditLoop.test.ts](../../src/store/__tests__/templateEditLoop.test.ts) · [effectiveStyleAtomic.test.ts](../../src/store/__tests__/effectiveStyleAtomic.test.ts) · [historyLazySyncAndAssets.test.ts](../../src/store/__tests__/historyLazySyncAndAssets.test.ts) · [odRecoveryQueue.test.ts](../../src/store/__tests__/odRecoveryQueue.test.ts) | `.od` open/save loop, `.dotx` NativeShell binding & `shellHash` drift banner, edit-copy reload/diff confirm transaction, new-from-template, snippets, atomic `effectiveStyle`, 800ms history coalescing & lazy serialization, `odAssets` undo retention, and serialized FIFO native recovery queue |
| **UI components & modal stack** | [commonFoundation.test.ts](../../src/components/common/__tests__/commonFoundation.test.ts) · [workbenchComponents.test.tsx](../../src/components/__tests__/workbenchComponents.test.tsx) · [previewAndStyleStudio.test.tsx](../../src/components/__tests__/previewAndStyleStudio.test.tsx) · [templateLoopUi.test.tsx](../../src/components/style-studio/__tests__/templateLoopUi.test.tsx) · [pdfJsSurfaceAndPdfPane.test.tsx](../../src/components/__tests__/pdfJsSurfaceAndPdfPane.test.tsx) · [liveOdDocxPreviewPane.test.tsx](../../src/components/__tests__/liveOdDocxPreviewPane.test.tsx) · [docxPreviewPane.test.tsx](../../src/components/__tests__/docxPreviewPane.test.tsx) | `ModalDialog` nested `Escape` stack, mount-gated shells, outline refresh, Agent panel, preview/Style Studio isolation, template upgrade diff / Save-As-Template / snippet / terminology checks, double-buffered `PdfJsSurface`, and truth/approx DOCX preview panes |
| **Cross-subsystem integration (`node:test`)** | [workspace-sync-paths-and-tree.test.mjs](../../tests/integration/workspace-sync-paths-and-tree.test.mjs) · [workspace-sync-watcher.test.mjs](../../tests/integration/workspace-sync-watcher.test.mjs) · [workspace-sync-scan-coordinator.test.mjs](../../tests/integration/workspace-sync-scan-coordinator.test.mjs) · [workspace-sync-save-and-switch.test.mjs](../../tests/integration/workspace-sync-save-and-switch.test.mjs) · [workspace-sync-recovery-and-autosave-guard.test.mjs](../../tests/integration/workspace-sync-recovery-and-autosave-guard.test.mjs) · [workspace-sync-file-creation.test.mjs](../../tests/integration/workspace-sync-file-creation.test.mjs) · [agent-engine-browser-fetch.test.mjs](../../tests/integration/agent-engine-browser-fetch.test.mjs) · [agent-engine-instance-fencing.test.mjs](../../tests/integration/agent-engine-instance-fencing.test.mjs) · [agent-engine-prompt-fencing.test.mjs](../../tests/integration/agent-engine-prompt-fencing.test.mjs) · [agent-engine-ack-reconcile.test.mjs](../../tests/integration/agent-engine-ack-reconcile.test.mjs) · [agent-engine-config-revision.test.mjs](../../tests/integration/agent-engine-config-revision.test.mjs) · [agent-engine-configure-races.test.mjs](../../tests/integration/agent-engine-configure-races.test.mjs) · [agent-engine-session-lifecycle.test.mjs](../../tests/integration/agent-engine-session-lifecycle.test.mjs) · [agent-engine-session-reconcile.test.mjs](../../tests/integration/agent-engine-session-reconcile.test.mjs) | File watcher state machine, scan coordination, save/switch & creation races, crash-recovery guards, and real frontend `src/lib/agent` + `useAppStore` ↔ Sidecar runtime concurrency tests |
| **Repo scripts (`tests/scripts/`)** | [check-cycles.test.ts](../../tests/scripts/check-cycles.test.ts) · [check-file-size.test.ts](../../tests/scripts/check-file-size.test.ts) · [verify-docs.test.ts](../../tests/scripts/verify-docs.test.ts) · [compareWord.test.ts](../../tests/scripts/compareWord.test.ts) · [wordPdf.test.ts](../../tests/scripts/wordPdf.test.ts) | DAG, file-size and documentation gates, Word input integrity and stable-reference checks, PDF geometry and lossless pixel differences |

The [agent engine harness](../../tests/integration/helpers/agentEngineHarness.mjs) emits one test double per Tauri function name. TypeScript overload signatures share that binding, and explicit Sidecar and workspace mocks take precedence.

The [structured writing integration](../../tests/integration/writing-actions.test.mjs) drives the real Pi runtime through an injected offline stream, the frontend registry and the Store. It uses an in-memory file bridge for save and reopen. For desktop acceptance, exercise the same action batch with a loopback test provider, inspect the proposed changes, test rejection and undo, then reopen the saved document and check the Word export. Use synthetic data and a temporary provider configuration.

### 3.3 Pi Agent Sidecar Tests (`agent-sidecar/test/`)

Built on Node's native `node:test` + `node:assert/strict` (zero external test runner dependencies and strictly isolated from frontend `src/`), executed via glob discovery by `npm run test:sidecar`:
- **Unit suites (`unit/`):** [protocol.test.mjs](../../agent-sidecar/test/unit/protocol.test.mjs), [runtime.test.mjs](../../agent-sidecar/test/unit/runtime.test.mjs), and [transport.test.mjs](../../agent-sidecar/test/unit/transport.test.mjs).
- **Integration suites (`integration/`):**
  - Credential store locking & atomic persistence: [credential-store-locking.test.mjs](../../agent-sidecar/test/integration/credential-store-locking.test.mjs), [credential-store-lock-safety.test.mjs](../../agent-sidecar/test/integration/credential-store-lock-safety.test.mjs), [credential-store-atomic-replace.test.mjs](../../agent-sidecar/test/integration/credential-store-atomic-replace.test.mjs), and [credential-store-validation-and-auth.test.mjs](../../agent-sidecar/test/integration/credential-store-validation-and-auth.test.mjs).
  - Channel routing & isolation: [auth-channels-catalog.test.mjs](../../agent-sidecar/test/integration/auth-channels-catalog.test.mjs), [auth-channels-routing.test.mjs](../../agent-sidecar/test/integration/auth-channels-routing.test.mjs), and [auth-channels-compaction-binding.test.mjs](../../agent-sidecar/test/integration/auth-channels-compaction-binding.test.mjs).
  - Tools & compaction: [tools-and-compaction.test.mjs](../../agent-sidecar/test/integration/tools-and-compaction.test.mjs).
- **Shared Sidecar test helpers (`helpers/`):** [credentialStoreHelper.mjs](../../agent-sidecar/test/helpers/credentialStoreHelper.mjs), [authChannelsHelper.mjs](../../agent-sidecar/test/helpers/authChannelsHelper.mjs), and [rpcSmokeHarness.mjs](../../agent-sidecar/test/helpers/rpcSmokeHarness.mjs).
- **End-to-end process smoke (`smoke/`):** [rpc-smoke.mjs](../../agent-sidecar/test/smoke/rpc-smoke.mjs) spawns `dist/server.js` as a real child process via [rpcSmokeHarness.mjs](../../agent-sidecar/test/helpers/rpcSmokeHarness.mjs) and exercises JSONL RPC handshake, configuration, tool callback round-trips, and clean shutdown.

### 3.4 Rust Cargo Tests (`src-tauri/`)

[Numbered heading tests](../../src-tauri/src/docx_compiler/tests/numbered_heading_tests.rs) exercise inheritance across three native list levels, role spacing, suppression, and positive and zero indent edits. [Studio save tests](../../src-tauri/src/commands/template_studio_tests.rs) reopen the package after an explicit reset and after later changes. Check label positions and text baselines in Microsoft Word during desktop acceptance. [Layout transition tests](../../src/store/__tests__/headingLayoutTransitions.test.ts) cover stale references during profile and history changes. In the desktop, create two variants, apply each to one occurrence, reopen the document without its source and check both the affected and unmodified headings.

[Prefix contents tests](../../src-tauri/src/docx_compiler/tests/prefix_toc_tests.rs) check live targets, retained section geometry and field emission. [Studio review tests](../../src/components/style-studio/__tests__/studioTocReview.test.tsx) exercise explicit selection and reference guards. On Windows, reopen the audited package without the exemplar, change a heading and add a page break. Check every generated link against its bookmark and printed page in Word. Record the full-page pixel comparison separately, including changes caused by stale original entries.

- **Black-box integration & cross-language Golden suites (`src-tauri/tests/`):**
  - [ipc_contract.rs](../../src-tauri/tests/ipc_contract.rs) (G1: 11 `fixtures/ipc/*.json` zero-`null` wire contracts, with target-specific builders in [common/ipc_builders.rs](../../src-tauri/tests/common/ipc_builders.rs))
  - [docx_compiler_golden.rs](../../src-tauri/tests/docx_compiler_golden.rs) (G2: 13 blocks + multi-section + tables + embedded images verifying `w:body` emission order)
  - [docx_inspector_golden.rs](../../src-tauri/tests/docx_inspector_golden.rs) (G3: deterministic role clustering and mapping import, with target-specific builders in [common/docx_inspector_builders.rs](../../src-tauri/tests/common/docx_inspector_builders.rs))
  - [docx_patcher_golden.rs](../../src-tauri/tests/docx_patcher_golden.rs) (G4: AST Track Changes redline export across lists, tables, and mixed blocks)
  - [odxml_fixtures.rs](../../src-tauri/tests/odxml_fixtures.rs) (16 profile-less shared ODXML fixtures)
  - [numbering_fixtures_contract.rs](../../src-tauri/tests/numbering_fixtures_contract.rs) (5 shared `fixtures/numbering/*.json` heading numbering fixtures)
- **Co-located unit suites:** Flat `tests.rs` / `*_tests.rs` modules (`style_store/tests.rs`, `workspace/watcher_tests.rs`, `pi_sidecar/tests.rs`, `common/fs_io_tests.rs` via `use super::*`) and `tests/{mod.rs, helpers.rs, *_tests.rs}` submodule directories (`docx_inspector/tests/`, `docx_compiler/tests/`, `od_format/tests/`, `docx_patcher/tests/`, `render_service/tests/`, `pdf_exporter/tests/` via `use super::super::*`), each anchored by `#[cfg(test)] mod tests;` in its host module to preserve private access without widening `pub(crate)` visibility.

---

The direct-authoring regression suites exercise ordinary source conversion, archive reachability and stale disk revisions. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib authoring`, then repeat with `ordinary_tests` and `revision_tests`. Use the IPC Golden tests for archive and recovery tokens. When changing the package split, open both the master and the derived writing document with a pre-split reader. The reader must reject the master and open the document with its writing snapshot intact.

For protected writing, exercise the same visible text on both sides of a fixed boundary. Confirm a mixed edit, paste, batch replacement and stale review fail atomically, including selection and history. Check the two legal insertion points, allowed field values, save, reopen, recovery and export. Replace a reviewed test file externally and confirm the replacement survives an attempted save. A reader predating this capability must reject the protected file and accept the ordinary control. Keep both fixtures in a disposable acceptance workspace.

For repeated rows, include the [rule and budget tests](../../src/lib/__tests__/repeatRows.test.ts) alongside the fixed form suites below. Choose a pattern with linked inputs and duplicate labels. Add several rows in a detached copy before a merged summary and before two successive totals. Verify empty values, independent row IDs, editing, undo and redo, save and reopen. Compare header repetition, widths, merges, alignment, fixed labels and totals in Word. Reject a crossing vertical merge, stale target, unsupported key and arbitrary source or Agent substitution. A pinned recovery draft may revise body text only while preserving the saved row instances.

For fixed form cells, run the [selection tests](../../src/components/style-studio/__tests__/directCellPermissions.test.tsx), [writer tests](../../src/components/__tests__/protectedEditing.test.tsx) and [writing policy contracts](../../tests/contracts/writingPolicy.test.ts). Exercise an empty merge and a cell with a blank interior paragraph. Reject a continuation, an ambiguous border and a multi-cell paste. Compare long values after undo, reopen and independent Word export. Check the original header, label runs, empty paragraphs and grid alongside both proofs. Mixed Agent edits must leave the full document and history untouched.

When changing Word page targeting, compare the same generation of Word story ranges and PDF drawing operations. Exercise both directions at fit, 75% and 100% zoom. Use independent colored glyph and cell-fill controls on both layouts, including edge points. Record correct, wrong and unresolved separately. A click on a reference must never authorize an edit. Repeat after switching views, repagination and page replacement.

For direct range selection, record both endpoints and every included logical member independently of timing. Use real desktop pointer capture and edge scrolling across adjacent sheets, including reverse drags, split and empty paragraphs, repeated text and a table spanning several pages. Check that a missing continuation or a changed middle page refuses the range. Verify Shift-click, Escape, nonprinting marks and unchanged draft history. Measure active input processing and elapsed automatic scrolling separately. Exercise the original in inspection mode and verify editable targets against a supported master.

For fixed ranges, confirm a multi-page cover and a closing selection in a direct master. Inspect the complete list, blank paragraphs, page breaks, table, floating anchor, lock indicators and the remaining writable middle. Test cancellation, resize, release, undo, redo and an explicit whole-object adjustment. Reopen and create a detached document, exercise writer and Agent checks on both edges and edit the middle enough to cause reflow. Check the printed geometry again.

For [inline fields](../specs/OD_FORMAT_AND_ODXML.md#17-inline-writing-fields), link two different proof spans across a cover and create an independent body insertion with the same label. Check origin cells, duplicate names, locate across page windows, rename, unbind, deletion confirmation, scope cancellation and single-step undo. Reopen the master and create a document. Verify that proof-only text is absent from the document and nested template parts. Check blank, short and long values in Word, inspect adjacent text, reopen after a file switch and reject protected edits from both the UI and Agent. Exercise a prior fixed-only reader against both new capability lists and an unchanged fixed-only control. The native `inline_tests` and `field_guard_tests` suites complement the frontend writing contracts and editor tests.

For a direct edit, reject damaged PNG and JPEG payloads and images over 16,777,216 pixels before saving. Exercise repeated text, IME composition, explicit caret placement after an ambiguous space, centered pictures and table origins. Cancel input, confirm one edit and reflow earlier material. Check that the previous output is rejected and remap the same logical item. Verify undo, redo, reset, guarded close and the saved library revision after reopening. Compare the printed result in Word, including preserved formatting and assets, and confirm the original document and its history remained unchanged.

## 4. Desktop Functional & Visual Acceptance (`npm run tauri dev`)

Automated unit/contract tests (`npm run verify`) do not replace live WebView2 + Windows COM rendering checks. Desktop acceptance follows a **three-tier cadence** and preserves local visual evidence under `.agent-acceptance/`.

### 4.1 Tiered Desktop Acceptance Protocol & `.agent-acceptance/` Artifacts

| Tier | Trigger Scope | Mandatory Checks | Output & Record |
| :--- | :--- | :--- | :--- |
| **Tier 0** | Pure backend, `[refactor]`, `[spike]`, `[docs]`, `[chore]`, or `[test]` subtasks with no visible UI/IPC UX changes | Full `npm run verify` only (no desktop UI launch required) | Record gate output in the task log |
| **Tier 1** | `[feat]` or `[fix]` subtasks modifying visible React UI, preview pipelines, or end-to-end UI↔IPC flows | `npm run verify` + targeted live `npm run tauri dev` WebView2 CDP journey covering the modified UI/IPC path (lossless PNGs, screencast frames for transitions, zero console/page/IPC errors) | Save evidence under `.agent-acceptance/<YYYY-MM-DD>-<TASK-ID>/`; summarize text verdict in `.agent-tasks/` task log before marking `DONE` |
| **Tier 2** | **Epic completion gate** (required before `git mv` archival to `.agent-tasks/archive/`) | Full `npm run verify` + end-to-end live desktop functional walkthrough, continuous `.webm` screencast (or frame sequence for dynamic flicker/loading audits), lossless PNG static checks, and relevant [12-step core smoke journeys](#42-12-step-desktop-core-smoke-checklist-npm-run-tauri-dev) + `.docx` Word truth check | Save full evidence bundle under `.agent-acceptance/<YYYY-MM-DD>-<EPIC-ID>/`; cite text verdict in `T0Y`/handoff notes and present highlight screenshots to the user before archiving |

For direct style capture, exercise all four heading levels, a paragraph with mixed runs, a caption and a standalone picture. Verify cancellation, a rejected choice, undo, reassignment, saved master reopening and a detached Word export. Compare generated numbers, paragraph measurements, local exceptions and the destination picture's bytes and extent. The Rust test `capture_master_has_distinct_local_exceptions_and_independent_destinations` optionally writes a synthetic master when `ONEDOC_STYLE_MASTER_FIXTURES` points at a fresh absolute `.agent-acceptance/<run>/workspace` directory. It refuses to replace an existing file.

#### Artifact Storage & Isolation Rules
- **Directory layout (gitignored):** Every Tier 1/Tier 2 run writes strictly inside `.agent-acceptance/<YYYY-MM-DD>-<ID>/`:
  - `report.md`: Structured pass/fail checklist, measured render latencies, OOXML/Word validation checks, and exact console/network error counts.
  - `screenshots/*.png`: Lossless PNG captures for static inspection of typography, headers/footers, logos, badges, modals, and search highlights.
  - `screencast/` & `*.webm`: WebView2 CDP `Page.startScreencast` frame sequence and stitched `.webm` walkthrough verifying smooth double-buffered swaps without blank white flashes or layout jumps.
  - `console.log` & `workspace/`: Captured browser/asset/IPC error logs and disposable acceptance fixtures (`.od`, `.docx`, `.pdf`, `.dotx`).
- **Git & scanner isolation:** `.agent-acceptance/` is listed in [.gitignore](../../.gitignore), skipped by `SKIP_WALK_DIRS` in [scripts/verify-docs.mjs](../../scripts/verify-docs.mjs), and automatically ignored by OneDoc's dot-prefix workspace scanner (`src-tauri/src/workspace/rules.rs`). Public docs (`AGENTS.md`, `README.md`, `docs/**`) MUST reference `.agent-acceptance/` only inside inline code spans (`INV-4`), and `.agent-tasks/` logs record text-only summaries (never copying raw binaries into Git).

#### Windows WebView2 CDP Execution & Safety Rules
1. **Launch with CDP enabled:** Verify ports `1420` and `9229` are unused, then run `npm run tauri dev` with `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9229"`. Drive the WebView target (`http://localhost:1420`) using Node 24 built-in `fetch` and `WebSocket` (`Page.startScreencast`, `Page.captureScreenshot`, `Runtime`, `Console`, `Network`).
2. **Native dialog & workspace isolation:** Pre-seed a disposable `workspace/` folder and switch `onedoc.lastWorkspace.v1` temporarily (restoring the user's original value afterwards) so workspace/file-tree flows bypass blocking OS pickers; for `.dotx` import verification when a Win32 file dialog would block CDP, invoke `import_dotx_template` over live Tauri IPC inside the WebView and clean up temporary templates via `delete_dotx_template` before exit.
3. **Host Office process safety:** Acceptance runs MUST NEVER kill, close, or mutate pre-existing user `WINWORD.EXE` or `wps.exe` processes/documents. For a Word COM PDF export, verify the returned engine, reopen the PDF and check that its Word process exits. After closing the test OneDoc window, confirm zero orphaned `onedoc.exe` or newly spawned `WINWORD.EXE` processes remain.

### 4.2 12-Step Desktop Core Smoke Checklist (`npm run tauri dev`)

Before archiving a milestone affecting core architecture, IPC, editor canvas, styles, or Agent flows, verify all **12 core journeys** on Windows under `npm run tauri dev`:

1. **Workspace & `.od` open:** Generate/open a sample workspace and an `.od` file; confirm no spurious template-upgrade banner and no error Toast.
2. **Four-mode view switching without flicker:** Cycle between semantic edit (`preview`, `"编辑"`), truth PDF / live Word preview (`docx_preview`, `"页面"`), split (`split`), and XML source (`source`), confirming smooth double-buffered `PdfJsSurface` rendering without blank flashes and clean fallback to `"近似预览"` when no truth engine is available.
3. **Edit, save & reopen stability:** Perform inline paragraph/heading edits and source edits, save (`Ctrl+S`), switch away, and reopen to confirm intact content, embedded `template.dotx` preservation, clean initial state, and deterministic bytes.
4. **Template switching & document overrides:** Switch built-in presets or `.dotx` templates and tweak local overrides; confirm outline numbering prefixes, paper typography, `docGrid`/headers, and titlebar style badge update synchronously.
5. **Template Studio sandbox and numbering migration.** At wide and narrow desktop sizes, open a short Word letter with a blank paragraph while a writing document is active. Check for one Word page with navigation and properties collapsed, a name and a working save action. Rename, undo, redo, preview, inspect the original and return. Confirm the draft survives. Exercise a failed print and a failed save, retry and switch while a reply is pending. Cancel reset and close with the keyboard. Check focus and confirm the writing document and its history are unchanged. Save without assigning a range. Move the source away, reopen the template, save an update, create two documents and edit one. Check that ordinary content survives, the other file is unchanged, and both embed only a writing snapshot. Reopen a legacy template with an explicit range and verify that its fixed and editable content retain their roles. Open the separate legacy range editor with a Word reference. Check that a new reference starts without an assigned range. Inspect a paragraph and an individual run. Pick a comparison role and check that the history and template preview remain unchanged. Select an explicit range and inspect its inclusive endpoints. Cancel a PDF boundary drag and verify that the right preview stays put. Mark a field and move a boundary past it. Confirm the affected key, then undo once and verify both the range and the mark. Reset, then undo. Verify that the source and current document history are unchanged. In active-document mode, check numbering migration, cancellation, apply and the double-numbering prompt.
6. **External style extraction and stacked dialogs.** Check that ordinary Word conversion still offers `StyleRoleMappingModal`. In Template Studio, switch templates with a dirty draft, cancel with `Escape`, and check that only the top confirmation closes. Reopen a saved template and verify its fields and mappings.
7. **External `.docx` read-only viewer & multi-app external open:** Open an external `.docx` in truth PDF mode (`fields: "none"`), test selectable render engines (`Word`/`WPS`/`LibreOffice`) and `"近似"` `docx-preview` toggle, verify multi-app external launch (`open_local_file`), and confirm style extraction and `.od` conversion produce a new `.od` document while keeping the source `.docx` strictly read-only.
8. **Multi-engine export & print:** Test `.docx` export (verified in Word/WPS), Track Changes redline `.docx` export, `.pdf` export (including an `.od` containing embedded images), and browser print preview (`@media print`).
9. **External `.pdf` preview & import to `.od`:** Open a workspace `.pdf` in `PdfJsSurface` (`PdfPreviewPane`), verify formatted rendering, `PDFFindController` search highlights, zoom, text extraction, and conversion into an editable `.od` file.
10. **Agent `.od` batch edits & Diff review:** Run an Agent task invoking `od_edit` (including document text containing the literal word `"error"` to verify boolean `isError` accuracy), then accept/reject individual or all hunks on the canvas.
11. **Three-channel settings & session management:** Open `SettingsModal` to inspect OAuth / API Key / Custom Endpoint status, env-var detection, and connection tests; verify session switching and `compact` inside the Agent panel.
12. **Live external filesystem sync:** Create or delete files inside the workspace from Windows Explorer (including deleting the currently open file) and confirm live file-tree updates plus the read-only external-deletion banner when appropriate.

---

## 5. Local Troubleshooting Quick Reference

- **Sidecar fails to start because `dist/server.js` is missing:** Run `npm --prefix agent-sidecar install` followed by `npm run build:sidecar` so `agent-sidecar/dist/server.js` exists.
- **Rust `cargo clippy` formatting or lint failure:** Run `cargo fmt --manifest-path src-tauri/Cargo.toml` and clear every warning reported by `npm run check:rust`.
- **`npm run check:docs` reports `AUTO-GEN` drift:** Verify source and spec prose agree, run `node scripts/verify-docs.mjs --write` to update managed blocks, and re-run `npm run check:docs` read-only.
- **PowerShell 5.1 quoting issues with inline Node scripts:** Write multi-line scripts to a scratch ESM file or pipe via standard input to `node --input-type=module` rather than passing nested double quotes inline.

### Static drawing verification

Exercise the standalone reader with generated geometry, clipped labels, malformed records and budget boundaries. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib artwork` and `npx vitest run src/lib/artwork src/components/preview/__tests__/paragraphArtwork.test.tsx`. On the desktop, select a local display in an empty paragraph, resize it, reopen the saved document and verify Word placement after repagination. Check the package for a new internal image relationship and absence of object payloads. A size marker in the approximate view cannot verify native output.

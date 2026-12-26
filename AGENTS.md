# OneDoc Engineering Charter & AI Agent Guide

> This document is the **sole engineering charter** for AI Agents and human contributors working in the OneDoc repository (there is no separate `CONTRIBUTING.md`). All engineering documentation is authored in English; only [README.zh-CN.md](./README.zh-CN.md) is maintained in Chinese. For detailed schemas, protocols, guides, and architectural rationale, navigate from [docs/INDEX.md](./docs/INDEX.md) to `docs/architecture/`, `docs/specs/`, `docs/guides/`, and `docs/adr/` rather than duplicating details here.

---

## Core Engineering Invariants

### Pure-Rust Backend with Zero C/C++ Build Dependencies ([ADR-0002](./docs/adr/0002-tauri-v2-pure-rust-zero-c-deps.md))
- Windows hosts target a minimal MSVC linker toolchain; `src-tauri/` **MUST NOT** introduce crates requiring C, C++, or CMake native compilation (e.g., `rusqlite`, `ring`, `aws-lc-rs`, `openssl-sys`).
- Use pure-Rust crates exclusively: `zip` (`default-features = false, features = ["deflate"]`), `quick-xml`, `lopdf`, `notify`, `walkdir`, `tokio`, `base64`, `uuid`, and `common::crypto` (in-house pure-Rust FIPS 180-4 SHA-256).

### Reject Defensive Fallbacks; Fail Fast at Compile Time
- **Validate strictly at trust boundaries; fail fast internally**: Untrusted inputs (ZIP archives, XML, disk files, IPC payloads) MUST be rejected explicitly at parse boundaries. Internal domain logic **MUST NOT** swallow errors silently, hide bugs behind redundant `|| fallback` chains, delete files blindly by path, or retain dual `null`/`undefined` compatibility shims.
- **Exhaustive Rust `DocBlock` matching**: Any `match` on `DocBlock` **MUST NOT** use a wildcard `_ =>` arm, ensuring new block variants fail compilation until every downstream handler is updated.
- **Exhaustive TypeScript `DocBlock` switching**: Any `switch` on `block.type` MUST terminate with fail-fast `assertNever(x: never): never` ([src/lib/assertNever.ts](./src/lib/assertNever.ts)), throwing immediately with no silent runtime fallback.
- **Compile-time lock on Agent tools**: All 13 tool contracts live in [agent-sidecar/src/protocol/toolSchemas.ts](./agent-sidecar/src/protocol/toolSchemas.ts) (`ONEDOC_TOOL_DEFINITIONS as const`, shared via `@onedoc/agent-protocol`), and the frontend registry [toolRegistry.ts](./src/lib/agent/toolRegistry.ts) enforces `Record<OneDocToolName, ToolExecutor>`.

### Zero Dead Code & No Permanent Transitional Shims
- Unreferenced legacy IPC commands, `llm_proxy.rs` (including `reqwest`), dead dependencies such as `marked`, and transitional re-export shims are forbidden. [IPC contract tests](./tests/contracts/ipcContract.golden.test.ts) enforce exact parity between Rust `generate_handler!` and TypeScript `invoke()` calls in `src/lib/tauri/*.ts`.
- If a refactor temporarily introduces a re-export facade, it MUST be removed within the same milestone; permanent shims are strictly prohibited.

### Core Architectural Guarantees
- **Isomorphic Native Heading Numbering ([ADR-0004](./docs/adr/0004-isomorphic-deterministic-heading-numbering.md))**: Rust [src-tauri/src/numbering/](./src-tauri/src/numbering/mod.rs) (L1) and TypeScript [src/lib/numbering/](./src/lib/numbering/index.ts) share identical state-machine semantics verified by 5 shared fixtures in `src-tauri/tests/fixtures/numbering/*.json`; no pre-compile frontend injection exists.
- **Zero-`null` IPC & `.od` Embedded Asset Export ([ADR-0007](./docs/adr/0007-od-zip-container-and-odxml.md), [ADR-0009](./docs/adr/0009-lossless-docx-patcher-and-redline.md))**: All cross-boundary IPC DTO `Option<T>` fields use `#[serde(skip_serializing_if = "Option::is_none")]` (verified by 11 zero-`null` fixtures); `export_docx`, `export_pdf`, and `export_docx_redline` all accept `od_path: Option<String>` to resolve `.od` embedded `assets/*`.
- **Native Rust Crash Recovery & History/Asset Lifecycle ([ADR-0007](./docs/adr/0007-od-zip-container-and-odxml.md))**: [recovery.rs](./src-tauri/src/recovery.rs) and [odRecoveryStorage.ts](./src/store/services/odRecoveryStorage.ts) persist drafts atomically under `<app_data_dir>/recovery/` via a serialized FIFO native IPC queue with zero `localStorage` draft fallback; [historyManager.ts](./src/store/services/historyManager.ts) (800ms coalescing + lazy representation sync) and [assetManager.ts](./src/store/services/assetManager.ts) manage undo snapshots and `odAssets` lifetimes.
- **English-Only Engineering Documentation & Local Windows Gates ([ADR-0010](./docs/adr/0010-security-boundaries-and-image-policy.md))**: All documentation except [README.zh-CN.md](./README.zh-CN.md) MUST be written in English (domain CJK literals MUST sit inside inline code spans); do **NOT** add `.github/workflows/` CI files—local Windows `npm run verify` and the 12-step desktop smoke checklist are the authoritative release gates.

### PR Discipline, `git mv` History Preservation & Module Sizing
- **Single-type PRs (never mix concerns)**:
  - `[refactor]`: Pure structural moves/splits with zero behavior or threading-model changes and zero edits to existing assertions or Golden fixture contents (only import paths and test file locations may move).
  - `[fix]` / `[perf]` / `[feat]`: Focused small PRs that **MUST** include targeted automated tests verifying the intended change.
  - `[docs]` / `[chore]` / `[test]`: Isolated from production business-logic changes.
- **Adaptive batched commits for ad-hoc working-tree changes**: When committing accumulated or multi-concern working-tree changes directly (outside a single-purpose task branch), automatically group changes into coherent, logically ordered commits by concern and change type (`[feat]` / `[fix]` / `[refactor]` / `[perf]` / `[docs]` / `[chore]`) without waiting for per-batch instructions:
  - Keep a single cohesive change in one commit; split multi-concern diffs into 2–4 clean commits along natural domain/dependency boundaries (e.g., backend/IPC foundation before frontend UI, or independent features separated from removals/refactors and standalone charter/doc updates) so each commit remains bisectable.
  - Pair tightly coupled contract changes with their tests and required SSOT/`AUTO-GEN` doc updates (IPC command counts, Agent tool schemas, `localStorage` keys) so intermediate commits do not break verification contracts; isolate pure standalone charter/documentation changes in their own `chore(docs)` or `[docs]` commit.
  - Split shared files cleanly by concern rather than bundling unrelated changes together, run `npm run verify` on the final clean tree, and confirm fast-forward ancestry (`git fetch origin && git merge-base --is-ancestor origin/main main`) before pushing `main`.
- **Two-step `git mv` for large file splits**: When splitting files >1,000 lines, commit a pure `git mv` into the primary core submodule first, then extract remaining slices in follow-up commits so `git log --follow` remains intact.
- **Module size & hotspot coordination**: Target **150–480 lines** for business modules and React components; avoid over-fragmenting into <80-line micro-files; leave cohesive modules ≤620 lines intact; preserve cohesive data tables (style presets and tool schemas) whole. All `.ts`/`.tsx`/`.mts`/`.cts`/`.js`/`.jsx`/`.mjs`/`.cjs`/`.rs`/`.css` files (excluding build/vendor directories and `src-tauri/tests/fixtures`) are capped at **800 physical lines** by `npm run check:file-size` ([scripts/check-file-size.mjs](./scripts/check-file-size.mjs)); `ALLOWLIST` permits only explicit `declarative-data-table` exemptions with `maxLines` and `reason` (never business logic or test files; stale `<= 800`-line entries fail automatically; currently only `src/presets/stylePresets.ts` at `<= 900` lines). Serialize changes touching shared hotspot files (`package.json`, `vitest.config.ts`, `src-tauri/src/lib.rs`, `src/store/useAppStore.ts`, `agent-sidecar/src/protocol/*`).
- **Co-located Rust unit tests**: Place inline `#[test]` suites in sibling `tests.rs` (`#[cfg(test)] mod tests;`) using `use super::*` rather than widening visibility to `pub(crate)`. Reserve `src-tauri/tests/` for black-box integration and cross-language Golden suites.

### Test Directory Layout & Isolation Constraints
- **Four-zone canonical test taxonomy** (detailed in [DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md)):
  - `src/**/__tests__/*.test.ts(x)`: Co-located frontend unit and React component tests (Vitest). `src/lib/__tests__/` is reserved exclusively for top-level `src/lib/*.ts` single-file modules; subsystem tests belong in `src/lib/<subsystem>/__tests__/`. Forbidden inside `src/`: `.spec.*` extensions, `.golden.test.*` suites, `src/types/__tests__/`, loose test files outside `__tests__/`, and transient `wave*`/`pr*` milestone filenames.
  - `tests/{setup,contracts,integration,scripts}/`: Repository-level suites with zero loose files at `tests/` root (`setup/` non-test helpers & fixture I/O; `contracts/` Vitest cross-boundary/Golden contracts type-checked by `tsconfig.json`; `integration/` cross-subsystem `node:test` suites matching `**/*.test.mjs`; `scripts/` repo script Vitest suites).
  - `agent-sidecar/test/{unit,integration,smoke}/`: Pure Sidecar tests only (`unit/**/*.test.mjs`, `integration/**/*.test.mjs` via glob discovery, plus `smoke/rpc-smoke.mjs`), with zero loose files at `agent-sidecar/test/` root. Sidecar tests **MUST NOT** import frontend `src/` or `esbuild`.
  - `src-tauri/`: Co-located `tests.rs` / `*_tests.rs` (or inline `#[cfg(test)]`) inside `src-tauri/src/`, and black-box Golden integration suites + `fixtures/{ipc,numbering,odxml}/` inside `src-tauri/tests/`.
- **Automated layout guard**: [tests/contracts/testLayout.test.ts](./tests/contracts/testLayout.test.ts) mechanically verifies placement, naming, Sidecar isolation, and runner/`tsconfig.json` parity on every `npm run test:fe` and `npm run verify` run.

### Cross-Boundary Red Lines, LF Line Endings & Known Limitations
- **Untouchable cross-boundary invariants**: Never alter `compute_style_hash` (Canonical JSON + SHA-256), `.od` ZIP security limits and the 16 profile-less ODXML Golden fixtures, `docx_compiler` `w:body` element emission order consumed by `docx_patcher::export_docx_redline`, or bidirectional equality between Rust `generate_handler!` and TypeScript `invoke()` command names.
- **Windows LF line endings**: [.gitattributes](./.gitattributes) enforces `LF` across all source and documentation files (only `*.bat` / `*.cmd` use `CRLF`). All created or edited scripts and Markdown files MUST use UTF-8 without BOM and `LF` endings. Configure `git config blame.ignoreRevsFile .git-blame-ignore-revs` locally.
- **Out-of-scope Known Limitations (do not modify opportunistically; see [ADR-0010](./docs/adr/0010-security-boundaries-and-image-policy.md) & [OVERVIEW.md](./docs/architecture/OVERVIEW.md))**: `src-tauri/tauri.conf.json` sets `"csp": null`; `read_text_file` / `write_text_file` / `read_file_base64` accept arbitrary absolute paths; the Sidecar requires host `node` at runtime and is not yet bundled into the desktop installer.

---

## Acyclic Dependency Graph & Cross-Boundary Contracts

### Rust 5-Layer DAG (`src-tauri/src/`, 18 `pub mod`s, [lib.rs](./src-tauri/src/lib.rs))
- **Strict downward layers**: `L4 (lib / commands)` → `L3 (workspace / pdf_exporter / render_service)` → `L2 (docx_* / od_format)` → `L1 (ooxml / style_store / template_pkg / numbering / recovery / font_checker / pdf_reader / pi_sidecar)` → `L0 (models / common)`.
- **Forbidden edges**: No `od_format ↔ docx_compiler` dependency; outside `lib.rs`, `commands/*`, and event emitters (`workspace::watcher` / `pi_sidecar`), document core modules and `style_store` MUST have zero `tauri` dependency.
- **Intra-layer allowlist**: Production allows only `docx_patcher::redline → docx_compiler` and `common → models`; `#[cfg(test)]` allows only same-layer `docx_inspector`/`docx_patcher → docx_compiler`. Lower-layer tests MUST NOT depend upward.

### Frontend 6-Layer DAG (`src/` & `agent-sidecar/`, enforced by `npm run check:cycles` — 0 cycles / 0 violations)
- **Strict downward layers**: `UI (App / components / hooks)` → `Agent (lib/agent)` → `Store (store/*, 7 Slices + Services)` → `Tauri API (lib/tauri)` → `PureLib (lib/* pure algorithms)` → `Types (types/*)`; `agent-sidecar/src/protocol` (`@onedoc/agent-protocol`) is consumed unidirectionally by both Sidecar and frontend.
- **Forbidden edges**: `src/store/` MUST NOT import `src/lib/agent/` or `src/components/` (decoupled via `storeEvents`); pure algorithms MUST NOT depend on Store, IPC, or `localStorage` (only `paginator/` may access DOM); `components/common/` MUST have zero business or Store imports; cross-feature imports are forbidden except for `canvas/` assembling the documented `preview/` and `docx/` entrypoints and the shared `pdf/PdfJsSurface` viewer used by `canvas/`, `docx/` and `style-studio/`; presentational components MUST NOT call `useAppStore.setState` or write-to-disk IPC directly.

### Cross-Boundary Contract Enforcement Matrix

| Contract Domain | Single Source of Truth (SSOT) | Automated Enforcement Gate |
| :--- | :--- | :--- |
| **Agent RPC & 13 Tools** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · [AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) · `agent-sidecar/src/protocol/` | `ONEDOC_TOOL_DEFINITIONS as const` + `Record<OneDocToolName, ToolExecutor>` + `verify-docs` `INV-2` |
| **ODXML & 13 `DocBlock`s** | [OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) + `src-tauri/tests/fixtures/odxml/` | 16 profile-less cross-language fixtures + Rust exhaustive `match` + TS `assertNever` + `verify-docs` `INV-3` |
| **Tauri Commands & IPC DTOs** | [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) + `src-tauri/tests/fixtures/ipc/*.json` | 11 zero-`null` G1 fixtures + Rust `generate_handler!` == TS `invoke()` + `verify-docs` `INV-1` |
| **Style Fingerprints & RFC 6901 Overrides** | [STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) + `style_store/` / `src/lib/style/` | Shared FIPS 180-4 SHA-256 / Canonical JSON vectors & override validation tests |
| **Multi-Level Heading Numbering** | `src-tauri/src/numbering/` + `src/lib/numbering/` | `src-tauri/tests/fixtures/numbering/*.json` (5 shared fixtures) |
| **Test Directory Layout & Isolation** | [DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md) | [tests/contracts/testLayout.test.ts](./tests/contracts/testLayout.test.ts) (4-zone taxonomy, naming & Sidecar isolation) |

### Shared Hotspot File Coordination
- `package.json` / `vitest.config.ts`: Merge changes serially; never modify scripts or dependencies concurrently across branches.
- `src-tauri/src/lib.rs` (thin launcher): Edit only when adding/removing top-level `pub mod` declarations or registering `commands/*` handlers using full module paths.
- `src/store/useAppStore.ts` (59-line slice composition shell): Keep as a thin composition entrypoint; place domain logic inside `src/store/slices/*` and `src/store/services/*`.
- `agent-sidecar/src/protocol/*` (`@onedoc/agent-protocol`): Shared between Sidecar and frontend; any edit MUST pass frontend `tsc`, Sidecar `tsc`, and `vite build`.

---

## Local Verification Gates (Windows Authoritative)

During implementation, use `npm run verify:changed` for each iteration. Inspect the plan for missing dynamic or cross-language dependencies and add coverage for changed behavior. Follow the [selection and reuse rules](./docs/guides/DEVELOPMENT_AND_TESTING.md#21-selecting-tests-during-development). Targeted results and dry runs cannot satisfy full verification or desktop acceptance.

```powershell
# Development checks, including branch commits and local edits
npm run verify:changed -- --dry-run                      # Preview the selected commands
npm run verify:changed                                   # Run affected checks, expanding for shared or unknown inputs

# Authoritative full-stack gate (defined in root package.json)
npm run verify                                           # Full stack: verify:fe + test:rust + check:rust + check:docs
npm run verify -- --reuse                                # Recheck a verified clean commit after fast-forward, full run on miss
npm run verify:fe                                        # Type-check both projects, build Sidecar once, run Vitest, Node, RPC, DAG, size and Vite checks

# Targeted gates
npm run typecheck                                        # Frontend tsc + Sidecar tsc type checks
npm run test:fe                                          # Vitest suite (src/**/__tests__/, tests/contracts/, tests/scripts/)
npm run test:sidecar                                     # Sidecar build + pure Sidecar unit/integration suites + RPC smoke
npm run test:integration                                 # Sidecar build + cross-subsystem Node integration suites (tests/integration/)
npm run test:rust                                        # cargo test (unit tests + G1-G4, ODXML, numbering fixtures)
npm run check:rust                                       # cargo fmt --check + cargo clippy --all-targets -- -D warnings (zero warnings)
npm run check:cycles                                     # Frontend acyclic DAG check (0 cycles / 0 violations)
npm run check:file-size                                  # Repo-wide 800-physical-line hard cap + anti-rot allowlist gate
npm run check:docs                                       # node scripts/verify-docs.mjs (INV-1..8; --write syncs AUTO-GEN blocks)
```

Run a fresh `npm run verify` on the final clean commit. When repeating the gate on the same commit, including after a fast-forward, use `npm run verify -- --reuse`. It always rechecks the branch-sensitive documentation rules and runs the entire gate if the local result is ineligible. Preserve all clean-tree, fetch, ancestry and review checks.

> Milestone merges and Epic archival require a fresh clean `npm run verify` run plus completion of the **Tiered Desktop Functional & Visual Acceptance Protocol** ([DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md): **Tier 0** pure backend/refactor/spike -> `npm run verify`; **Tier 1** UI/IPC-impacting subtask -> targeted `npm run tauri dev` WebView2 CDP verification; **Tier 2** Epic pre-archival -> full end-to-end walkthrough with screencast + lossless PNGs + 12-step smoke checklist), saving gitignored evidence under `.agent-acceptance/<YYYY-MM-DD>-<ID>/`.

---

## Code-to-Doc Ownership

> **Repository-wide single ownership table:** Whenever any path in the left column changes, contributors MUST review and update the corresponding SSOT document(s) in the right column before committing. Do not duplicate this table elsewhere ([.github/PULL_REQUEST_TEMPLATE.md](./.github/PULL_REQUEST_TEMPLATE.md) links directly to this anchor).

| Code Paths Modified | Required SSOT Document(s) | Verification Focus |
| :--- | :--- | :--- |
| `src-tauri/src/od_format/**`, `src-tauri/src/models/**`, `src/lib/odxml/**`, `src/lib/imagePolicy.ts`, `src/types/document.ts` | [docs/specs/OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) | 13 `DocBlock` variants, ODXML syntax, `.od` ZIP limits, image whitelist, read-lenient/write-strict rules, and 16 Golden fixtures |
| `src-tauri/src/docx_*/**`, `src-tauri/src/ooxml/**`, `src-tauri/src/numbering/**`, `src-tauri/src/style_store/**`, `src/presets/stylePresets.ts`, `src/lib/numbering/**`, `src/lib/style/**`, `src/types/style.ts` | [docs/specs/STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) | `StyleProfile`/`.odtpl`/RFC 6901 overrides, 4 built-in presets, heading numbering state machine, OOXML mapping, and `docx_patcher` invariants |
| `src-tauri/src/lib.rs`, `src-tauri/src/commands/**`, `src-tauri/src/recovery.rs`, `src-tauri/src/render_service/**`, `src-tauri/src/pi_sidecar/**`, `src-tauri/src/workspace/watcher*.rs`, `src/lib/tauri/**`, `agent-sidecar/src/protocol/**`, `runtime*.ts`, `streamRouter.ts`, `authManager.ts`, `credentials/**`, `src/lib/providerUtils.ts` | [docs/specs/IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) | Tauri commands (`--write` sync) & 6 events, zero-`null` wire DTOs, crash recovery persistence, render worker cache, Sidecar JSONL RPC, three-channel auth, and credential locks |
| `agent-sidecar/src/tools.ts`, `agent-sidecar/src/protocol/toolSchemas.ts`, `src/lib/agent/**`, `src/lib/docLinter.ts` | [docs/specs/AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md) | 13 Agent tool contracts (`--write` sync), boolean `isError`, `.od` five-tool optimistic locking/MultiEdit semantics, and `docLinter` rules |
| `src/store/**`, `src/components/**`, `src/hooks/**` | [docs/architecture/FRONTEND_AND_STATE.md](./docs/architecture/FRONTEND_AND_STATE.md) | Update when Slice boundaries, component topology, render isolation, or `ModalDialog` modal stack contracts change |
| `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/src/lib.rs` (`pub mod`), `package.json`, `tsconfig.json`, `vitest.config.ts`, `tests/**`, `agent-sidecar/test/**`, `localStorage` keys, or disk persistence paths | [docs/architecture/OVERVIEW.md](./docs/architecture/OVERVIEW.md), [docs/guides/DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md) | Crate constraints, 18 Rust modules & 7 `localStorage` keys (`INV-6`), Known Limitations, verification gates, test layout rules, and persistence paths |
| Major architecture, format, or security trade-offs, or superseding prior decisions | [docs/adr/README.md](./docs/adr/README.md) (`docs/adr/`) | Add a new numbered ADR file; when superseding an older ADR, preserve original text and prepend `Superseded by ADR-XXXX` |

---

## AI Agent Task Workspace

When working on multi-step milestones or planning/executing tasks, consult `.agent-tasks/` (Git-tracked across clones/worktrees; skipped from `INV-4` walk/`INV-7` and OneDoc's dot-prefix scanner; if absent in a minimal snapshot, proceed normally):
1. **Start by reading `.agent-tasks/BOARD.md`**: follow `.agent-tasks/README.md` for state rules (`Epic`: `PLANNING | TODO`; subtask: `TODO | IN_PROGRESS | BLOCKED | IN_REVIEW | DONE`), `EPIC.md`/`T0Y-*.md` layout, and `Handoff` templates.
2. **Main-checkout single-writer**: across parallel worktrees, isolated branches, or any multi-agent orchestration, only the lead/orchestrator session in the main checkout mutates `.agent-tasks/`; parallel workers treat it as strictly **read-only** and return results through their orchestration channel.
3. **Isolated `chore(tasks)` commits & graded auto-push**: update `.agent-tasks/` on `main` exclusively via `git add -A -- .agent-tasks/` followed by `git commit --only -m "chore(tasks): <verb> <IDs>" -- .agent-tasks/` at lifecycle boundaries (`expand`, `done`, `archive` via `git mv`, cross-session `handoff`/`block`); never mix `.agent-tasks/` into `[refactor]`/`[fix]`/`[perf]`/`[feat]` commits. Push `task/<id>-<slug>` branches to `origin` only for cross-session backup/handoff or when explicitly requested (`--force-with-lease` allowed only on `task/*`), and delete both local (`git branch -d`) and any remote (`git push origin --delete`) refs immediately after landing and pushing `main`; auto-push `main` only when the working tree/index are clean, `git fetch origin && git merge-base --is-ancestor origin/main main` confirms fast-forward (stop on divergence), and gates pass (`npm run check:docs` for `.agent-tasks/`-only diffs vs `origin/main`; `npm run verify` otherwise), strictly forbidding force-pushes on `main`.
4. **Task branches & `DONE` definition**: develop code subtasks on short-lived `task/<id>-<slug>` branches (forbidden to commit `.agent-tasks/`, enforced by `INV-8`), rebase onto `main`, pass `npm run verify`, land via `git merge --ff-only`, push `main`, and immediately delete the merged `task/*` branch (local + remote if pushed) and any merged temporary `swarm-*` local branches before marking `DONE`; mark non-spike tasks `DONE` only after landing on `main` and recording `<sha7> <subject>` in `BOARD.md`.
5. **Isolation & gates**: public engineering docs (`AGENTS.md`, `README.md`, `docs/**`) MUST reference `.agent-tasks/` and `.agent-acceptance/` only in inline code spans (`INV-4`); structure, bijection, dependency closure (including `archive/`), and `DONE` SHA ancestry are enforced by `INV-8`, while `.agent-acceptance/` remains gitignored locally.

---

## Pre-Commit & PR Review Checklist

### Pre-Commit Verification
- [ ] **Fact verification**: All command counts, variant names, field names, and numeric limits cited in docs or comments match current source code verbatim.
- [ ] **Code-to-Doc sync**: Any changes matching the Code-to-Doc Ownership table above are synchronized in the corresponding SSOT document(s).
- [ ] **English-only documentation policy**: All modified documentation (except [README.zh-CN.md](./README.zh-CN.md)) is written in English with domain CJK literals wrapped in inline code spans (`INV-7`).
- [ ] **Formatting & gates**: No untracked temporary files remain, all edited files use `LF` without BOM, and both `npm run verify` and `node scripts/verify-docs.mjs` (`INV-1`–`INV-8`) exit `0`.
- [ ] **Tiered desktop acceptance**: Tier 1 UI/IPC subtasks pass targeted `npm run tauri dev` WebView2 CDP visual/functional acceptance and Tier 2 Epics pass full screencast + lossless PNG + 12-step smoke acceptance prior to archival, with artifacts stored strictly under gitignored `.agent-acceptance/<YYYY-MM-DD>-<ID>/`.
- [ ] **PR type purity**: `[refactor]` commits contain zero behavior changes; `[docs]` commits contain zero business-logic changes.
- [ ] **Independent milestone review**: Before merging a milestone into `main`, verify branch/SHA, file manifest, and full verification output with an independent code review.

### Quick Links
- Documentation Map: [docs/INDEX.md](./docs/INDEX.md) · System Architecture: [OVERVIEW.md](./docs/architecture/OVERVIEW.md) · Frontend & State: [FRONTEND_AND_STATE.md](./docs/architecture/FRONTEND_AND_STATE.md)
- Specifications: [OD_FORMAT_AND_ODXML.md](./docs/specs/OD_FORMAT_AND_ODXML.md) · [STYLE_AND_OOXML.md](./docs/specs/STYLE_AND_OOXML.md) · [IPC_AND_SIDECAR_RPC.md](./docs/specs/IPC_AND_SIDECAR_RPC.md) · [AGENT_TOOLS_AND_LINTER.md](./docs/specs/AGENT_TOOLS_AND_LINTER.md)
- Guides & ADRs: [DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md) · [EXTENDING_ONEDOC.md](./docs/guides/EXTENDING_ONEDOC.md) · [docs/adr/README.md](./docs/adr/README.md)

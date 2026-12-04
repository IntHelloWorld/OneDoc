# OneDoc

**English** | [简体中文](./README.zh-CN.md)

**A Desktop Agent Harness for Document Engineering (Cursor for Documents)** — Decouples semantic document content (`.od` / ODXML) from Word layout contracts (`StyleProfile` / `.ods`), enabling AI Agents to focus on structured authoring while a pure-Rust deterministic OOXML engine compiles accurate `.docx` formatting locally.

---

## Key Capabilities

- **Semantic `.od` Container & Multi-Format Workspace**: Manage `.od` ZIP semantic packages (`doc.xml`, embedded style snapshot, document-scoped RFC 6901 overrides, and deduplicated `assets/*`) alongside `.docx`, `.pdf`, `.md`, `.txt`, and `.json` reference files with live `notify` directory watching and cross-format full-text search.
- **Declarative Style Contracts & Visual Style Studio**:
  - Ships with 4 built-in presets: `modern-report` (technical/business report), `gov-gbt9704` (Chinese official document GB/T 9704), `academic-thesis` (academic paper), and `bid-proposal` (commercial/tender proposal).
  - Global `<app_data_dir>/styles/*.ods` template library paired with document-scoped RFC 6901 overrides for clean template isolation and non-destructive upgrade conflict detection, plus an isomorphic Rust/TypeScript multi-level heading numbering engine with unnumbered heading propagation and cross-reference checks.
- **Three-Channel Live Preview & High-Fidelity Export**:
  - **Fast Channel**: Millimeter-scaled AST-to-CSS paper canvas with 60fps live style tuning, inline block editing, and red/green Diff review.
  - **Live True-DOCX Channel**: On-demand in-memory `.docx` compilation in Rust rendered via double-buffered `docx-preview` for exact pagination and Word field-code verification.
  - **Multi-Engine Export**: Deterministic `.docx` compilation, Word-native `<w:ins>`/`<w:del>` Track Changes redline `.docx` export, and 4-tier fallback PDF export (LibreOffice → Word COM → Edge/Chrome Headless → System Print).
- **External `.docx` Reverse Analysis & Byte-Preserving Surgical Patching**:
  - Inspect external Word templates across theme colors, inheritance chains, and statistical role clustering to extract a reusable `StyleProfile` or import into `.od`.
  - Apply surgical revisions and comments (`patch_docx`) to third-party `.docx` files while copying untouched parts (themes, SmartArt, media, headers/footers) byte-for-byte.
- **Pi Agent Sidecar & Three-Channel Authentication**:
  - Isolated Node.js JSONL RPC Sidecar built on `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` with strictly isolated authentication channels (`oauth` subscription login, `apikey` built-in API providers, and `custom` private endpoints / local Ollama) sharing `~/.pi/agent/auth.json` safely with `pi` CLI via cross-process file locking.
  - Supports streamed reasoning (`thinking`), mid-run `steer` / `follow_up` guidance, automatic session compaction and persistence, `.od` semantic editing tools (optimistic locking + atomic MultiEdit), built-in `docLinter` quality checks, and canvas-level Diff review.

---

## Architecture & Tech Stack

| Layer | Core Technology | Responsibilities |
| :--- | :--- | :--- |
| **Desktop Shell** | Tauri v2 | Native file dialogs, desktop window lifecycle, and IPC host bridge |
| **Pure-Rust Document Core** | Rust (`zip`, `quick-xml`, `lopdf`, `notify`, `tokio`, etc.) | **Zero C/C++/CMake crate dependencies**; 5-layer acyclic DAG for OOXML compilation/inspection/patching, `.od` packaging, native heading numbering, crash recovery, and process supervision |
| **Pi Agent Sidecar** | Node.js ESM + `@earendil-works/pi-agent-core` / `pi-ai` | JSONL stdio RPC, three-channel model routing, cross-process `proper-lockfile` credential locking, session persistence, and compaction |
| **Frontend Workbench** | React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand v5 | 6-layer acyclic DAG (zero cycles), 7 Zustand slices + domain services, CodeMirror 6, AST paper canvas, and `docx-preview` |

> See [docs/architecture/OVERVIEW.md](./docs/architecture/OVERVIEW.md) for the full layered architecture diagram, module inventory, persistence layout, and Out-of-Scope Known Limitations.

---

## Quick Start (Windows Desktop)

### Prerequisites

- **Node.js** `>= 20` (22 / 24 LTS recommended)
- **Rust toolchain** (`rustup` / `rustc` / `cargo` with MSVC build tools & Windows SDK; no third-party C/C++ libraries required)
- **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 10/11)

### Install & Launch

```powershell
# 1. Install frontend and Pi Agent Sidecar dependencies, then build the Sidecar
npm install
npm --prefix agent-sidecar install
npm run build:sidecar

# 2. Start the Tauri desktop workbench (HMR frontend + Rust core)
npm run tauri dev
```

After launch, click **Generate Sample Workspace** in the left sidebar to explore sample `.od`, GB/T 9704 `.docx`, and Markdown files with live preview, or open Settings (top right) to configure OAuth subscriptions, built-in API keys, or a local Ollama endpoint.

### Local Verification Gates

Local Windows verification scripts in [package.json](./package.json) serve as the authoritative quality gate (detailed in [docs/guides/DEVELOPMENT_AND_TESTING.md](./docs/guides/DEVELOPMENT_AND_TESTING.md)):

```powershell
# Full-stack verification: typecheck, Vitest, Sidecar unit/RPC tests, cycle check, Vite build, Cargo tests/fmt/clippy, and docs drift checks
npm run verify

# Frontend & Sidecar gate only
npm run verify:fe

# Build desktop distributables
npm run tauri build
```

---

## Documentation

All engineering documentation is maintained in English as the repository's Single Source of Truth (SSOT) and automatically verified via `npm run check:docs` (except [README.zh-CN.md](./README.zh-CN.md), which is the Chinese product README):

- **[Documentation Index (docs/INDEX.md)](./docs/INDEX.md)** — Role-based navigation, SSOT boundaries, and `verify-docs.mjs` invariant reference.
- **[Engineering Charter (AGENTS.md)](./AGENTS.md)** — Core engineering invariants, acyclic DAG rules, local gates, and Code-to-Doc ownership.
- **[System Architecture (OVERVIEW.md)](./docs/architecture/OVERVIEW.md)** & **[Frontend & State (FRONTEND_AND_STATE.md)](./docs/architecture/FRONTEND_AND_STATE.md)** — Layered topology, module boundaries, persistence layout, and render isolation.
- **[Specifications (docs/specs/)](./docs/INDEX.md)** — [OD Format & ODXML](./docs/specs/OD_FORMAT_AND_ODXML.md), [Style & OOXML](./docs/specs/STYLE_AND_OOXML.md), [IPC & Sidecar RPC](./docs/specs/IPC_AND_SIDECAR_RPC.md), and [Agent Tools & Linter](./docs/specs/AGENT_TOOLS_AND_LINTER.md).
- **[Development & Testing](./docs/guides/DEVELOPMENT_AND_TESTING.md)** & **[Extending OneDoc](./docs/guides/EXTENDING_ONEDOC.md)** — Environment setup, test matrix, 12-step desktop smoke checklist, and extension recipes.
- **[Architecture Decision Records (docs/adr/README.md)](./docs/adr/README.md)** — Historical design rationale and security baselines (`ADR-0001`–`ADR-0010`).
- **[README (简体中文)](./README.zh-CN.md)** — Chinese product overview and quick start.

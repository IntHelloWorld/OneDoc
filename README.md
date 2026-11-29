# OneDoc

**English** | [简体中文](./README.zh-CN.md)

**A Desktop Agent Harness for Document Engineering (Cursor for Documents)** — Decouples semantic document content (`.od` / ODXML) from Word layout contracts (`StyleProfile` / `.ods`), allowing AI Agents to focus on structured writing while a pure-Rust deterministic OOXML engine compiles accurate `.docx` formatting locally.

---

## Highlights

- **Semantic `.od` Package & Multi-Format Workspace**: Author `.od` semantic XML packages alongside `.docx`, `.pdf`, `.md`, and `.txt` / `.json` reference files with live `notify` workspace watching and cross-format full-text search.
- **Declarative Style Contracts & Visual Style Studio**: Ships with 4 built-in presets (`modern-report`, `gov-gbt9704`, `academic-thesis`, `bid-proposal`), a global `<app_data_dir>/styles/*.ods` library, document-scoped RFC 6901 overrides, and an isomorphic Rust/TypeScript multi-level heading numbering engine.
- **Three-Channel Preview & Deterministic Export**: Combines a 60fps AST-to-CSS editing/diff canvas, on-demand live true-`.docx` preview via Rust in-memory compilation + `docx-preview`, lossless byte-preserving `.docx` surgical patching (`patch_docx`), Word Track Changes redline export, and multi-engine PDF export.
- **Pi Agent Sidecar & Three-Channel Auth**: Isolated Node.js JSONL RPC Sidecar (`@earendil-works/pi-agent-core` + `pi-ai`) supporting strictly isolated `oauth`, `apikey`, and `custom` (e.g. local Ollama) channels, cross-process file-locked `~/.pi/agent/auth.json` sharing with `pi` CLI, mid-run steering, session compaction, built-in `docLinter`, and block-level Diff review.
- **Pure-Rust Zero-C Core & Acyclic Architecture**: Tauri v2 desktop shell over a pure-Rust backend (zero C/C++/CMake crate dependencies) and a zero-cycle React 19 + Zustand v5 frontend verified by automated static DAG and documentation drift gates.

---

## Quick Start (Windows Desktop)

### Prerequisites

- **Node.js** `>= 20`
- **Rust toolchain** (`rustc` / `cargo` with Windows MSVC build tools & Windows SDK)
- **WebView2 Runtime** (pre-installed on Windows 10/11)

### Install, Run & Verify

```powershell
# 1. Install frontend and Sidecar dependencies, then build the Sidecar
npm install
npm --prefix agent-sidecar install
npm run build:sidecar

# 2. Launch the Tauri desktop development workbench
npm run tauri dev

# 3. Run the full local verification gate (typecheck, Vitest, Sidecar tests, cycle check, Vite build, Cargo test/fmt/clippy, docs check)
npm run verify
```

---

## Documentation

Detailed engineering documentation is maintained in Chinese as the repository's Single Source of Truth (SSOT) and verified automatically via `npm run check:docs`:

- **[README (简体中文)](./README.zh-CN.md)** — Full Chinese product overview and onboarding guide.
- **[Documentation Index (docs/INDEX.md)](./docs/INDEX.md)** — Complete repository map, SSOT boundaries, and `verify-docs.mjs` reference.
- **[Engineering Charter (AGENTS.md)](./AGENTS.md)** — Engineering invariants, acyclic DAG rules, local gates, and Code-to-Doc ownership.
- **[System Architecture (docs/architecture/OVERVIEW.md)](./docs/architecture/OVERVIEW.md)** — Full-stack layered overview, module map, persistence layout, and Known Limitations.
- **[Frontend & State (docs/architecture/FRONTEND_AND_STATE.md)](./docs/architecture/FRONTEND_AND_STATE.md)** — Zustand slices, domain services, rendering isolation, and modal stack.
- **[Development & Testing (docs/guides/DEVELOPMENT_AND_TESTING.md)](./docs/guides/DEVELOPMENT_AND_TESTING.md)** & **[Extending OneDoc (docs/guides/EXTENDING_ONEDOC.md)](./docs/guides/EXTENDING_ONEDOC.md)** — Setup, test matrix, 12-step desktop smoke checklist, and extension recipes.
- **[Architecture Decision Records (docs/adr/README.md)](./docs/adr/README.md)** — `ADR-0001` through `ADR-0010`.

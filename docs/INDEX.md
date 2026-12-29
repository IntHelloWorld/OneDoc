# OneDoc Documentation Index

This file is the **sole navigation hub** and **Single Source of Truth (SSOT) boundary index** for the OneDoc repository. The living documentation and the `docs/adr/` architecture decision library are guarded against drift by the 8 automated invariants (`INV-1`–`INV-8`) in [scripts/verify-docs.mjs](../scripts/verify-docs.mjs).

> **Documentation Language Policy:** All engineering documentation—`AGENTS.md`, `docs/**`, `.github/PULL_REQUEST_TEMPLATE.md`, and the primary [README.md](../README.md)—MUST be authored in English (`INV-7`). Domain literals that inherently contain Chinese characters (e.g., preset font names, CJK numbering templates, or default localized title strings) MUST sit inside backtick inline code spans or fenced code blocks. [README.zh-CN.md](../README.zh-CN.md) is the sole Chinese-language document in the repository.

---

## 1. Navigation by Role & Scenario

| Role / Goal | Recommended Starting Point | Coverage |
| :--- | :--- | :--- |
| **Explore product features & quick start** | [README.md](../README.md) · [README.zh-CN.md](../README.zh-CN.md) | Product positioning, core capabilities, Windows desktop setup, and verification commands |
| **Run OneDoc Next or review its scope** | [Standalone desktop and contracts](../onedoc-next/README.md) · [MVP requirements](../onedoc-next/MVP.md) | Independent setup, verification, native formats and product requirements |
| **Review the proposed OneDoc Next writing agent** | [Design](../onedoc-next/WRITING_AGENT.md) · [ADR-0021](./adr/0021-onedoc-next-pi-agent.md) | Reusing Pi Agent, scoped document tools and one review for related edits |
| **Onboard as a contributor or AI Agent** | [AGENTS.md](../AGENTS.md) | Engineering invariants (pure Rust, fail-fast, zero dead code, PR discipline), acyclic DAGs, local gates, and Code-to-Doc ownership |
| **Understand full-stack architecture & persistence** | [OVERVIEW.md](./architecture/OVERVIEW.md) | Layered architecture diagram, 18 Rust modules, Sidecar layout, three-channel preview, disk & `localStorage` layout, Known Limitations |
| **Work on Zustand state, UI components, or modals** | [FRONTEND_AND_STATE.md](./architecture/FRONTEND_AND_STATE.md) | Zustand 7 slices + domain services, `effectiveStyle`, `HistoryManager`, `assetManager`, render isolation, and `ModalDialog` stack |
| **Create templates on Word pages** | [TEMPLATE_AUTHORING.md](./specs/TEMPLATE_AUTHORING.md) | Studio supports [direct editing](./adr/0015-direct-template-authoring.md), reusable masters, fixed ranges, linked fields, isolated examples and two Word proofs. [Selecting writing regions before conversion](./adr/0019-hybrid-template-authoring.md) is planned. |
| **Use Google Stitch for UI design** | [Google Stitch MCP in Codex](./guides/DEVELOPMENT_AND_TESTING.md#14-google-stitch-mcp-for-ui-design-optional) | Optional setup, read-only connection check, and local OneDoc design references |
| **Modify `.od` packaging, ODXML, or `DocBlock`** | [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | `.od` ZIP layout & security limits, 13 `DocBlock` contracts, profile-less parity, read-lenient/write-strict rules, image whitelist, 16 Golden fixtures |
| **Modify `StyleProfile`, `.odtpl`, numbering, or DOCX engines** | [STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | `StyleProfile` schema, `<app_data_dir>/templates/*.dotx` & RFC 6901 overrides, 4 presets, heading numbering state machine, OOXML & `docx_patcher` invariants |
| **Modify Tauri IPC, crash recovery, Sidecar RPC, or auth** | [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | Generated Tauri command index and event contracts, zero-`null` wire DTOs, crash recovery, Sidecar JSONL RPC, three-channel auth, `proper-lockfile` locks |
| **Modify the 13 Agent tools or `docLinter` rules** | [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | 13 Agent tool contracts (`AUTO-GEN` synced), boolean `isError` bridge, `.od` five-tool optimistic locking/MultiEdit, and 11 `docLinter` rules |
| **Set up Windows tooling, run tests, or run smoke checks** | [DEVELOPMENT_AND_TESTING.md](./guides/DEVELOPMENT_AND_TESTING.md) | Windows toolchain, `.git-blame-ignore-revs`, `npm run verify`, Vitest/Sidecar/Cargo test matrix, and 12-step desktop smoke checklist |
| **Add a `DocBlock`, Tauri command, Agent tool, or preset** | [EXTENDING_ONEDOC.md](./guides/EXTENDING_ONEDOC.md) | End-to-end extension checklists backed by compile-time exhaustiveness (`match` / `assertNever` / `Record<OneDocToolName, ToolExecutor>`) |
| **Review architectural decisions and proposals** | [docs/adr/README.md](./adr/README.md) | `ADR-0001`–`ADR-0021` cover original decisions, amendments and proposals |

---

## 2. Repository SSOT Boundary Matrix (Living Docs + ADR Library)

> **Single Source of Truth (SSOT) Rule:** Each structured contract is maintained authoritatively in exactly one document listed below; all other documents link to it instead of duplicating details. Pre-restructure legacy documents (`docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`) were removed cleanly with zero stub redirects (see [ADR-0010](./adr/0010-security-boundaries-and-image-policy.md)).

| Document | Primary Audience | Authoritative SSOT Scope | Must NOT Duplicate |
| :--- | :--- | :--- | :--- |
| [README.md](../README.md) / [README.zh-CN.md](../README.zh-CN.md) | Evaluators, end users | Primary English product overview & quick start, plus Chinese README translation | Volatile command counts, full module trees, or tool parameter schemas |
| [AGENTS.md](../AGENTS.md) | AI Agents, maintainers | Engineering charter, acyclic DAG rules, local gates, **sole Code-to-Doc ownership table** | Wire protocol or format details (link to `docs/specs/`) |
| [docs/INDEX.md](./INDEX.md) | Everyone | Documentation map, SSOT boundary matrix, and `verify-docs.mjs` reference | Detailed technical specifications |
| [docs/architecture/OVERVIEW.md](./architecture/OVERVIEW.md) | New contributors, architects | Full-stack layered diagram, 18 Rust modules, Sidecar layout, preview pipeline, persistence layout, Known Limitations | Full IPC command signatures or tool parameters |
| [docs/architecture/FRONTEND_AND_STATE.md](./architecture/FRONTEND_AND_STATE.md) | Frontend engineers | Zustand 7 slices + domain services, render isolation, UI dependency rules, `ModalDialog` stack | Rust backend internals |
| [docs/specs/OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) | Rust & TS core engineers | `.od` ZIP layout & limits, 13 `DocBlock` variants, ODXML syntax, profile-less parity, read-lenient/write-strict, image whitelist, 16 fixtures | OOXML unit conversions or UI interactions |
| [docs/specs/TEMPLATE_AUTHORING.md](./specs/TEMPLATE_AUTHORING.md) | Product designers, Studio engineers, reviewers | Current Studio features, planned interactions, writing rules and acceptance criteria | Shipped format contracts or task status |
| [docs/specs/STYLE_AND_OOXML.md](./specs/STYLE_AND_OOXML.md) | Typography & OOXML engineers | `StyleProfile`/`.odtpl`/RFC 6901 overrides, 4 built-in presets, isomorphic heading numbering state machine, `docx_*` engine invariants | ODXML tag grammar |
| [docs/specs/IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) | Full-stack / Sidecar engineers | Tauri command and event contracts, zero-`null` wire DTOs, crash recovery, Sidecar JSONL RPC, three-channel auth & credential locks | Agent tool business logic |
| [docs/specs/AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) | Agent harness engineers | 13 Agent tool contracts (`AUTO-GEN` index, boolean `isError`, `.od` five-tool optimistic locking/MultiEdit) & `docLinter` ruleset | Sidecar wire framing details |
| [docs/guides/DEVELOPMENT_AND_TESTING.md](./guides/DEVELOPMENT_AND_TESTING.md) | All contributors | Windows setup, `.git-blame-ignore-revs`, Cargo/Vitest/Sidecar test matrix, and 12-step desktop smoke checklist | Architectural rationale |
| [docs/guides/EXTENDING_ONEDOC.md](./guides/EXTENDING_ONEDOC.md) | Feature contributors | Compile-time-exhaustive recipes for adding `DocBlock`s, Tauri commands, Agent tools, and built-in style presets | Full field schemas |
| [../onedoc-next/WRITING_AGENT.md](../onedoc-next/WRITING_AGENT.md) | Next contributors | Proposed Pi integration, tool semantics, scope and review | Existing assistant API contracts |
| [docs/adr/README.md](./adr/README.md) (`0001`–`0021`) | Reviewers, maintainers | Per-decision architectural history (immutable original text with appended `Status` & `Amendments`) | Live API specifications |

---

## 3. Automated Documentation Verification (`scripts/verify-docs.mjs`)

[verify-docs.mjs](../scripts/verify-docs.mjs) is a zero-dependency Node.js ESM verifier (Windows and POSIX portable, typically `<200ms`) wired into `npm run verify` via `npm run check:docs`.

### 3.1 Usage

```powershell
# 1. Read-only verification (validates INV-1..INV-8 and AUTO-GEN sync; exits 1 on drift)
node scripts/verify-docs.mjs

# 2. Auto-sync mode (rewrites AUTO-GEN blocks in place, then re-runs read-only verification)
# Supports <!-- AUTO-GEN:<ID> --> ... <!-- /AUTO-GEN:<ID> --> and <!-- AUTO-GEN:<ID>:START/END -->
node scripts/verify-docs.mjs --write
```

### 3.2 Active Verification Invariants (`INV-1`–`INV-8`)

| ID | Invariant | Authoritative Source | Verified Target & `--write` Behavior | Status |
| :---: | :--- | :--- | :--- | :---: |
| **INV-1** | **Tauri command index sync** | `src-tauri/src/{commands/mod.rs,lib.rs}` `generate_handler!` | Verifies [IPC_AND_SIDECAR_RPC.md](./specs/IPC_AND_SIDECAR_RPC.md) matches the Rust registry. The `--write` option refreshes `AUTO-GEN:IPC-COMMANDS` | **Active** |
| **INV-2** | **Agent tool index sync** | `agent-sidecar/src/protocol/toolSchemas.ts` | Verifies [AGENT_TOOLS_AND_LINTER.md](./specs/AGENT_TOOLS_AND_LINTER.md) matches all 13 tool names; `--write` refreshes `AUTO-GEN:AGENT-TOOLS` | **Active** |
| **INV-3** | **`DocBlock` 13-variant three-way parity** | `src/types/document.ts` & `src-tauri/src/models/document.rs` | Asserts TS == Rust == [OD_FORMAT_AND_ODXML.md](./specs/OD_FORMAT_AND_ODXML.md) variant set; `--write` refreshes `AUTO-GEN:DOCBLOCK-INDEX` | **Active** |
| **INV-4** | **Repository-wide Markdown link integrity** | Scans every `.md` file (excluding build/dependency folders, internal `.agent-tasks/`, & code blocks) | Asserts all relative links stay within the repository root, never point into `.agent-tasks/`, exist on disk, and match exact filename case on Windows | **Active** |
| **INV-5** | **Stale Fact Guard** | Scans `AGENTS.md`, `docs/INDEX.md`, and `docs/{architecture,specs,guides}/` | Checks Tauri command totals against the Rust registry and flags other stale counts, retired storage paths, and outdated "Planned" claims for shipped features (excludes historical ADRs) | **Active** |
| **INV-6** | **Rust module & `localStorage` inventory sync** | All `pub mod` items in `src-tauri/src/lib.rs` + all `onedoc.*.v1` keys in `src/` | Verifies [OVERVIEW.md](./architecture/OVERVIEW.md) documents all 18 Rust modules and 7 `localStorage` keys | **Active** |
| **INV-7** | **English-only documentation policy** | Scans every `.md` file except `README.zh-CN.md` and internal `.agent-tasks/` (skipping code blocks, inline code, HTML comments, and `README.zh-CN.md` links) | Blocks CJK prose and fullwidth CJK punctuation outside code spans to enforce English-only documentation | **Active** |
| **INV-8** | **Task workspace structural & Git SHA integrity** | `.agent-tasks/` (`BOARD.md`, `active/`, `archive/`, & `HEAD` git ancestry when present) | Validates single-table `BOARD.md`, file/row bijection, `EPIC.md`/`T0Y` field hygiene, dependency closure, internal links, and `DONE` commit SHA ancestry | **Active** |

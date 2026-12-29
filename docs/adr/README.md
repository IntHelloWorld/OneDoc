# OneDoc Architecture Decision Records (ADRs)

This directory stores OneDoc's architectural, formatting, and security trade-offs on a **one-decision-per-file** basis.

> **Lifecycle & Immutability Rules:**
> 1. **Immutable history:** Accepted ADRs preserve their original `Context`, `Decision`, and `Consequences` text. They **MUST NOT** serve as live API references (live contracts live in `docs/specs/` indexed by [docs/INDEX.md](../INDEX.md)).
> 2. **Amendments & supersession:** Post-decision evolution is appended under `## Amendments`. When a newer decision supersedes an older one, preserve the original record verbatim and add `Superseded by ADR-XXXX` to its metadata header.
> 3. **Legacy documentation retirement:** `ADR-0001`–`ADR-0006` were extracted verbatim from the legacy `docs/DESIGN_DECISIONS.md` document before its zero-stub removal (see [ADR-0010](./0010-security-boundaries-and-image-policy.md)).

---

## ADR Catalog

| ID | File | Decision Topic | Status | Related Live SSOT |
| :---: | :--- | :--- | :--- | :--- |
| **ADR-0001** | [0001-ooxml-deterministic-compiler.md](./0001-ooxml-deterministic-compiler.md) | Semantic AST + deterministic style compiler instead of LLM-emitted OOXML or Python scripts | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0002** | [0002-tauri-v2-pure-rust-zero-c-deps.md](./0002-tauri-v2-pure-rust-zero-c-deps.md) | Tauri v2 (Rust) desktop shell with zero C/C++ build dependencies | Accepted (Amended) | [AGENTS.md](../../AGENTS.md) |
| **ADR-0003** | [0003-dual-channel-preview-architecture.md](./0003-dual-channel-preview-architecture.md) | Fast/slow dual-channel preview architecture (AST-to-CSS + `docx-preview`) | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0004** | [0004-isomorphic-deterministic-heading-numbering.md](./0004-isomorphic-deterministic-heading-numbering.md) | Isomorphic deterministic multi-level heading numbering | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0005** | [0005-block-diff-review-and-workspace-sandbox.md](./0005-block-diff-review-and-workspace-sandbox.md) | Block-level Diff review queue & workspace security boundaries | Accepted (Partially Superseded) | [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md) |
| **ADR-0006** | [0006-pi-sidecar-and-three-channel-auth.md](./0006-pi-sidecar-and-three-channel-auth.md) | Agent backend selection, Pi Agent Sidecar & three-channel authentication | Accepted (Amended) | [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) |
| **ADR-0007** | [0007-od-zip-container-and-odxml.md](./0007-od-zip-container-and-odxml.md) | `.od` ZIP container, constrained XHTML (ODXML) & native crash recovery | Accepted (Partially Superseded) | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0008** | [0008-global-ods-style-library-overrides.md](./0008-global-ods-style-library-overrides.md) | Global `.ods` style library & document-scoped RFC 6901 overrides | Accepted (Partially Superseded) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0009** | [0009-lossless-docx-patcher-and-redline.md](./0009-lossless-docx-patcher-and-redline.md) | Byte-preserving lossless `.docx` patching & AST redline export | Accepted (Amended) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0010** | [0010-security-boundaries-and-image-policy.md](./0010-security-boundaries-and-image-policy.md) | Security boundaries, image whitelist policy, Known Limitations & local gates | Accepted | [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) |
| **ADR-0011** | [0011-odtpl-unified-template-and-studio.md](./0011-odtpl-unified-template-and-studio.md) | Unified `.odtpl` template model, `.ods` retirement & full-screen Template Studio | Accepted (Partially Superseded) | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0012** | [0012-native-word-drawings.md](./0012-native-word-drawings.md) | Validated native vector drawings in retained Word template stories | Accepted | [STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md) |
| **ADR-0013** | [0013-inline-office-math.md](./0013-inline-office-math.md) | Editable equations in ordered text runs | Accepted | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0014** | [0014-passive-body-artwork.md](./0014-passive-body-artwork.md) | Passive artwork and paragraph wrapping | Accepted | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0015** | [0015-direct-template-authoring.md](./0015-direct-template-authoring.md) | Editable template masters, isolated writing documents and Word page selection | Accepted (Partially Superseded) | [TEMPLATE_AUTHORING.md](../specs/TEMPLATE_AUTHORING.md) |
| **ADR-0016** | [0016-inline-writing-fields.md](./0016-inline-writing-fields.md) | Typed inline fields in detached writing documents | Accepted (Partially Superseded) | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0017** | [0017-multi-body-writing.md](./0017-multi-body-writing.md) | Independent writing on both sides of fixed instructions | Accepted | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0018** | [0018-repeatable-form-rows.md](./0018-repeatable-form-rows.md) | Independent data rows inside a fixed form | Accepted | [OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) |
| **ADR-0019** | [0019-hybrid-template-authoring.md](./0019-hybrid-template-authoring.md) | Select writing regions before conversion and preserve checked fixed Word content | Accepted | [TEMPLATE_AUTHORING.md](../specs/TEMPLATE_AUTHORING.md) |
| **ADR-0020** | [0020-onedoc-next-isolation.md](./0020-onedoc-next-isolation.md) | Independent OneDoc Next desktop and versioned snapshots | Accepted | [OneDoc Next](../../onedoc-next/README.md) |
| **ADR-0021** | [0021-onedoc-next-pi-agent.md](./0021-onedoc-next-pi-agent.md) | Pi Agent and atomic review in OneDoc Next | Accepted | [Writing agent design](../../onedoc-next/WRITING_AGENT.md) |

---

## Authoring a New ADR

Name new records `NNNN-short-kebab-title.md` and register them in the catalog above using this MADR structure:

```markdown
# ADR-NNNN: Concise Decision Title

- **Status:** Proposed | Accepted
- **Date:** YYYY-MM
- **Related Specifications:** [SPEC_NAME.md](../specs/SPEC_NAME.md)

---

## Context

Describe the problem, forces, and technical constraints motivating this decision.

## Decision

State the architectural choice clearly and unambiguously.

## Consequences

Summarize positive trade-offs, costs, and follow-up obligations.
```

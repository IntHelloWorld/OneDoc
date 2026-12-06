---
name: quick
description: >-
  Implement small, self-contained changes directly without using the task board.
  Use when invoked via /quick or for minor features, UI tweaks, bug fixes,
  localized refactors, or documentation edits that do not warrant an Epic or
  subtask in `.agent-tasks/`.
---

# OneDoc Quick Direct Change (`/quick`)

Use this skill for small, well-bounded changes implemented directly without
creating or mutating `.agent-tasks/` entries.

## Authoritative References

- [AGENTS.md](../../../AGENTS.md): engineering invariants, single-type change
  discipline, and Code-to-Doc ownership.
- [docs/INDEX.md](../../../docs/INDEX.md): SSOT documentation map for looking
  up specs relevant to the touched subsystem.
- [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md):
  verification scripts (Section 2), canonical test placement (Section 3), and
  desktop visual acceptance rules (Section 4).

## Workflow

1. **Confirm Small Scope & Inspect Target**
   - Read only the source files and relevant SSOT doc(s) from
     [docs/INDEX.md](../../../docs/INDEX.md) needed for the requested change.
   - Do **not** touch `.agent-tasks/`. If investigation reveals multi-step
     cross-boundary work, unresolved design spikes, or overlap with a tracked
     Epic, pause and recommend switching to `/task`.

2. **Implement Directly, Add Tests & Sync Docs**
   - Apply the minimal, single-concern edit adhering to
     [AGENTS.md](../../../AGENTS.md).
   - For behavior changes or bug fixes, add or update targeted automated tests
     in the canonical zone defined by
     [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
     Section 3.
   - Synchronize any impacted SSOT documentation listed in the Code-to-Doc
     Ownership table in [AGENTS.md](../../../AGENTS.md) (run
     `node scripts/verify-docs.mjs --write` if managed `AUTO-GEN` blocks need
     refreshing).

3. **Choose & Run Proportionate Verification**
   Select gates from
   [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
   Section 2 matching the touched surface:
   - **Docs / Markdown only**: `npm run check:docs` and `git diff --check`.
   - **Frontend (`src/` / `tests/`) only**: targeted Vitest file(s) first, then
     `npm run verify:fe` and `npm run check:docs`.
   - **Sidecar (`agent-sidecar/`)**: `npm run test:sidecar`,
     `npm run test:integration`, and `npm run typecheck`.
   - **Rust backend (`src-tauri/`) only**: targeted `cargo test`, then
     `npm run test:rust` and `npm run check:rust`.
   - **Cross-boundary contracts (IPC, ODXML, `DocBlock`, Agent tools, style or
     numbering parity, repo configs/scripts) or full pre-commit sign-off**:
     `npm run verify`.
   - **Visible React UI, preview pipeline, or live UI-IPC flow changes** that
     unit tests cannot fully validate: run a focused Tier 1 `npm run tauri dev`
     WebView2 CDP check per
     [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
     Section 4 (saving any local artifacts strictly under gitignored
     `.agent-acceptance/`).

4. **Report Concisely**
   - Summarize the files changed, the exact verification commands/checks run
     and their outcomes, and leave committing/pushing to the user (or `/push`)
     unless explicitly asked.

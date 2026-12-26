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
   Follow [the selection rules](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#21-selecting-tests-during-development).
   - Use `npm run verify:changed` during development. Preview with
     `npm run verify:changed -- --dry-run` when the affected scope is unclear.
     Check the selected commands for runtime dependencies or shared fixtures
     and add any missing coverage. A preview or empty diff proves no tests ran.
   - Keep `npm run verify` for full sign-off on the final commit. Reuse a
     matching clean result with `npm run verify -- --reuse` when repeating it.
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

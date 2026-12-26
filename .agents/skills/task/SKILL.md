---
name: task
description: >-
  Manage large, multi-step, or milestone-scoped OneDoc work through the task
  board. Coordinate implementation using the multi-agent collaboration
  mechanisms available in the current harness. Use when invoked via /task or
  when the user asks to plan, expand, claim, implement, land, or archive a
  substantial feature, refactor, or Epic tracked in `.agent-tasks/`.
---

# OneDoc Task Board Development (`/task`)

Use this skill for substantial, multi-step, cross-boundary, or milestone work
managed through `.agent-tasks/`. For small, self-contained tweaks or fixes that
do not need board tracking, use `/quick` instead.

## Authoritative References

Read and obey these SSOT documents before mutating `.agent-tasks/` or code (do
not invent parallel conventions):

- `.agent-tasks/README.md`: workspace layout, state machine, `Handoff` and
  progress-log rules, single-writer & multi-agent discipline (Section 3.2),
  short-lived task branch workflow, isolated `chore(tasks)` commits, and graded
  push guardrails.
- `.agent-tasks/BOARD.md`: sole status SSOT for active Epics and subtasks.
- [AGENTS.md](../../../AGENTS.md): core engineering invariants, single-type PR
  discipline, shared hotspot coordination, independent milestone review, and
  Code-to-Doc ownership.
- [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md):
  local verification gates and Tier 0 / Tier 1 / Tier 2 desktop acceptance.
- [EXTENDING_ONEDOC.md](../../../docs/guides/EXTENDING_ONEDOC.md): compile-time
  checklists when adding `DocBlock`s, Tauri commands, Agent tools, or presets.

## Workflow

1. **Inspect State & Route Intent**
   - Read `.agent-tasks/BOARD.md`, `.agent-tasks/README.md`, and current Git
     state (`git status --short --branch`).
   - Route the user's request to the matching lifecycle action:
     - **Resume or claim a subtask** (e.g., `/task E03-T01`, or `/task` with no
       argument): verify prerequisite closure and existing `Handoff`; if no
       target was given, recommend or ask the user to confirm the next
       actionable Epic/subtask.
     - **Expand a `PLANNING` Epic** (e.g., `/task E03`): confirm its expansion
       prerequisites, create `T0Y-*.md` specs under `.agent-tasks/active/`,
       update `.agent-tasks/BOARD.md`, and commit/push the expansion per
       `.agent-tasks/README.md` Section 4.
     - **Create a new Epic**: allocate the next unused `E0X` ID across both
       `.agent-tasks/active/` and `.agent-tasks/archive/`, author static
       `EPIC.md` plus `T0Y-*.md` specs (or a `PLANNING` stub if deferred),
       register in `.agent-tasks/BOARD.md`, and commit per
       `.agent-tasks/README.md` Section 4.
     - **Archive a completed Epic**: confirm every subtask is `DONE` and Tier 2
       acceptance has passed, then archive via `git mv` and update
       `.agent-tasks/BOARD.md` per `.agent-tasks/README.md` Sections 4-5.

2. **Coordinate implementation through the current harness**

   For one or more subtasks, **use the multi-agent collaboration mechanisms
   available in the current harness**. Select the available tools for delegation,
   communication and review automatically. On resume, reassess any tooling
   blocker in the handoff. A missing tool or companion skill from another
   harness does not require approval or block work when equivalent capabilities
   are available.

   - Keep the coordinator in the main checkout as the **sole writer of
     `.agent-tasks/`** per `.agent-tasks/README.md` Section 3.2.
   - Assign each implementation subtask to an author on its own
     `task/<id>-<slug>` branch. For parallel authors, use isolated workspaces
     provided by the harness or create separate Git worktrees. Give each
     author the spec path, branch, workspace, changes since the baseline,
     verification requirements and a reminder that `.agent-tasks/` is read-only.
   - Assign independent read-only review per [AGENTS.md](../../../AGENTS.md).
     Delegate research and verification as needed. Keep review and rework
     discussions in the harness communication channels and serialize edits
     to shared hotspots.

3. **Execute Subtasks on Task Branches**
   - Claim active subtasks in `.agent-tasks/BOARD.md` and update `Handoff` in
     the main checkout while workers implement on short-lived
     `task/<id>-<slug>` branches.
   - Keep each subtask strictly single-type and synchronize any affected SSOT
     docs per the Code-to-Doc Ownership table in
     [AGENTS.md](../../../AGENTS.md).
   - For `[spike]` subtasks, record findings and Go/No-Go decisions in the
     subtask file and update impacted downstream specs rather than landing
     prototype code.

4. **Verify & Run Tiered Acceptance**
   - During implementation run `npm run verify:changed`. Inspect the selected
     suites and add missing checks for dynamic and cross-language dependencies.
     Preview with `npm run verify:changed -- --dry-run` when needed.
   - Run `node scripts/verify-docs.mjs --write` if managed `AUTO-GEN` blocks
     changed. Rebase onto the current `main` and pass a fresh `npm run verify`
     on the final clean task commit. A changed commit needs a fresh result.
   - Run the required desktop acceptance tier (Tier 0 / Tier 1 / Tier 2) per
     [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
     Section 4, keeping visual artifacts strictly under gitignored
     `.agent-acceptance/<YYYY-MM-DD>-<ID>/`.

5. **Land, Clean Up Workers & Branches, & Mark `DONE` / Handoff**
   - Integrate verified `task/*` branches onto `main` via `--ff-only`.
     Use `npm run verify -- --reuse` for the repeated full gate on that same
     clean commit. Keep all push checks per `.agent-tasks/README.md` Section 4.3 (or
     invoke `/push`). After the push succeeds, confirm each author's work has
     landed and its workspace is clean before releasing workers or removing
     task worktrees. Immediately delete the merged local `task/<id>-<slug>`
     branch (`git branch -d`), its remote ref if pushed (`git push origin
     --delete`) and any merged temporary branches created for this task.
   - Record the landed `<sha7> <subject>` in `.agent-tasks/BOARD.md` and the
     subtask progress log via an isolated `chore(tasks)` commit on `main`.
   - When pausing or blocking across sessions, overwrite the subtask `Handoff`
     section and commit via `chore(tasks): handoff` or `block` per
     `.agent-tasks/README.md` Section 4.2.

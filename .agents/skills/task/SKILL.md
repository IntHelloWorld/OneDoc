---
name: task
description: >-
  Run large, multi-step, or milestone-scoped development through OneDoc's task
  board workflow with automatic Swarm multi-agent orchestration. Use when
  invoked via /task or when the user asks to plan, expand, claim, implement,
  land, or archive a substantial feature, refactor, or Epic tracked in
  `.agent-tasks/`.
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

2. **Enable Swarm Multi-Agent Orchestration (Mandatory on Implementation)**
   Whenever `/task` enters implementation (single or multiple subtasks), you
   **MUST** explicitly enable and use the `swarm` tool to coordinate execution
   as a shared-board team:
   - **Bootstrap coordinator**: title the swarm (`swarm` `action: "title"`),
     load the `swarm_pane` skill before briefing and adding the first workers,
     and keep this session in the main checkout as the **sole `.agent-tasks/`
     writer** per `.agent-tasks/README.md` Section 3.2.
   - **Spawn isolated authors**: add code-authoring workers via `swarm`
     (`action: "add"`, `workspace: "share"`) for each active/parallelizable
     subtask. Include the subtask spec path, target `task/<id>-<slug>` branch,
     any post-baseline constraints, verification expectations, and an explicit
     reminder that `.agent-tasks/` is read-only for workers (never committed on
     non-`main` branches).
   - **Spawn reviewers / helpers**: add read-only reviewer, verifier, or
     research workers (`workspace: "inherit"`) as needed to satisfy the
     independent review requirement in [AGENTS.md](../../../AGENTS.md).
   - **Respect coordination boundaries**: keep review/rework discussion on the
     swarm board (not in `T0Y-*.md`), serialize shared hotspot edits per
     [AGENTS.md](../../../AGENTS.md), and **always integrate/land a worker's
     branch into the main checkout before calling `swarm` `action: "kill"`**
     (killing permanently deletes its `share`/`branch` workspace).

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
   - Run `node scripts/verify-docs.mjs --write` if managed `AUTO-GEN` blocks
     changed, then pass full `npm run verify` on the task branch.
   - Run the required desktop acceptance tier (Tier 0 / Tier 1 / Tier 2) per
     [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
     Section 4, keeping visual artifacts strictly under gitignored
     `.agent-acceptance/<YYYY-MM-DD>-<ID>/`.

5. **Land, Clean Up Workers & Branches, & Mark `DONE` / Handoff**
   - Integrate verified `task/*` branches onto `main` via rebase and
     `--ff-only`, push `main` per `.agent-tasks/README.md` Section 4.3 (or
     invoke `/push`), immediately delete the merged local `task/<id>-<slug>`
     branch (`git branch -d`) and any remote `origin/task/<id>-<slug>` ref
     (`git push origin --delete`), and only then `kill` finished workers whose
     changes are safely landed along with deleting their merged local
     `swarm-*` branch refs.
   - Record the landed `<sha7> <subject>` in `.agent-tasks/BOARD.md` and the
     subtask progress log via an isolated `chore(tasks)` commit on `main`.
   - When pausing or blocking across sessions, overwrite the subtask `Handoff`
     section and commit via `chore(tasks): handoff` or `block` per
     `.agent-tasks/README.md` Section 4.2.

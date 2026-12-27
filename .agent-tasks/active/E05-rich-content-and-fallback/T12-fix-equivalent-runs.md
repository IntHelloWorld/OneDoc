# E05-T12 · [fix] Canonicalize adjacent equivalent runs before the strict projection check

[E05](./EPIC.md) · Depends on `E05-T07` · `task/E05-T12-equivalent-runs`

## Outcome and scope

A table in the second retained document has a letter and a space in two adjacent runs with identical effective formatting. Their canonical ODXML representation merges those runs on readback. Normalize equivalent plain text where direct paragraphs, headings and cells are produced. Preserve whitespace, semantic boundaries and every explicit attribute. Keep the strict projection check intact.

## Acceptance

Exercise equal and unequal adjacent runs, spaces, explicit off and absent values, cell boundaries and semantic barriers. Reopen and export the isolated table independently. Compare its Word output and record differences. Repeat retained-input preflight.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T11:41:16+08:00
- **Branch / Base SHA / Worktree** — `main` / `9ba820e` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `9ba820e`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep all original runs through format validation. Join adjacent equivalent text only within one physical paragraph, with the same exhaustive attribute check as ODXML. Never join across fields, math or cells.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `9ba820e [fix] Join adjacent equivalent text runs before direct Word projection`. The adjacentA desktop scenario and the first retained document matched independent double Word references with zero changed pixels. The isolated table from the second retained document passed strict readback and detached export. Its one-pixel border difference and a two-pixel synthetic difference both vanished in a diagnostic copy with the original none border semantics. Track production border handling independently. All five unsupported originals remained unpublished. Local evidence is in `.agent-acceptance/2026-12-27-E05-T12/`.

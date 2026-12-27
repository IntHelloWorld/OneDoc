# E05-T12 · [fix] Canonicalize adjacent equivalent runs before the strict projection check

[E05](./EPIC.md) · Depends on `E05-T07` · `task/E05-T12-equivalent-runs`

## Outcome and scope

A table in the second retained document has a letter and a space in two adjacent runs with identical effective formatting. Their canonical ODXML representation merges those runs on readback. Normalize equivalent plain text where direct paragraphs, headings and cells are produced. Preserve whitespace, semantic boundaries and every explicit attribute. Keep the strict projection check intact.

## Acceptance

Exercise equal and unequal adjacent runs, spaces, explicit off and absent values, cell boundaries and semantic barriers. Reopen and export the isolated table independently. Compare its Word output and record differences. Repeat retained-input preflight.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Unclaimed
- **Claimed At** — Pending
- **Branch / Base SHA / Worktree** — Pending
- **Modified / Uncommitted** — None
- **Last Green Command** — Pending
- **Blocker** — None
- **Next First Action** — Reproduce the gap with a synthetic DOCX and check the retained case.
- **Decisions** — Preserve all legacy golden fixtures and reject unsupported combinations explicitly.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.

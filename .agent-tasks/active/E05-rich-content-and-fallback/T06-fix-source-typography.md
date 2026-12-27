# E05-T06 · [fix] Seed direct Studio typography from the pinned source

[E05](./EPIC.md) · Depends on `E14-T09` · `task/E05-T06-source-typography`

## Outcome and scope

Opening the first retained input through the desktop exposed preset typography in the detached output. The native comparison had used source-derived defaults. Use the immutable session source to initialize the applicable typography for new direct Word drafts. Keep edits authoritative and preserve existing masters, reference-only access and unsupported-content diagnostics. Do not import source names, example text or page stories as typography.

## Acceptance

Exercise initial defaults, explicit overrides and reopening a saved template. Verify that draft render and saved output use the same style and that the original path is unnecessary after import. Check the first retained input through the desktop and compare the detached output against double-rendered Word references across all pages.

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

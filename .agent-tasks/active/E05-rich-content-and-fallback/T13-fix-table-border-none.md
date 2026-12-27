# E05-T13 · [fix] Preserve distinct Word table border suppression values

[E05](./EPIC.md) · Depends on `E05-T07`, `E05-T12` · `task/E05-T13-table-border-none`

## Outcome and scope

The second retained table and an independent synthetic table differed by one and two pixels at a rule endpoint. Word rendered them exactly when the original `w:val="none"` values were restored in diagnostic copies. Preserve that choice independently from `nil` through import, layout validation, authoring and export. Maintain the established meaning of existing zero sizes. Reject inconsistent combinations.

## Acceptance

Exercise table and cell edges, inheritance and overrides, legacy values and invalid input. Repeat the two fresh paired Word comparisons using actual independent exports with no post-processing. Require zero changed pixels in both, including the border endpoints. Retain strict evidence for all originals.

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

# E05-T02 · [feat] Preserve paragraph spacing and preferred widths in typed table cells

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T02-cell-spacing`

## Outcome and scope

Four single-paragraph table cells in the first retained input specify exact line spacing. Preserve the supported paragraph spacing with the cell through import, template save, detached writing, edits and DOCX compilation. The second table also specifies a fixed grid with different preferred cell widths of the same total. Preserve both measures independently when they are consistent across complete rows. Refuse mismatched totals, spans and incomplete or ambiguous evidence for this rule. Keep table structure and ownership unchanged. Do not extend support to arbitrary cell XML.

## Acceptance

Add isolated round trips for explicit, absent and invalid spacing. Cover the fixed grid and preferred widths in detached exports and reject incompatible reassignments. Check supported values and units at trust boundaries. Cover the actual table layout and its emitted paragraph properties. Check the retained input with the run reset fix and record any remaining differences.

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

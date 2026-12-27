# E05-T02 · [feat] Preserve paragraph spacing and preferred widths in typed table cells

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T02-cell-spacing`

## Outcome and scope

Four single-paragraph table cells in the first retained input specify exact line spacing. Preserve the supported paragraph spacing with the cell through import, template save, detached writing, edits and DOCX compilation. The second table also specifies a fixed grid with different preferred cell widths of the same total. Preserve both measures independently when they are consistent across complete rows. Refuse mismatched totals, spans and incomplete or ambiguous evidence for this rule. Preserve the absence of explicit centering on direct tables. Ensure unshaded cells remain readable when a role would supply white text, including filling an empty cell, without overriding explicit colors. Keep table structure and ownership unchanged. Do not extend support to arbitrary cell XML.

## Acceptance

Add isolated round trips for explicit, absent and invalid spacing. Cover the fixed grid and preferred widths in detached exports and reject incompatible reassignments. Check supported values and units at trust boundaries. Cover the actual table layout and its emitted paragraph properties. Check the retained input with the run reset fix and record any remaining differences.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T09:31:10+08:00
- **Branch / Base SHA / Worktree** — `main` / `cf1be87` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `cf1be87`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve independent preferred widths, unshaded cell contrast and the absence of explicit table centering. Keep source role defaults and paragraph borders separate.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `cf1be87 [feat] Preserve Word table spacing, physical widths and text contrast during direct authoring`. Detached desktop export of the first retained original preserved all 747 text characters, both grids, four preferred widths of 4,422 twips and four exact 560-twip cell paragraphs. The native paired comparison still differed by 222,247 pixels. This is a scoped pass only. A Sidecar lock test failed on the first main rerun. The unchanged full rerun passed.

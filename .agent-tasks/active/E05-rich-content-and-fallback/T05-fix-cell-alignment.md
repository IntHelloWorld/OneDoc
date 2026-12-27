# E05-T05 · [fix] Preserve independently aligned cell paragraphs

[E05](./EPIC.md) · Depends on `E05-T02` · `task/E05-T05-cell-alignment`

## Outcome and scope

On the first retained input the second table has one cell with unspecified alignment and a different cell set to right. Applying the same header role to both shifts the first cell. Preserve the absence of explicit alignment on direct cell paragraphs independently of the table position. Do not change manual table defaults or disregard explicit paragraph or column choices.

## Acceptance

Verify mixed explicit and inherited alignment across rows, table positions, single and multiple paragraphs and edits in detached writing. Confirm native and approximate render intent and invalid input handling. Confront the original detached Word output with an independently repeated reference at 144 DPI on all pages, with no masks or tolerance.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T10:03:21+08:00
- **Branch / Base SHA / Worktree** — `main` / `7c6164d` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `7c6164d`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep inherited paragraph alignment distinct from explicit cell, column and manually authored defaults. Preserve automatic text contrast on empty cell marks.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `7c6164d [fix] Preserve inherited cell alignment and contrast independently of table placement`. The clean desktop build retained left/right and omitted/right across both tables, all 747 characters, explicit resets, widths, line spacing and the three measured rules after removing the original. The source-analyzed native control matched every pixel on three pages. With the desktop preset, two reference renders were stable and the three-page output still differed by 165,090 pixels. See T06. The unchanged full verification passed after an isolated credential test failure and a separate Git fixture timeout.

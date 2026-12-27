# E05-T05 · [fix] Preserve independently aligned cell paragraphs

[E05](./EPIC.md) · Depends on `E05-T02` · `task/E05-T05-cell-alignment`

## Outcome and scope

On the first retained input the second table has one cell with unspecified alignment and a different cell set to right. Applying the same header role to both shifts the first cell. Preserve the absence of explicit alignment on direct cell paragraphs independently of the table position. Do not change manual table defaults or disregard explicit paragraph or column choices.

## Acceptance

Verify mixed explicit and inherited alignment across rows, table positions, single and multiple paragraphs and edits in detached writing. Confirm native and approximate render intent and invalid input handling. Confront the original detached Word output with an independently repeated reference at 144 DPI on all pages, with no masks or tolerance.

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

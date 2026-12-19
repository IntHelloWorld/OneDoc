# E13-T43 · [feat] Reproduce the passive drawing without activating its object

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

The technical report contains a drawing with an embedded object and a separate metafile preview. The current bounded decoder rejects its escape records. Identify the visual and wrapping data required for an editable placement. Support a validated passive representation only. Review the format decision and document any required change before implementation. Never activate objects, forward embedding bytes or allow arbitrary escape instructions.

## Acceptance

Exercise a synthetic safe drawing, malformed and unsupported records, budgets, external links and a changed position. Verify the picture and related wrapping shapes in Word and the absence of embedded payloads. If a safe exact route remains unavailable, record the evidence and keep T11 blocked.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T43/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / passive artwork`
- **Claimed At** — `2026-12-19T19:35:35+08:00`
- **Branch / Base SHA / Worktree** — `main` / `84029f5` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main, desktop round trip and Word comparison.
- **Blocker** — None.
- **Next First Action** — Use the typed drawing path for fresh detached documents.
- **Decisions** — Keep only the validated display commands. Rebuild the drawing without embedded parts or escape instructions.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `84029f5 [feat] import and place passive line drawings in editable paragraphs`. The drawing survives reflow with the same display commands. Whole-document comparison passed after the follow-up cell and template work.

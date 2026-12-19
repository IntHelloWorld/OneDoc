# E13-T44 · [feat] Support inline font selection and script hints

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T39` · Unblocks `E13-T11`

## Outcome and scope

Ordinary text uses different Latin and East Asian fonts, even across whitespace. The heading marks and superscript positions passed their local checks, but punctuation widths and a space run still change wrapping and alignment. Support explicit text font choices and script hints across source editing, save, reopen and Word export. Preserve default inheritance, validate names and keep equations separate.

## Acceptance

Exercise spaces, punctuation, direct font choices and mixed emphasis in editable text. Check wrapping, exact glyph positions relative to the paragraph and unchanged default styles on a plain control. Check reset and undo in the editor.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T44/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / inline fonts`
- **Claimed At** — `2026-12-19T18:26:57+08:00`
- **Branch / Base SHA / Worktree** — `task/e13-t44-inline-fonts` / `f75750a` / shared authoring worktree
- **Modified / Uncommitted** — In progress on the task branch.
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the difference with an independent example.
- **Decisions** — Keep the full page acceptance unchanged.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.

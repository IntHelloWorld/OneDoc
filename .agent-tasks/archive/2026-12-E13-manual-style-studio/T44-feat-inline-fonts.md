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
- **Branch / Base SHA / Worktree** — `main` / `1611d32` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` passed on the reviewed task tip and main. Five clean desktop traces, Word glyph and unchanged letter checks.
- **Blocker** — None.
- **Next First Action** — Continue T41 and T45. Check the remaining paragraph shifts and pictures before closing T11.
- **Decisions** — Preserve author-selected run fonts, hints, half-point sizes, spacing and grid flags. Keep unsupported properties out of the document with a diagnostic.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.
- `2026-12-19` — `1611d32 [feat] preserve explicit font slots and spacing in editable runs`. Word matched 34 leading text items on page 7 and all horizontal and relative vertical positions in the expression. Its origin moved from 354.31 to 283.39 pt, matching the source. The baseline remains 18.36 pt low. The full report still has 15 pages against 14 and 1,523,639 differing pixels. The letter remained pixel-identical.

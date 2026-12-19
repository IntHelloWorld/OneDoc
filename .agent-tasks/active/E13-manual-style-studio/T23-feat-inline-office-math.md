# E13-T23 · [feat] Support typed editable inline Office Math

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T22` · Unblocks `E13-T10`

## Outcome and scope

Define an explicit format decision and a bounded ordered inline representation for tokens, radicals, scripts and fractions. Cover Rust and TypeScript models, ODXML, IPC, editing, preview and native DOCX import and emission. Keep the 13 block kinds, existing fixtures and redline order. Reject arbitrary XML and surface unsupported constructs before loss.

## Acceptance

Test cross-language limits, invalid nesting, formula order, surrounding text, whitespace and equation numbers. Verify editing, saving, reopening, changing a variable and exporting through the desktop, followed by a Word edit and reopen. Report baseline and pixel differences independently.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T23/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:28:41+08:00`
- **Branch / Base SHA / Worktree** — `main` / `c779934` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Tier 1 desktop edits, invalid input and cancellation, Word 16.0.20813 edit/reopen, real reimport, and regression exports passed.
- **Blocker** — None.
- **Next First Action** — Verify T24 on the landed native path.
- **Decisions** — Use bounded native inline Office Math. Separate adjacent equations with an unlocked tagged rich-text content control so Word retains both. Word may normalize a minus sign. Keep visual fidelity independent.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.
- `2026-12-19` — Landed `c779934 [feat] edit inline Office Math through ODXML and native Word conversion`. All five native equations survived a Word variable edit, save and reimport with no conversion warnings. No extra text delimiters. T10 remains open. See `.agent-acceptance/2026-12-19-E13-T23/`.

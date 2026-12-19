# E13-T23 · [feat] Support typed editable inline Office Math

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T22` · Unblocks `E13-T10`

## Outcome and scope

Define an explicit format decision and a bounded ordered inline representation for tokens, radicals, scripts and fractions. Cover Rust and TypeScript models, ODXML, IPC, editing, preview and native DOCX import and emission. Keep the 13 block kinds, existing fixtures and redline order. Reject arbitrary XML and surface unsupported constructs before loss.

## Acceptance

Test cross-language limits, invalid nesting, formula order, surrounding text, whitespace and equation numbers. Verify editing, saving, reopening, changing a variable and exporting through the desktop, followed by a Word edit and reopen. Report baseline and pixel differences independently.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T23/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Review the inline model and the format decision with the existing contract fixtures.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.

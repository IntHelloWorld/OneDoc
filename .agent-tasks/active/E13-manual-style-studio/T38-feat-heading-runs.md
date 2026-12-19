# E13-T38 · [feat] Preserve inline formatting within editable headings

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

The first changed line has an upright heading followed by italic text. Expose deliberate formatting of part of a heading through the authoring path. Keep a single plain heading string for structure, numbering and contents. Retain the exact text and mixed runs through save, reopen, editing and Word compilation.

## Acceptance

Test mixed scripts and digits, a rename, numbering, a generated contents entry and a heading without overrides. Check the first line and next baseline in Word. Keep plain headings and legacy documents valid.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T38/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Use a synthetic heading with two upright characters and an italic suffix containing digits. Check direct formatting in Word and plain text in contents, search and numbering.
- **Decisions** — Preserve the full original comparison and the separate changed-document check.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.

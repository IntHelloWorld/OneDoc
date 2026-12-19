# E13-T25 · [feat] Allow deliberate heading layout exceptions

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T17` · Unblocks `E13-T10`

## Outcome and scope

The source uses different spacing for two first-level headings. The second-level label also has a small direct hanging indent difference from its list level. Support deliberate overrides at the appropriate heading or style without changing other occurrences or the numbering sequence. Preserve unset values, explicit zero, useful units and native inherited settings across save, reopen and export. Keep existing files valid. Do not key layout to a title string or item index.

## Acceptance

Verify two same-level headings with distinct spacing, inherited and directly set left and hanging indents, reorder, insert, undo and return to inherited values. Compare the moved label and last heading baseline with the source. Cover both unchanged and changed content in a detached template.

Include targeted tests and the owning specifications. Run `npm run verify`, demonstrate the affected desktop journey, rerender through Word and recheck the letter and course paper. Preserve the Epic’s manual controls, security rules and exact full-document comparison. Keep evidence under `.agent-acceptance/<YYYY-MM-DD>-E13-T25/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Check the direct H2 and the second H1 layout against the Word positions recorded in T17.
- **Decisions** — Use deliberate author choices. Preserve the existing inherited layout when unspecified.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured differences in E13-T17.

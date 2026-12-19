# E13-T25 · [feat] Allow deliberate heading layout exceptions

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T17` · Unblocks `E13-T10`

## Outcome and scope

The source uses different spacing for two first-level headings. The second-level label also has a small direct hanging indent difference from its list level. Support deliberate overrides at the appropriate heading or style without changing other occurrences or the numbering sequence. Preserve unset values, explicit zero, useful units and native inherited settings across save, reopen and export. Keep existing files valid. Do not key layout to a title string or item index.

## Acceptance

Verify two same-level headings with distinct spacing, inherited and directly set left and hanging indents, reorder, insert, undo and return to inherited values. Compare the moved label and last heading baseline with the source. Cover both unchanged and changed content in a detached template.

Include targeted tests and the owning specifications. Run `npm run verify`, demonstrate the affected desktop journey, rerender through Word and recheck the letter and course paper. Preserve the Epic’s manual controls, security rules and exact full-document comparison. Keep evidence under `.agent-acceptance/<YYYY-MM-DD>-E13-T25/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 heading layout`
- **Claimed At** — `2026-12-19T13:09:25+08:00`
- **Branch / Base SHA / Worktree** — `main` / `31c632c` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Tier 1 detached authoring and repeat Word comparisons passed.
- **Blocker** — None.
- **Next First Action** — Continue the illustrated thesis contents and full document validation in T26 and T10.
- **Decisions** — Use explicit reusable paragraph layouts by heading level. Keep inherited and explicit zero distinct. Validate references before changes and again at proposal acceptance.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured differences in E13-T17.
- `2026-12-19` — Landed `31c632c [feat] apply reusable heading layout variants to individual headings`. The academic report now matches on all five pages, with five live links. The second document has six pages and six verified links. The three-page letter and eight-page course paper remained exact. See `.agent-acceptance/2026-12-19-E13-T25/`.

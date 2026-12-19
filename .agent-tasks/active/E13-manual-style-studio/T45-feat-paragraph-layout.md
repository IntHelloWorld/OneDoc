# E13-T45 · [feat] Apply reusable paragraph layouts in body text

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T39` · Unblocks `E13-T11`

## Outcome and scope

The writable region uses several paragraph layouts. One equation line requires exact leading within an otherwise variable-height body. Captions, blank lines and differently indented labels also differ. Let the author explicitly define and choose reusable paragraph layouts in the template. Retain the default path when the author makes no assignment.

## Acceptance

Test explicit zeroes, inherited settings, exact and minimum line heights, paragraph marks, indentation and spacing. Check the effective source values for grid alignment and paragraph properties. Compare the changed lines, adjacent baselines and repagination in Word after detached template reuse.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T45/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / paragraph layout`
- **Claimed At** — `2026-12-19T19:03:10+08:00`
- **Branch / Base SHA / Worktree** — `main` / `4da29a4` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on the reviewed task and main. Tier 1 detached Studio reuse, edits, undo and Word comparisons passed for the targeted paragraphs.
- **Blocker** — None.
- **Next First Action** — Continue T42, T43 and T46 before the complete T11 checks.
- **Decisions** — Keep the full report blocked on page 8. Correct an excessive range of italics in the private recipe.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report follow-up.
- `2026-12-19` — `4da29a4 [feat] apply reusable paragraph layouts to body text and headings`. Detached reuse retained all 26 layouts. Word matched pages 1 through 7, all 24 long table rules and the letter control.

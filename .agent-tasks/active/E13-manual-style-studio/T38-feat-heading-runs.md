# E13-T38 · [feat] Preserve inline formatting within editable headings

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

The first changed line has an upright heading followed by italic text. Expose deliberate formatting of part of a heading through the authoring path. Keep a single plain heading string for structure, numbering and contents. Retain the exact text and mixed runs through save, reopen, editing and Word compilation.

## Acceptance

Test mixed scripts and digits, a rename, numbering, a generated contents entry and a heading without overrides. Check the first line and next baseline in Word. Keep plain headings and legacy documents valid.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T38/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / editable headings`
- **Claimed At** — `2026-12-19T17:48:32+08:00`
- **Branch / Base SHA / Worktree** — `main` / `d2dc471` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` passed on the task and main. Independent review and Tier 1 desktop exports passed. The three-page letter was pixel-exact.
- **Blocker** — None.
- **Next First Action** — Continue the report with T39 and T40. Recheck punctuation and font hints in T11.
- **Decisions** — Retain plain outline text plus synchronized styled runs. Reject changes to rich headings in tracked export before flattening styles.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
- `2026-12-19` — `d2dc471 [feat] preserve inline formatting in editable headings`. Mixed title formatting, rename, numbering and generated contents passed. Both heading baselines and the next body baseline match. The full report remains blocked.

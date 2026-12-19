# E13-T21 · [fix] Reject embedded parts in managed packages and strip stray object markup

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T20` · Unblocks `E13-T10`

## Outcome and scope

Strip malformed standalone object markup in all retained stories, including upper-case and namespace variants. Reject hidden or unreferenced embedded parts before validating, importing, pinning or reusing a managed template. Continue sanitizing supported source Word files explicitly. Do not pass embedded bytes or linked targets to consumers.

## Acceptance

Add negative tests for orphan embedded files, malformed and linked elements, alternate namespaces and missing or external relationships. Distinguish raw managed input rejection from rebuilding a sanitized source. Recheck native equations and the T19 drawing control.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T21/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:11:31+08:00`
- **Branch / Base SHA / Worktree** — `main` / `d21a0c4` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. 365 Rust tests including the new managed-package controls passed.
- **Blocker** — None.
- **Next First Action** — Recheck the original letter, drawing and Word controls before returning to T10.
- **Decisions** — Strip source objects during clean rebuild. Reject embedded parts before reusing a raw managed package.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.
- `2026-12-19` — Landed `d21a0c4 [fix] reject embedded objects before pinning managed Word templates`. Covered orphan parts, retained-story markup and native equation and drawing controls. See `.agent-acceptance/2026-12-19-E13-T21/`.

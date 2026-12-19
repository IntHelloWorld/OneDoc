# E13-T21 · [fix] Reject embedded parts in managed packages and strip stray object markup

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T20` · Unblocks `E13-T10`

## Outcome and scope

Strip malformed standalone object markup in all retained stories, including upper-case and namespace variants. Reject hidden or unreferenced embedded parts before validating, importing, pinning or reusing a managed template. Continue sanitizing supported source Word files explicitly. Do not pass embedded bytes or linked targets to consumers.

## Acceptance

Add negative tests for orphan embedded files, malformed and linked elements, alternate namespaces and missing or external relationships. Distinguish raw managed input rejection from rebuilding a sanitized source. Recheck native equations and the T19 drawing control.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T21/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce both T20 managed-package gaps with inert synthetic data.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.

# E13-T22 · [fix] Report equation losses at editable DOCX import

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T20` · Unblocks `E13-T10`

## Outcome and scope

Report legacy embedded equation loss and possible native formula flattening at the correct source location in the existing conversion review. Distinguish unsupported embedded objects from equations and from ordinary images. Avoid implying that an editable expression is preserved. Never activate linked or embedded objects for identification.

## Acceptance

Verify the existing editable import with synthetic embedded, linked and native equations, surrounding text and a number. Confirm ordinary paragraphs and independent images are unaffected. Inspect the user-visible conversion review.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T22/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:11:32+08:00`
- **Branch / Base SHA / Worktree** — `main` / `587003c` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Tier 1 confirmed the three distinct warnings in Studio.
- **Blocker** — None.
- **Next First Action** — Implement the approved native equation path in T23.
- **Decisions** — Show a source position for lost equations and objects. The direct route needs pre-save confirmation in T23.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.
- `2026-12-19` — Landed `587003c [fix] surface native and embedded equation losses in the Word conversion review`. The desktop review matched native, legacy and other synthetic objects on the correct body children. See `.agent-acceptance/2026-12-19-E13-T22/`.

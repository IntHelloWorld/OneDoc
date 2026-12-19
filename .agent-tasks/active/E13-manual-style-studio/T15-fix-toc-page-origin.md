# E13-T15 · [fix] Calculate printed TOC pages from the actual section origin

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

With retained pages in the same section, printed references counted from the first editable page instead of the section start. Include retained pages, section restarts, continuing numbering and page breaks in page resolution. Derive the origin from the real layout. Do not hard-code a sample offset.

## Acceptance

Test a multi-page retained prefix with a restart and an inline continuation. Compare printed numbers with the visible target pages both before and after repagination. Keep the existing Word field policy.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T15/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the specific T10 observation on a minimal example.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.

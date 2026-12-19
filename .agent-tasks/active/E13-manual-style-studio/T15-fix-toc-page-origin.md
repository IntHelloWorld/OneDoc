# E13-T15 · [fix] Calculate printed TOC pages from the actual section origin

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

With retained pages in the same section, printed references counted from the first editable page instead of the section start. Include retained pages, section restarts, continuing numbering and page breaks in page resolution. Derive the origin from the real layout. Do not hard-code a sample offset.

## Acceptance

Test a multi-page retained prefix with a restart and an inline continuation. Compare printed numbers with the visible target pages both before and after repagination. Keep the existing Word field policy.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T15/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / TOC origin`
- **Claimed At** — `2026-12-19T11:31:25+08:00`
- **Branch / Base SHA / Worktree** — `main` / `32e1b00` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the temporary branch.
- **Last Green Command** — `npm run verify` on branch and main. Word report, extended target, letter and course regression checked.
- **Blocker** — None.
- **Next First Action** — Preserve printed pages while restoring the native linked contents in T16.
- **Decisions** — Use a private origin bookmark in measurement only. Missing or inconsistent restart anchors cannot count as convergence.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `32e1b00 [fix] measure printed contents pages from the native section restart`. The four writable entries print 4 on a five-page report. A heading added on page six prints 5. No measurement bookmark in the final export. Independent review passed. Evidence in `.agent-acceptance/2026-12-19-E13-T15/`.

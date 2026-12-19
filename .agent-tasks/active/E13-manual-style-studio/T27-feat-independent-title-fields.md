# E13-T27 · [feat] Let an author bind one conflicting title result independently

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T26` · Unblocks `E13-T10`

## Outcome and scope

The first page still differs in two title occurrences. Those locations contain different cached results for the same Word TITLE property. Four header parts use the current title. Give the author an explicit per-occurrence choice for a proven simple title result. Preserve all untouched occurrences, nearby formatting and the native header title. Keep unsupported complex fields locked. Do not treat the original cached literal as a default for a new document.

## Acceptance

Exercise distinct values on the cover, shared values in the headers, reload and independent editing. Confirm the earlier literal is absent from the audited template. Prove the first page against both references and test nested fields, stale selections, cancellation and unsafe edits.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T27/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 Word fidelity`
- **Claimed At** — `2026-12-19T14:05:55+08:00`
- **Branch / Base SHA / Worktree** — `main` / `0520dc1` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. The first four pages match both references. Word confirmed all 88 navigation targets and 11 unchanged control pages.
- **Blocker** — None.
- **Next First Action** — Compare refreshed contents geometry in T28 and repeat body layout in T29.
- **Decisions** — Only an explicit selection converts an eligible TITLE cache into its own field. Leave the running TITLE instruction untouched. Word displayed the current header values in both documents. A manual refresh of those headers was not part of this check.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `0520dc1 [feat] bind individual Word title results to independent fields`. The author and two separate cover results changed independently. All four running titles showed the entered value. The 5,654 differing pixels on page one fell to zero. Both 18-page references still differ from the 20-page export starting on page five. See `.agent-acceptance/2026-12-19-E13-T27/`.

# E13-T30 · [feat] Separate an outline level from paragraph and heading formatting

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T29` · Unblocks `E13-T10`

## Outcome and scope

The first displaced body baseline on page seven is 11.04 pt high. Five second-level entries have different spacing, alignment or keep behavior. Two are ordinary paragraphs with a directly assigned outline level and bold type. Mapping them to the shared heading style changes page flow and removes the bold from the corresponding contents labels. Extend the existing manual style choices and semantic document path so an author can express these distinctions without an original paragraph or a fixed title string. Preserve the existing heading numbering and outline contracts.

## Acceptance

Exercise all five variants, including exact lines, before-lines spacing, a justified heading, direct outline levels and a hard break after an outline paragraph. Verify changes of text and order, contents weight and targets, preservation through save and reopen, and the page-seven baseline. Check both the editable and fixed headings. Recheck the existing heading layout and short contents cases.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T30/`.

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

# E13-T31 · [feat] Retain authored blank paragraphs and their spacing through import and export

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T29` · Unblocks `E13-T10`

## Outcome and scope

The semantic import omitted 30 nondecorative blank paragraphs. Replaying them explicitly still produces 31 in the document because the table compiler appends an extra spacer. The reference mixes 18 blanks at exact 20 pt, six with 1.5 lines and six with default spacing. Cover mixed alignment and physical or character indentation. Distinguish the author's paragraph from table spacing. Preserve the intended break and paragraph treatment without changing the block ledger or redline order.

## Acceptance

Check leading, adjacent, internal and final blanks, post-table paragraphs with and without a following authored gap, explicit page breaks and the three line rules. Verify 30 equivalent gaps in the illustrated case, no duplicate after the table, stable legacy behavior where applicable and the existing profile-less fixtures.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T31/`.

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

# E13-T14 · [fix] Preserve inherited stories when the writing range starts inside a native section

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

An academic export replaced the inherited PAGE footer on three pages with empty parts. An earlier section break in the fixed prefix is not sufficient to identify a new editable section. Distinguish a continuing native section from a boundary requiring isolation. Respect explicit overrides and native page starts. Keep anti-bleed safeguards at genuine independent boundaries.

## Acceptance

Cover the default, first and even stories, an inherited page field after an earlier section break, explicit overrides and isolated cover sections. Check the report footer on each affected page, the course paper and the letter. Update the section assembly contract.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T14/`.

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

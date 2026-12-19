# E13-T14 · [fix] Preserve inherited stories when the writing range starts inside a native section

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

An academic export replaced the inherited PAGE footer on three pages with empty parts. An earlier section break in the fixed prefix is not sufficient to identify a new editable section. Distinguish a continuing native section from a boundary requiring isolation. Respect explicit overrides and native page starts. Keep anti-bleed safeguards at genuine independent boundaries.

## Acceptance

Cover the default, first and even stories, an inherited page field after an earlier section break, explicit overrides and isolated cover sections. Check the report footer on each affected page, the course paper and the letter. Update the section assembly contract.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T14/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / native section inheritance`
- **Claimed At** — `2026-12-19T11:25:56+08:00`
- **Branch / Base SHA / Worktree** — `main` / `24a25e4` / main checkout
- **Modified / Uncommitted** — None. Code landed and temporary branch deleted.
- **Last Green Command** — `npm run verify` on both the task tree and main. Independent review passed.
- **Blocker** — None.
- **Next First Action** — Verify the printed TOC origin in T15. Keep T10 blocked for the remaining issues.
- **Decisions** — A retained paragraph or table in the slot section preserves inherited stories. Independent boundaries remain isolated.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `24a25e4 [fix] preserve inherited Word stories within a manually selected section`. Nine targeted tests cover nested controls, stale selections, linked stories and native starts. Full verification and independent review passed. All 224 footer differences disappeared, with exact letter and course paper matches. Evidence in `.agent-acceptance/2026-12-19-E13-T14/`.

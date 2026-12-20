# E14-T16 · [feat] Show complete examples and the real starting document

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T14`, `E14-T15` · `task/E14-T16-word-proof`

## Outcome and scope

Connect the same Studio surface to two Word proofs. Include complete examples and representative values in one. Use the exact document creation path in the other. Recompute linked contents, numbering, section pagination and field results independently. Keep optional original comparison separate.

Switching overlays only changes display. Changing proof content invalidates layout. Show engine, freshness, retry and progress. Preserve a valid reading position, keep old pages visible during refresh and discard late results. A missing engine must never appear as verified Word layout.

## Acceptance

- Compare the clean proof with a newly created and independently exported document. Verify the complete proof contains all sample types and the clean proof includes none. Check different page counts, TOC links and page labels for a sample chapter.
- Exercise mark toggles, switching while rendering, cancellation, missing Word, retry, reopen without the original and return to editing. Confirm no history pollution or nonprinting overlays in either export.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare the existing Studio preview builder to the actual new-document and Word export paths, including field update policies.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T16.

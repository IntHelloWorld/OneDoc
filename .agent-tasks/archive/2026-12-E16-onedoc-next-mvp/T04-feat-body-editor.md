# E16-T04 · [feat] Edit, restyle and reopen a document without AI

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A4 · Depends on `E16-T03`

## Scope

Connect the document list, outline and editor to the template library. Start empty. Edit and reorder complete blocks, change a role or heading level, work with lists, regular tables, local images and captions, and support undo and redo. Provide plain text and limited Markdown paste with visible correction of imported structure.

Keep document content independent of the chosen template. Save a stable copy of the effective settings or an equivalent durable version reference. Preserve assets on reopen. Updating a library template is independent of restyling an existing document.

## Acceptance

- With AI disabled, paste plain text and Markdown, including an unsupported construct. Account for all source text. Correct one heading and check the outline and numbering after move, undo and redo.
- Insert a local image, edit a table and change both captions. Switch templates twice and compare the content, image bytes and previews. No AI request or silent content change is allowed.
- Save and reopen after restart with the original image moved and the library template changed. Verify stable output until an explicit template change. Test a failed save and an unsaved close.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T18:31:58.1315609+08:00
- **Branch / Base SHA / Worktree** — main / 2d7eba1 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Add reviewed model proposals in E16-T05 without changing the manual editing path.
- **Decisions** — Save the effective template and original image in a versioned local document. A template update needs an explicit reapplication. Validate IDs and revisions inside the library lock on each bounded Windows replacement attempt.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A4. Planning only.
- `2026-12-28` — `2d7eba1 [feat] Edit and reopen local drafts with inline images and reusable styles`. A4 passed on a fresh desktop and after restart. Fourteen ordered blocks, text including whitespace, pasted markup and embedded image bytes survived a library update and removal of the source image. Word matched five preview pages at 144 dpi. Failed replacement, unsaved close, keyboard history, malformed image and stale updates passed. Both verification gates and independent review passed.

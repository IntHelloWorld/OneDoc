# E14-T31 · [feat] Keep starting content and remove author-only examples

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T30` · `task/E14-T31-hybrid-proofs`

## Outcome and scope

For editable content let the author keep a starting value or mark it as an example to clear when creating a document. Use the complete example view and the new-document view to show the result before saving. Keep approved fixed instructions visible in both views.

## Acceptance

- Reopen a template containing a kept value and an author-only example. The complete view retains the example. The starting view matches a newly created independent document, including empty styled writing positions.
- Verify with distinctive text and image markers that examples and their private assets never enter the writing snapshot, working files, history, recovery, search, Agent context or exports. Keep shared live resources. If sample removal cannot be verified, prevent publication and preserve the draft.
- Create two instances. Filling the first must leave the second and the master unchanged. Defer advanced example rules and new preview modes.

Tier 1. Run focused checks and a fresh `npm run verify`. Exercise the affected workflow in `npm run tauri dev` with an isolated profile, screenshots, transition frames and console and IPC checks. Keep evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T23:00:56+08:00
- **Branch / Base SHA / Worktree** — main / c3d8036 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on c3d8036, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep writable content by default. Mark or restore complete items within one writable span. Retain the master and its examples separately from clean instances and keep shared assets with live references.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Scoped the two previews to retained starting content and isolated examples. Removed the former dependency on resolving cases 2 and 6.
- `2026-12-27` — Landed `c3d8036 [feat] Keep author examples out of new documents from native Word templates`. Tier 1 passed at `.agent-acceptance/2026-12-27-E14-T31/ExampleB`. The real Studio prints for both modes matched across library reopen. The starting proof and both fresh Word exports matched at 144 dpi. The private picture and both author values were absent from the detached packages, search, Agent tools, history, recovery and export. Restoring a draft after a controlled restart preserved the live image and edits. A sibling started with the original field value and styled blank. The exclusive name collision was handled without overwriting the first instance. Workspace search still skips multi-body archives. In-document search found live text. Independent review passed.

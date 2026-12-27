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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare both previews and an actual new document from one template with a kept instruction, an example paragraph and a fillable cell.
- **Decisions** — Keep or clear is the only new choice. Privacy checks cover every writing route.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Scoped the two previews to retained starting content and isolated examples. Removed the former dependency on resolving cases 2 and 6.

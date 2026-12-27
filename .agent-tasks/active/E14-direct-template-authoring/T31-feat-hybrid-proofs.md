# E14-T31 · [feat] Separate examples and verify both hybrid proofs

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T28`, `E14-T29` · `task/E14-T31-hybrid-proofs`

## Outcome and scope

Allow author-only samples in a hybrid master. Generate complete and starting proofs from their actual inputs. Strip sample-only text, cached values, private parts, previews and relationships from the writing projection. Keep live shared resources. Check that authoring and writing revisions and identity remain distinct through reopen, recovery and export.

## Acceptance

Use distinct text and binary sentinels, a shared image, cross-section references and a linked name. Verify all Agent, workspace, recovery, preview and export paths. A failure must prevent publication and retain the draft. Verify fresh pages after changes in either view.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare a mixed native and editable example with its projected starting document.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.

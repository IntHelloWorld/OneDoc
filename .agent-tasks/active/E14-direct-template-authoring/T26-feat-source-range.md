# E14-T26 · [feat] Choose a writing range before conversion

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T25` · `task/E14-T26-source-range`

## Outcome and scope

Offer a source-first action in the existing Studio, including on a document that cannot be fully converted. Load the checked Word page without submitting an ordinary authoring request first. Keep unmarked direct authoring and existing library sessions. Let the author mark a complete contiguous range and review the proposed fixed material on both sides. Preserve the original when cancelled. Treat the selection only as intent until native validation.

## Acceptance

Use visible controls, real page hits and the paragraph strip. Exercise a supported input and an input with unsupported ordinary content outside the selection. Cover whole tables, reverse drag, view or source switches, late responses, stale selection, unsupported boundaries, no inferred lock and no accidental full save. Reference pages never become an edit or publish authority. T27 owns native validation and publication.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace the pinned source session, measured origins, selection state and save guards.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.

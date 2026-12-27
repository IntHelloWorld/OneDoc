# E14-T26 · [feat] Choose a writing range before conversion

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T25` · `task/E14-T26-source-range`

## Outcome and scope

Offer a source-first action in the existing Studio, including on a document that cannot be fully converted. Load the checked Word page without submitting an ordinary authoring request first. Keep unmarked direct authoring and existing library sessions. Let the author mark a complete contiguous range and review the proposed fixed material on both sides. Preserve the original when cancelled. Treat the selection only as intent until native validation.

## Acceptance

Use visible controls, real page hits and the paragraph strip. Exercise a supported input and an input with unsupported ordinary content outside the selection. Cover whole tables, reverse drag, view or source switches, late responses, stale selection, unsupported boundaries, no inferred lock and no accidental full save. Reference pages never become an edit or publish authority. T27 owns native validation and publication.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T17:34:02+08:00
- **Branch / Base SHA / Worktree** — main / cf1947a / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on cf1947a, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Landed `cf1947a [fix] Enforce reference-only sessions and strict native bookmark pairing`. Tier 1 on the final commit verified a two-section source with an unsupported field, a complete table and a supported three-paragraph input. Real page hits, reverse dragging on the page and strip, keyboard extension, source switches and cancellation issued no save. Both gate runs and the final desktop checks passed. The local driver retried a selector for the paragraph mode. Evidence under `.agent-acceptance/2026-12-27-E14-T26/reviewB/`.

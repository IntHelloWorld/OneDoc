# E14-T29 · [feat] Interleave native material and independent writing spans

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T34` · `task/E14-T29-hybrid-regions`

## Outcome and scope

Support several disjoint ranges on the same canvas, including fixing a selection, opening only selected regions, resize, release and undo. Reuse stable E12 ownership and permission rules with a versioned representation for native spans. Preserve existing single and multi-body readers. Reject unsupported releases without loss. Track physical sections separately from write targets.

## Acceptance

Open, review, save, detach, reorder on each side of a fixed native statement and recover. Check cross-owner rejection on all human and Agent operations, restoration after undo, stale generation and older readers. Normal Word reflow may move a protected span. Verify both sides after a long edit.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Exercise a native statement separating two supported writing spans in one section.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Split ordered source conversion into T34. T29 retains the native middle fragment, versioned master and snapshot, owner binding, range editing and all desktop acceptance. Use an initial three-paragraph source with a fixed struck-through instruction between two ordinary writing spans. Verify both proofs and the export contain one original instruction. Reject a release that would lose its formatting.

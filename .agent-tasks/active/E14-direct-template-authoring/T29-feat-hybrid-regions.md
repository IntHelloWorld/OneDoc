# E14-T29 · [feat] Write in separate regions around fixed Word content

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T34` · `task/E14-T29-hybrid-regions`

## Outcome and scope

Allow the author to choose two or more non-overlapping writing regions on the same page or on different pages. Show which content stays fixed, support correction before confirmation and undo the whole change together. Use [T34](./T34-feat-ordered-spans.md) for ordered conversion and the E12 owner rules for independent writing. Keep unselected material in the native package, including an instruction between the writing regions.

## Acceptance

- Start with two editable paragraphs around one fixed struck-through instruction in the same section. Use similar text on both sides so that text matching cannot confer permission. Display the instruction once in each preview and export.
- Save, detach, reopen and lengthen either side. Allow the instruction to move with pagination while preserving its formatting and order. Keep physical section boundaries independent of ownership.
- Check target identity and revision on edit, Agent review, undo, redo and recovery. Reject cross-owner changes, unsupported releases, stale selection and incompatible readers without partial writes. Version new package semantics explicitly. Preserve unmarked and single-slot readers.
- Keep advanced arrangement, automatic region inference and new ordinary block types outside this task.

Tier 1. Run focused checks and a fresh `npm run verify`. Exercise the affected workflow in `npm run tauri dev` with an isolated profile, screenshots, transition frames and console and IPC checks. Keep evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T21:10:02+08:00
- **Branch / Base SHA / Worktree** — main / ef1c0da / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on ef1c0da, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the single-span and unmarked readers. Reserve native field binding and sample handling for T30 and T31.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Split ordered source conversion into T34. T29 retains the native middle fragment, versioned master and snapshot, owner binding, range editing and all desktop acceptance. Use an initial three-paragraph source with a fixed struck-through instruction between two ordinary writing spans. Verify both proofs and the export contain one original instruction. Reject a release that would lose its formatting.
- `2026-12-27` — Focused the MVP on selecting, protecting and reusing independent writing regions. Deferred advanced rearrangement.
- `2026-12-27` — Landed `ef1c0da [feat] Author separate writing regions around fixed Word content`. Ordered disjoint ranges now produce a checked v5 master and a detached native-regions writing snapshot. Verified cancellation, adjacency refusal, independent edits, undo, redo and cross-page selection. The fixed struck-through instruction appeared once and moved from page one to page two after expansion. Exports before and after reopen matched across all parts and every rendered pixel. The styleless synthetic input showed different font metrics in converted writable text. Retained native markup matched. See `.agent-acceptance/2026-12-27-E14-T29/acceptance.md` for desktop evidence.

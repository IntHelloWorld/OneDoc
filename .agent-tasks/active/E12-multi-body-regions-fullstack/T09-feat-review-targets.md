# E12-T09 · [feat] Keep partial and chained reviews bound to their original targets

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T08` · `task/E12-T09-review-targets`

## Outcome and scope

Carry the trusted document, snapshot, ownership and revision through `docDiff.ts`, `diffSlice.ts` and review actions. Distinguish the committed base from a pending proposal. Check proposed blocks, title and fields together. Revalidate each selected result and the remaining proposal before publishing either. Never infer a new target from the nearest matching paragraph.

Define the review lifecycle in [Frontend and State](../../../docs/architecture/FRONTEND_AND_STATE.md). Use the existing `applyAgentProposal` action with synthetic proposals to exercise the review UI. Keep protocol and tool execution in T14.

## Acceptance

- Propose distinct legal changes to duplicate paragraphs on opposite sides. Accept one, reject the other, undo and reopen. Repeat with accept-all, reject-all, a linked field and a second proposal built on the first.
- Attempt a cross-lock replacement, a split that breaks a linked operation and a stale accept after undo to equal text, disk replacement, reflow with a changed revision or file switch. Refuse the entire invalid action with no change to the remaining review, selection, history or assets.
- Exercise the review controls and verify the displayed destination agrees with the applied block. Preserve ordinary unprotected review behavior.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace how the current diff selects its base, normalizes IDs, commits one entry and recalculates the remainder.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T09.

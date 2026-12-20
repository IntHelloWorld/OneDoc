# E12-T09 · [feat] Align tracked revisions within each verified owner

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T07` · `task/E12-T09-tracked-export`

## Outcome and scope

Start from the validated pending review in `lintAndExportSlice.ts`. Recheck the T06 review base and proposal after the destination picker returns. In `commands/docx.rs` and `docx_patcher/{redline,alignment}.rs`, validate both revisions and their ordered emission evidence before any substitution or alignment. Limit matching, including similarity-based matching after IDs change, to the same authorized owner. Preserve protected content exactly once and respect the approved treatment of generated fields and permitted values.

Use the approved [tracked export contract](../../../docs/adr/0009-lossless-docx-patcher-and-redline.md) and update [Style and OOXML](../../../docs/specs/STYLE_AND_OOXML.md). Keep unsupported formatting or structural changes explicit.

## Acceptance

- Change identical text on both sides, replace it with fresh IDs, reorder within a span and insert or delete beside the lock. Include a table, caption and multiple physical children. Check revisions against expected owner and positions in XML and Word.
- For supported changes, accepting all revisions yields the edited logical result and rejecting all restores the baseline. Check fixed instructions, assets, field hosts and section properties in both. No revision may migrate across the lock.
- Refuse a stale base, changed policy, ambiguous correspondence or incompatible partition before replacing output. Exercise existing single-slot tracked cases unchanged.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Locate global matching fallbacks and compare their inputs to T07 ownership evidence for both revisions.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T13.
- `2026-12-20` — Renumbered this scope as E12-T09 in the revised plan.

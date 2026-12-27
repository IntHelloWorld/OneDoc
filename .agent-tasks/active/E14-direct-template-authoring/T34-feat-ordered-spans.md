# E14-T34 · [feat] Convert ordered source spans as one transaction

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T27` · `task/E14-T34-ordered-spans`

## Outcome and scope

Validate separated, ordered ranges against one pinned source and one boundary report. Share that evidence with the current single-slot path. Convert selected children in one import with a shared layout, media and cache budget. Return distinct block groups in source order. Keep unselected content out of the ordinary converter. Publishing an interleaved package and enabling new selections in Studio belong to T29.

## Acceptance

Reject empty, adjacent, unordered, overlapping and out-of-bounds requests, split bookmarks and partial contents fields. A later failure cannot publish earlier blocks, style changes or cached rows. Exercise identical visible text on opposite sides, a struck-through fixed paragraph that cannot be edited, grouped contents and late invalid input. Confirm the existing shell still requires a single range and the unmarked path still converts the whole body.

Tier 0. Run focused Rust tests, `npm run verify:changed` and a fresh `npm run verify` with independent review. No new IPC, document format, UI control or ordinary editor feature.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T19:41:39+08:00
- **Branch / Base SHA / Worktree** — main / cd8bbdc / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on cd8bbdc, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the existing single-slot and unmarked workflows. Do not admit a multi-span package through an old reader.

## 进度日志（追加写）

- `2026-12-27` — Separated the backend conversion work from T29.
- `2026-12-27` — Landed `cd8bbdc [feat] Convert ordered Word writing spans atomically against one checked source`. Verified 63 focused tests, targeted checks and a clean full run. One checked source now yields ordered groups with shared media limits and atomic layout and cache updates. A separate single-slot desktop regression on case 3 preserved all 83 fixed children, eight pages with zero changed pixels at 144 DPI and eleven pages after expansion with the final section numbered 1 through 3. The corresponding export parts matched the T28 run byte for byte after decompression. See `.agent-acceptance/2026-12-27-E14-T34/acceptance.md`. Keep multi-region publication and authoring in T29.

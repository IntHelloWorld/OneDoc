# E14-T33 · [feat] Retain native formatting and live page numbers in a single section

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T27`, `E14-T32` · `task/E14-T33-native-page`

## Outcome and scope

Use case 1 and the T32 interval `[26,27)`. Preserve the fixed paragraph indentation, paragraph borders and table look through the source, master, detached snapshot and compiled document. Keep the section's footer relationship and live PAGE field. Validate each supported property on both import and reopen. Check the unchanged Word output before widening the same path to other section and story combinations. No conversion of those fixed properties into ordinary editor blocks is required.

## Acceptance

Verify the live page number and retained styles in a standalone document created after the source has been removed. Compare the three original pages and unchanged replay in Word at 144 DPI and check the fixed XML and live page field after a paginating edit. Reject inconsistent or unsafe style, part, relationship and field references before persistence and on reopen.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T18:38:58+08:00
- **Branch / Base SHA / Worktree** — main / 6297c94 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 6297c94, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Split the single-section example from T28 for independent desktop and Word verification. Retain the multi-section and six-source gates.
- `2026-12-27` — Landed `6297c94 [feat] Preserve native paragraph and table formatting with live Word page footers`. The first original passed with the reviewed span [26,27). Removed the working copy from the source location, published, reopened the library master, changed the paragraph from 48 to 1,976 characters and created two detached documents. The two exports and their snapshots retained 51 fixed children, the terminal section and the live PAGE story. The XML declaration changed only in quote syntax. Word repeat and unchanged replay matched all three pages at 144 DPI with zero changed pixels. The longer draft produced seven pages numbered 1 through 7. All 145 IPC responses succeeded with no reported console errors. Evidence is local under `.agent-acceptance/2026-12-27-E14-T33/`. Continue cross-section work in T28.

# E14-T33 · [feat] Retain native formatting and live page numbers in a single section

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T27`, `E14-T32` · `task/E14-T33-native-page`

## Outcome and scope

Use case 1 and the T32 interval `[26,27)`. Preserve the fixed paragraph indentation, paragraph borders and table look through the source, master, detached snapshot and compiled document. Keep the section's footer relationship and live PAGE field. Validate each supported property on both import and reopen. Check the unchanged Word output before widening the same path to other section and story combinations. No conversion of those fixed properties into ordinary editor blocks is required.

## Acceptance

Verify the live page number and retained styles in a standalone document created after the source has been removed. Compare the three original pages and unchanged replay in Word at 144 DPI and check the fixed XML and live page field after a paginating edit. Reject inconsistent or unsafe style, part, relationship and field references before persistence and on reopen.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Reproduce case 1 with the reviewed paragraph and map the fixed formatting and PAGE footer dependencies before verifying the detached edit.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Split the single-section example from T28 for independent desktop and Word verification. Retain the multi-section and six-source gates.

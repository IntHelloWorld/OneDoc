# E14-T30 · [feat] Fill approved text and existing cells

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T29` · `task/E14-T30-native-fields`

## Outcome and scope

Allow an author to mark a short text value or one existing table cell for plain text filling. Provide a readable field name. Reuse the existing field and cell permission checks with native regions. Keep surrounding text, run formatting, cell structure and fixed labels in Word.

## Acceptance

- Fill one text occurrence and one approved table cell manually. Verify the same permissions for an Agent proposal and its acceptance. Reopen a new instance and check the exported values and surrounding layout.
- Reject an edit spanning a fixed label, a neighboring cell, a continuation of a merge, an unauthorized column or a stale target. Keep the previous document intact. Support cancellation and undo.
- No new row generation, cross-location synchronization, calculated fields or table design tools. Preserve existing capabilities for templates that already use them.

Tier 1. Run focused checks and a fresh `npm run verify`. Exercise the affected workflow in `npm run tauri dev` with an isolated profile, screenshots, transition frames and console and IPC checks. Keep evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T22:05:47+08:00
- **Branch / Base SHA / Worktree** — main / ce9d07a / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on ce9d07a, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Grant one named, single-line change per checked text position or whole origin cell. Retain the surrounding native Word XML and distinguish same-name fields and approval locations. No new links, repeating rows or calculations.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Reduced new work to basic text and cell filling with the same permissions for human and Agent edits.
- `2026-12-27` — Landed `ce9d07a [feat] Bind independent text and cell fields in protected native Word regions`. Tier 1 passed at `.agent-acceptance/2026-12-27-E14-T30/EntryC`. Manually set and cleared text, a merged origin and a blank cell. Verified examples, initial values, cancel, undo and redo. The live webview exercised deterministic Agent discovery, rejection, stale revision, approval and mixed-write refusal. Word kept the other cells, fixed runs and both writing positions. Reopening produced identical entries and one identical Word-rendered page. Independent review passed. The unrelated credential-alias test passed on isolated retry and both subsequent full runs.

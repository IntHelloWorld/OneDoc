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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Mark a text value and an existing cell in a small fixed form, then check them independently after reopen.
- **Decisions** — Only declared text locations may change inside a fixed region. Defer extending pattern rows and linked values to the native path.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Reduced new work to basic text and cell filling with the same permissions for human and Agent edits.

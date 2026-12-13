# E13-T07 · [feat] Select source text and manage field occurrences

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T04`, `E13-T06` · `task/E13-T07-field-editor`

## Outcome and scope

A click on A or the tree locates the fixed paragraph or cell in `当前片段`. Show the exact part, context and original text. Allow selecting part of a string or all text, entering a name, explicitly creating, changing or removing a field. Show what will change before confirmation. Use source character offsets, never the PDF text layer. Handle repeated substrings, split runs and non-BMP characters. Reject invalid selections with specific guidance.

Keep user-facing labels separate from validated field keys. Preserve existing key constraints. When the author deliberately reuses a key, explain shared values and affected locations before confirmation. Do not propose candidates or pre-bind repeated names. The `填写项` tab groups by key with counts and each occurrence individually navigable. Clarify whether editing a single occurrence or all linked definitions.

Offer a cell picker when a click identifies only the table. Show section, first/even/shared scope and lock information before header/footer changes. Prevent marking excluded or writable body text as fixed. Show affected or unresolved positions after re-zoning or external-copy reload. Do not expose trial input, demo values or test-document controls.

## Integration points

Review `StudioFixedZoneFieldsPanel`, `FixedZoneTextSelector`, `fixedZoneSelectorModel`, `GlobalFieldsInventoryView`, `StudioInspectorPanel`, `FixedZoneReloadDiffModal` and T06's field operations. Reuse the existing locked-scope checks and modal focus behavior. Update frontend and any affected style specs.

## Acceptance

Mark only the year in a date with multiple identical runs, preserving month, day, punctuation and formatting. Verify explicit key reuse across two locations, cancel, rename, unlink one, remove and undo. Exercise a shared header, locked footer, ambiguous table and excluded range. Verify that the inventory and B refresh agree without modifying A.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T07/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Start from the date cell in 08. Verify that selecting the four year digits targets the expected original-text range in the right inspector.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T07 from design 08 and the manual authoring brief.

# E13-T06 · [feat] Keep field edits reversible across range changes

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T03` · `task/E13-T06-field-draft`

## Outcome and scope

Stage explicit creates, key or label changes, removals and their inverses in the draft. A library edit must not write through to a stored template during selection, preview or cancel. Use the source snapshot, revision, actual text, occurrence and part to validate changes. Keep the same authoritative edits for inspection, rendering and saving. No speculative candidate writes.

Preserve unaffected fields when ranges, exclusions or attached sources change. Report affected locations before confirmation. Keep recoverable edits in the session when their blocks leave the fixed area, exclude them from output, and restore only on verified source identity. Require explicit remapping on ambiguity. Reject stale operations, paired branch inconsistencies and revision conflicts instead of guessing or partially applying them.

Undoing a new field restores the exact selected literal and formatting. Removing a previously saved key with no recoverable literal requires an explicit replacement decision. Never reconstruct discarded private text or store the original Word package to support undo. Keep transaction boundaries consistent for shared keys, linked headers, reset, cancellation and history replay.

## Integration points

Review `useStudioFixedZoneFields`, `commands/template_studio_fields.rs`, `render_service/studio_session.rs`, `template_pkg/field_rewriter.rs`, field anchors, Rust/TS DTOs and typed wrappers. Check the existing rewrite operation's capabilities before extending it. Synchronize IPC, frontend and OOXML specs including parity checks for any changed contracts.

## Acceptance

Use targeted Rust and frontend tests for mark → rezone → undo → refresh → save, deletion after reopen, repeated literals, paired markup, stale shell or revision, simultaneous session targets and failed batches. Inspect the library before and after discard and prove that it remains byte-identical until explicit save.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T06/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Compare the session-specific rewritten shell with the direct library rewrite branch. Trace what happens when the zone key changes after a field edit.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T06 from design 08 and the manual authoring brief.

# E13-T07 · [feat] Mark and revise fields without changing the source

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T04` · `task/E13-T07-field-editor`

## Outcome and scope

A click on A or the tree locates the fixed paragraph or cell in `当前片段`. Show the exact part, context and original text. Allow selecting part of a string or all text, entering a name, explicitly creating, changing or removing a field. Show what will change before confirmation. Use source character offsets, never the PDF text layer. Handle repeated substrings, split runs and non-BMP characters. Reject invalid selections with specific guidance.

Keep user-facing labels separate from validated field keys. Preserve existing key constraints. When the author deliberately reuses a key, explain shared values and affected locations before confirmation. Do not propose candidates or pre-bind repeated names. The `填写项` tab groups by key with counts and each occurrence individually navigable. Clarify whether editing a single occurrence or all linked definitions.

Offer a cell picker when a click identifies only the table. Show section, first/even/shared scope and lock information before header/footer changes. Prevent marking excluded or writable body text as fixed. Show affected or unresolved positions after re-zoning or external-copy reload. Do not expose trial input, demo values or test-document controls.

### Reversible field transactions

Stage explicit creates, key or label changes, removals and their inverses in the draft. A library edit must not write through to a stored template during selection, preview or cancel. Use the source snapshot, revision, actual text, occurrence and part to validate changes. Keep the same authoritative edits for inspection, rendering and saving. No speculative candidate writes.

Preserve unaffected fields when ranges, exclusions or attached sources change. Report affected locations before confirmation. Keep recoverable edits in the session when their blocks leave the fixed area, exclude them from output, and restore only on verified source identity. Require explicit remapping on ambiguity. Reject stale operations, paired branch inconsistencies and revision conflicts instead of guessing or partially applying them.

Undoing a new field restores the exact selected literal and formatting. Removing a previously saved key with no recoverable literal requires an explicit replacement decision. Never reconstruct discarded private text or store the original Word package to support undo. Keep transaction boundaries consistent for shared keys, linked headers, reset, cancellation and history replay.

## Integration points

Review `StudioFixedZoneFieldsPanel`, `FixedZoneTextSelector`, `fixedZoneSelectorModel`, `GlobalFieldsInventoryView`, `StudioInspectorPanel`, `FixedZoneReloadDiffModal` and the session field operations. Reuse the existing locked-scope checks and modal focus behavior. Update frontend and any affected style specs. Review `useStudioFixedZoneFields`, `commands/template_studio_fields.rs`, `render_service/studio_session.rs`, `template_pkg/field_rewriter.rs`, field anchors, Rust/TS DTOs and typed wrappers. Check the existing rewrite operation's capabilities before extending it. Synchronize IPC, frontend and OOXML specs including parity checks for any changed contracts.

## Acceptance

Exercise three distinct targets from the baseline. Allow an underlined all-space span without trimming it away, a truly empty merged cell through an explicit cell insertion point, and just one of two identical values in different rows. Confirm removal and undo restore the exact original formatting. Verify completion after delayed marking.

Mark only the year in a date with multiple identical runs, preserving month, day, punctuation and formatting. Verify explicit key reuse across two locations, cancel, rename, unlink one, remove and undo. Exercise a shared header, locked footer, ambiguous table and excluded range. Verify that the inventory and draft payload agree without modifying A.

Use targeted Rust and frontend tests for mark → rezone → undo → prepare preview and save requests, deletion of a stored field, repeated literals, paired markup, stale shell or revision, simultaneous session targets and failed batches. Inspect the library before and after discard and prove that it remains byte-identical. T08 owns the integrated preview, save and reopen checks.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T07/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 reversible field drafts`
- **Claimed At** — `2026-12-18T14:47:58.388Z`
- **Branch / Base SHA / Worktree** — `task/E13-T07-field-editor` / `ff0376e` / OneDoc-E13-Studio
- **Modified / Uncommitted** — 75 code, test and SSOT files staged in the task worktree at tree `9c4c06c9cac4696aa24d4031a8789049bc6e01e6`. No task code commit or push. Verified local backup and resume notes in `.agent-acceptance/2026-12-18-E13-T07/` (`T07-checkpoint.patch`, `T07-manifest.txt`, `resume.md`).
- **Last Green Command** — `npm run test:sidecar` after type checking and 521 frontend tests. All 33 Sidecar tests and the RPC smoke passed. Targeted Rust tests and Clippy passed separately.
- **Blocker** — Paused at the user's request after `npm run verify` stopped during `test:integration`. The harness emits duplicate `openStudioDraftSession` exports for the TypeScript overloads. 36 of 53 passed, 17 failed. See `verify-branch.log` in the local evidence directory.
- **Next First Action** — Resume the staged worktree without applying its backup again. Check `tests/integration/helpers/agentEngineHarness.mjs:93-99` and `src/lib/tauri/studioApi.ts`. Generate one stub per name, rerun integration and the full gate, rebase onto main and obtain independent final review before landing.
- **Decisions** — Use complete field plans on immutable Word and library sessions with separate field and disk revisions. Hold inactive locations locally until their identities can be verified. Keep T08 pending.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T07 from design 08 and the manual authoring brief.
- `2026-12-18` — Joined field editing and field transactions under a single reversible user operation.
- `2026-12-18` — Paused after the verification run. Desktop checks covered seven source copies, partial dates, key reuse and unlinking, undo, exclusions, a 21-space run, empty merged cell, repeated rows, shared headers and locked footers. Audit, preview and discard left the saved library byte-identical. Recorded 79 PNGs and 2392 transition frames with no unexpected console or IPC errors. See `.agent-acceptance/2026-12-18-E13-T07/report.md`. Integration and final review remain open.

# E13-T09 · [feat] Save a clean template and create a real document

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T07`, `E13-T08` · `task/E13-T09-template-delivery`

## Outcome and scope

Bind the primary action to its explicit destination. Create a new template from Word, edit or save a copy in the library, or apply current-document changes only after the correct confirmation. Preserve built-in protection and unsaved-exit behavior. A complete template requires one legal range. Style-only does not. Prevent unresolved field conflicts, stale revisions and accidental destructive replacement.

Persist the current validated draft, including the exact range, exclusions, field edits, numbering, native layout and styles. A pending preview is not the saved state. Tell the author when the visible preview is older and allow an explicit refresh or save of the latest settings. Cancel and errors retain the draft. Guard against a save completing for another session.

Use the clean library shell and existing `.odtpl` budget, metadata and export-only audit paths. No embedded original package, removed body or excluded content, preview-only samples or selection overlays. On reopen honor persisted fields and slot even without the original. Reattach a source only on explicit request, retain manual settings and require reconciliation for mismatched fields or ranges. Preserve Word/WPS edit-copy reload and conflict reporting.

## Integration points

Review `useStyleStudioActions`, `useStudioAttachExemplar`, `SaveAsTemplateModal`, `studioDocCreateService`, `commands/template_studio.rs`, `template_studio_export.rs` and `template_pkg/`. Reuse the existing real new-document flow and regular field entry. Update relevant frontend, IPC and style documentation.

## Acceptance

Save while preview is stale, reopen with no original present, create a real `.od`, enter actual fields, write and export to Word. Reattach a divergent source and cancel. Verify rollback, revision conflicts, clean library and archive contents, valid headers, no sample strings, and the original source hash. Exercise export audit separately from local save.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T09/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Trace save, save-as, library reopen, creation of an actual document and package export using the same range and one manually marked value.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T09 from design 08 and the manual authoring brief.

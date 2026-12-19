# E13-T08 · [feat] Reopen a clean template and export a real document without the exemplar

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T06`, `E13-T07` · `task/E13-T08-template-delivery`

## Outcome and scope

Bind the primary action to its explicit destination. Create a new template from Word, edit or save a copy in the library, or apply current-document changes only after the correct confirmation. Preserve built-in protection and unsaved-exit behavior. A complete template requires one legal range. Style-only does not. Prevent unresolved field conflicts, stale revisions and accidental destructive replacement.

Persist the current validated draft, including the exact range, exclusions, field edits, numbering, native layout and styles. A pending preview is not the saved state. Tell the author when the visible preview is older and allow an explicit refresh or save of the latest settings. Cancel and errors retain the draft. Guard against a save completing for another session.

Use the clean library shell and existing `.odtpl` budget, metadata and export-only audit paths. No embedded original package, removed body or excluded content, preview-only samples or selection overlays. On reopen honor persisted fields and slot even without the original. Reattach a source only on explicit request, retain manual settings and require reconciliation for mismatched fields or ranges. Preserve Word/WPS edit-copy reload and conflict reporting.

Close the Studio and clear the source session before loading the exported template into a fresh context. From it create, save and reopen a real `.od`. Use the normal editor to supply content, then export a DOCX without the exemplar, original path or hidden state. Confirm the selected native styles, direct formatting settings, section properties and fields survive. Compare the actual letter deliverable with T01 to guide T09.

## Integration points

Review `useStyleStudioActions`, `useStudioAttachExemplar`, `SaveAsTemplateModal`, `studioDocCreateService`, `commands/template_studio.rs`, `template_studio_export.rs` and `template_pkg/`. Reuse the existing real new-document flow and regular field entry. Update relevant frontend, IPC and style documentation.

## Acceptance

Carry the planned range through a clean save and a separate export audit. Independently verify that TOC links, pictures and merged cells survive where intended. A conversion warning alone is insufficient to assign an export defect.

Exercise field creation, re-zoning, undo, explicit preview refresh, save and deletion after reopen. Verify the inventory, B, saved template and actual exported field occurrences agree across these transitions.

Save while preview is stale, reopen with no original present, create a real `.od`, enter actual fields, write and export to Word. Reattach a divergent source and cancel. Verify rollback, revision conflicts, clean library and archive contents, valid headers, no sample strings, and the original source hash. Exercise export audit separately from local save. Inspect the clean template before filling. Check the filled document separately so intentionally re-entered text is not mistaken for a leak. Verify a second document can change its fields and paginate independently.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T08/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 clean template delivery`
- **Claimed At** — `2026-12-19T10:37:00+08:00`
- **Branch / Base SHA / Worktree** — `main` / `cce6e5b` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. Independent review and Tier 1 passed.
- **Blocker** — None.
- **Next First Action** — Repeat the government letter journey on the landed revision in T09.
- **Decisions** — Use the installed revision for audit and export. Keep copies and document-only saves pinned to the selected shell. Reopen without an attached source and require explicit review for divergent replacement.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T08 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved style editing to T06 and placed detached template reuse before case acceptance.
- `2026-12-19` — `cce6e5b [feat] deliver clean Studio templates and pin independent document exports`. Full verification passed with 554 frontend, 33 Sidecar, 53 integration and 332 Rust tests plus RPC smoke. Two prior runs exposed an intermittent Sidecar file lock interop test. Isolated and full reruns passed without a Sidecar change. Tier 1 exercised stale save, attachment cancellation, an independent export audit, import in a fresh profile, field deletion and undo, copy, rename and deletion. The three-page letter matched two stable Word references with zero pixel differences. Changed content grew to four pages and shortened to two with independent fields and unchanged embedded templates. Separate native tests verified TOC links, merged cells and pictures. Recorded 54 PNGs and 884 transition frames. See `.agent-acceptance/2026-12-19-E13-T08/report.md`.

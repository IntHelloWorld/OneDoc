# E14-T04 · [feat] Save reusable ordinary content without selecting a body

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T03` · `task/E14-T04-editable-master`

## Outcome and scope

Implement the reviewed ordinary-content lifecycle in the Studio draft model, template package and new-document path. Convert supported content to independently editable initial material with its effective formatting, section context, layouts and required assets. Retain explicit semantics of existing templates. Do not infer locks, fields or role assignments.

Keep the source read-only. Validate package bindings, revision checks, asset limits and unsupported conversion diagnostics before atomic save. Keep persisted master content separate from document instances and transient page coordinates. Avoid embedding unused source parts or enabling a second writing slot.

## Acceptance

- Test the [format split](../../../docs/adr/0015-direct-template-authoring.md#compatibility-and-ownership) with a prior reader. Keep the old missing-range rejection on the legacy path. Reject an embedded authoring master, including Save As, recovery, re-import and upgrades with an unchanged shell hash.
- Preserve every supported source child, including blank paragraphs, native contents and picture relationships. Prove any structure-preserving conversion. A diagnostic import that skipped a table or supplied an empty image placeholder cannot authorize a save.
- Round-trip a short letter, headings with a table and an image, empty content and an existing template through the same pathways the UI will use. Move away the reference, create two documents, edit just one and verify independence. Check that ordinary text survives by default.
- Exercise invalid references, interrupted writes, stale master revisions, unsupported active content and unsupported mixed structures. Require no partial replacement. Check the unmodified profile-less fixtures and native-shell output.

Run `npm run verify`. Tier 0 applies to internal changes only. For any visible save, reopen, new-document or end-to-end IPC change, also run Tier 1 in `npm run tauri dev` with an unmarked document and a legacy template. Keep screenshots, transition frames and error logs local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T16:42:07+08:00`
- **Branch / Base SHA / Worktree** — `main` / `b3c0dfd` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `b3c0dfd`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Use the exact reviewed v3 master for creation and a detached v2 writing projection for each document. Reject unsupported conversions before replacement. Preserve explicit legacy ranges.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T04.
- `2026-12-20` — Prerequisites met. Implementation awaits the required orchestration tools or approval of the equivalent workflow.
- `2026-12-20` — Landed `b3c0dfd [feat] save unmarked Word content as independent editable template masters`. Full verification passed on the task branch and main. WebView2 preserved the unmarked letter and its literal token after moving the reference. Two documents had distinct identities and only the edited file changed. The legacy path retained its semantics. A pre-split reader rejected the v3 master and opened both v2 writing snapshots with five blocks and no warnings. No unexpected console, page or IPC errors. One hidden automation window needed a targeted close. A dedicated shutdown rerun exited cleanly. Local evidence in `.agent-acceptance/2026-12-20-E14-T04/`.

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

- **Claimant / Session** — Codex / implementation preflight
- **Claimed At** — `2026-12-20T16:02:57+08:00`
- **Branch / Base SHA / Worktree** — `main` / `2a3e093` / no feature branch created
- **Modified / Uncommitted** — None. No feature code started.
- **Last Green Command** — `npm run check:docs` on `2a3e093`. The approved architecture passed `npm run verify` on `cd0f2f5`.
- **Blocker** — The task skill requires `swarm` and `swarm_pane` for implementation. Neither is available in this session. Resume with those tools or explicit approval for native Codex agents with isolated Git worktrees and independent review.
- **Next First Action** — After coordination is available, start the specified branch. Test explicit direct authoring of a short letter alongside the legacy missing-range rejection in `template_pkg/body_regions.rs`. Verify that the existing inspector cannot drop any editable child before saving.
- **Decisions** — Use ADR-0015. Keep authoring bytes out of document creation, including the native embed and inheritance paths.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T04.
- `2026-12-20` — Prerequisites met. Implementation awaits the required orchestration tools or approval of the equivalent workflow.

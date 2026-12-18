# E13-T06 · [feat] Edit template styles and refresh the Word comparison

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T05` · `task/E13-T06-style-preview`

## Outcome and scope

Make `全局样式` a manual settings surface. Match 08's primary controls for heading and body font, size, emphasis, spacing, reset and explicit sample refresh. Keep the existing supported heading levels, text roles, page setup, margins, header/footer, numbering and table controls reachable in grouped sections. Do not add a new formatting engine or claim interaction.

Use the T05 comparison to edit a chosen role and see differences from the selected source. Apply and reset values only on explicit action. If offering direct adoption, show the target, supported properties, affected roles and unresolved differences before confirmation. Do not bind a role on focus. Preserve fixed layout, locked scopes and untouched native properties, including units and inheritance. Keep existing style-only and current-document targets separate.

Keep manual values through preview and undo. Explicitly handle shared native styles, role splits, numbering conflicts and migration prompts without routing back to a claim modal. Cancel must not change the original document or library. Make save destination and affected content visible in each mode.

### Real output on explicit refresh

Define the preview inputs for each intent. Before the first range is chosen, B may mirror A's unmarked PDF with `尚未划分正文范围` in the viewer chrome. Disable sample generation for an unassigned full template. For a chosen range, build `新建效果` from the same shell and empty-body rules as real document creation, including any explicitly stored initial structure. Keep fixed blocks and real field behavior. The signature follows natural Word flow. Do not draw a fictitious empty box, clickable placeholders or an in-document watermark.

For `排版样张`, inject disposable standard role examples only at the writing slot. Pass explicit content to the session render path so omitted input cannot replay the exemplar body. Keep the same field edits, section behavior, numbering and manual profile. Render whole-document PDFs using the same selected engine as A. Expose renderer identity, failure, retry and unsupported engine states. Never label HTML, local demo raster composition, a scoped crop or a different engine as verified Word output.

Render on explicit opening, choosing a result view or pressing `更新预览`. Edits mark the last successful result stale without launching a background compile. Switching views must not silently commit pending edits. Track session, mode, engine, snapshot revision and request order. Keep the previous PDF visible during update or failure. Late completions cannot overwrite newer revisions or clear the stale badge when edits continue. Avoid duplicate renders across the two hooks.

## Integration points

Review `TypographyTab`, `PageAndHeaderTab`, `NumberingAndTableTab`, `useStyleStudioDraft` and numbering migration. Review `useStudioDualCompare`, `useStudioTruthPreview`, `studioPreviewDoc`, `StudioDualComparePane`, `TemplateStudioPreviewPane`, Rust `render_service/studio_session.rs` and `studio_session_compile.rs`. Reuse the render worker, caching and existing request fields. Coordinate shared session edits with T07. Review frontend, style and IPC specs.

## Acceptance

Preserve the double-numbering decision seen at save. Wait for a completed render on both sides when testing a long input. An engine badge alone is insufficient evidence.

Verify a body-only edit, undo, reset, shared roles, locked headers, numbering cancel/confirm and both legacy save targets. Check no fixed typography change. Count requests across multiple edits, tab switches, manual refresh, refresh while editing, error/retry and source switch. Test no engine, alternate engine labeling, a late cached result, changed page counts and source text unique to the old body. Check both B variants against actual Word output, including the empty body's signature position. Keep final exported-file acceptance separate from these previews.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T06/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 manual styles and preview`
- **Claimed At** — `2026-12-18T14:07:00.602Z`
- **Branch / Base SHA / Worktree** — `main` / `83f6356` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. Independent review and Tier 1 passed.
- **Blocker** — None.
- **Next First Action** — Proceed to T07 for draft-only reversible field edits.
- **Decisions** — Use explicit compact and specimen inputs, leave edits stale until requested and preserve fixed styles and target-specific numbering decisions.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T06 from design 08 and the manual authoring brief.
- `2026-12-18` — Combined manual formatting and preview. Field transactions move to T07.
- `2026-12-18` — `83f6356 [feat] edit template roles and refresh explicit full-document Word previews`. Full gates passed with 507 frontend, 33 Sidecar, 53 integration and 316 Rust tests plus the RPC smoke check. Tier 1 covered editing, undo, reset, stale updates, retry, numbering cancel and confirmation, locked headers and a completed 75-page reference versus 73-page Word sample. The three-page letter yielded a one-page compact preview and three-page specimens with the intended sizes and unchanged masthead. Captured 54 stills and 840 frames. Both injected failures were intentional. Final export equality is pending. See `.agent-acceptance/2026-12-18-E13-T06/report.md`.

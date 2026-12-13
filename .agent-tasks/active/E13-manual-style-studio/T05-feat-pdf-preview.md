# E13-T05 · [feat] Render new-document and sample PDFs on explicit refresh

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T03` · `task/E13-T05-pdf-preview`

## Outcome and scope

Define the preview inputs for each intent. Before the first range is chosen, B may mirror A's unmarked PDF with `尚未划分正文范围` in the viewer chrome. Disable sample generation for an unassigned full template. For a chosen range, build `新建效果` from the same shell and empty-body rules as real document creation, including any explicitly stored initial structure. Keep fixed blocks and real field behavior. The signature follows natural Word flow. Do not draw a fictitious empty box, clickable placeholders or an in-document watermark.

For `排版样张`, inject disposable standard role examples only at the writing slot. Pass explicit content to the session render path so omitted input cannot replay the exemplar body. Keep the same field edits, section behavior, numbering and manual profile. Render whole-document PDFs using the same selected engine as A. Expose renderer identity, failure, retry and unsupported engine states. Never label HTML, local demo raster composition, a scoped crop or a different engine as verified Word output.

Render on explicit opening, choosing a result view or pressing `更新预览`. Edits mark the last successful result stale without launching a background compile. Switching views must not silently commit pending edits. Track session, mode, engine, snapshot revision and request order. Keep the previous PDF visible during update or failure. Late completions cannot overwrite newer revisions or clear the stale badge when edits continue. Avoid duplicate renders across the two hooks.

## Integration points

Review `useStudioDualCompare`, `useStudioTruthPreview`, `studioPreviewDoc`, `StudioDualComparePane`, `TemplateStudioPreviewPane`, Rust `render_service/studio_session.rs` and `studio_session_compile.rs`. Reuse the render worker, caching and existing request fields. Coordinate shared session edits with T06. Review frontend, style and IPC specs.

## Acceptance

Count requests across multiple edits, tab switches, manual refresh, refresh while editing, error/retry and source switch. Test no engine, alternate engine labeling, a late cached result, changed page counts and source text unique to the old body. Check both B variants against actual Word output, including the empty body's signature position.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T05/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Trace the two preview hooks and compare the current implicit imported-document path with the explicit document accepted by the draft-render request.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T05 from design 08 and the manual authoring brief.

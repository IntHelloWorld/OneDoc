# E13-T01 · [test] Compare Word renders and validate local inputs

[E13-manual-style-studio](./EPIC.md) · Depends on `E11` · `task/E13-T01-word-comparison`

## Outcome and scope

Build an explicit local test command that reads the private inventory, verifies the selected inputs against their hashes and records the environment for each Word run. The asset directory is prepared separately. Keep the comparator generic and the file list, recipes, document contents, templates, baselines and reports on the acceptance machine. Allow a focused case run and an explicit full run requiring all seven DOCX files. Check the optional DOC and DOTX only when requested. An incomplete set cannot report a full pass.

Run Microsoft Word on disposable copies of the untouched original and the final exported DOCX. Capture the exact build, fonts, printer, PDF export options, field update policy across stories, annotation visibility, rasterizer version, color handling and DPI. Detect stale or unstable references by repeating the source render. Use the same policy for both sides. Disable active content and external refresh. Never close a pre-existing Office instance or modify original documents.

Check page counts and page boxes before comparing every pixel on each full page. Produce a machine-readable verdict, changed-pixel counts, first affected page, bounding boxes and lossless overlays or differences. Keep separate outcomes for an exact match, a measurable discrepancy and a comparison that could not run reliably. Return a failing result for either of the latter in acceptance mode.

## Integration points

Inspect Word export in `render_service/` for reuse and the existing PDF tooling. Exclude preview bookmarks, application caches, WPS fallback and partial views from the reference path. Keep the tool under `scripts/` with portable tests under `tests/scripts/`. Review the development guide and overview. Serialize any package script edits. No product, IPC or CI changes.

## Acceptance

Prove identical pixels with different PDF metadata pass. A single changed pixel, missing or reordered page, changed page size, unstable source, wrong hash, missing input or unavailable Word must fail or block as appropriate. Check a real source twice and a deliberately shifted disposable control on this host. The ordinary verification suite must work without Word or the local corpus. Run `npm run verify` for Tier 0 and record the separate local control results.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Check the local manifest, identify the Word PDF export path and pin one repeatable environment for a positive and a negative control.
- **Decisions** — Compare rendered pages from final files. Keep the entire sample collection local.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T01 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved manual intake to T03 and put the Word comparison method first.

# E13-T01 · [test] Compare Word renders and validate local inputs

[E13-manual-style-studio](./EPIC.md) · Depends on `E11` · `task/E13-T01-word-comparison`

## Outcome and scope

Build an explicit local test command that reads the private inventory, verifies the selected inputs against their hashes and records the environment for each Word run. The asset directory is prepared separately. Keep the comparator generic and the file list, recipes, document contents, templates, baselines and reports on the acceptance machine. Allow a focused case run and an explicit full run requiring all six DOCX files under the revised [T36 scope](./T36-test-word-corpus.md). An incomplete set cannot report a full pass.

Run Microsoft Word on disposable copies of the untouched original and the final exported DOCX. Capture the exact build, fonts, printer, PDF export options, field update policy across stories, annotation visibility, rasterizer version, color handling and DPI. Detect stale or unstable references by repeating the source render. Use the same policy for both sides. Disable active content and external refresh. Never close a pre-existing Office instance or modify original documents.

Check page counts and page boxes before comparing every pixel on each full page. Produce a machine-readable verdict, changed-pixel counts, first affected page, bounding boxes and lossless overlays or differences. Keep separate outcomes for an exact match, a measurable discrepancy and a comparison that could not run reliably. Return a failing result for either of the latter in acceptance mode.

## Integration points

Inspect Word export in `render_service/` for reuse and the existing PDF tooling. Exclude preview bookmarks, application caches, WPS fallback and partial views from the reference path. Keep the tool under `scripts/` with portable tests under `tests/scripts/`. Review the development guide and overview. Serialize any package script edits. No product, IPC or CI changes.

## Acceptance

Prove identical pixels with different PDF metadata pass. A single changed pixel, missing or reordered page, changed page size, unstable source, wrong hash, missing input or unavailable Word must fail or block as appropriate. Check a real source twice and a deliberately shifted disposable control on this host. The ordinary verification suite must work without Word or the local corpus. Run `npm run verify` for Tier 0 and record the separate local control results.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 Word comparison`
- **Claimed At** — `2026-12-18T12:12:31.660Z`
- **Branch / Base SHA / Worktree** — `main` / `64e43db` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. All nine inventory checks passed. All seven reference pairs were stable.
- **Blocker** — None.
- **Next First Action** — Use the reference protocol for the T02 Studio baseline.
- **Decisions** — Use fresh Word instances, full MediaBox RGB8 at 144 DPI and exact geometry. Keep case recipes and evidence local.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T01 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved manual intake to T03 and put the Word comparison method first.
- `2026-12-18` — `64e43db [test] compare full Word renders against verified local DOCX inputs`. Independent review and Tier 0 passed. Word rendered all seven sources twice with zero pixel differences across 156 pages. The shifted disposable control yielded 276,667 changed pixels starting on page 1 and exit code 1. Source hashes remained intact and the original Office process was preserved.
- `2026-12-19` — T36 supersedes the original inventory count and removes compatibility checks. Prior measurements remain historical.

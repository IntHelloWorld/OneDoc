# E16-T02 · [feat] Render one body under two templates in Word

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A2 · Depends on `E16-T01`

## Scope

Exercise the normal content-to-DOCX path with the shared sample. Bring over the required numbering, font, table, image and DOCX behavior with focused tests. Keep the Word renderer independent of legacy master files and page selection logic.

Provide two contrasting presets, with distinct table header and cell formats and independent caption roles. Generate an inspectable Word file and render it for preview. Use the same document and template versions for both. Show stale, unavailable and failed preview states. Reserve the user-facing export and clipboard flows for T06.

## Acceptance

- Render report, brief and report again. Compare every authored block, level, cell value, image and caption. Check that the final report restores the initial formatting and no generated number becomes source text.
- Check heading sequences, figure and table counters, placement, margins, Chinese and Latin fonts and body spacing in Word. Compare the preview with the matching file. Inspect structure as well as visible pages.
- Simulate a missing font, a late render and a failed refresh. Keep the source safe and label any previous print accurately.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T17:54:44.8121385+08:00
- **Branch / Base SHA / Worktree** — main / f265477 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Build the eight-group editor and named template library with the same sample and renderer.
- **Decisions** — The sample and presets use one DOCX compiler and the same Word print pair. Numbers are editable runs outside authored text. Publish a preview only after a successful first page paint.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A2. Planning only.
- `2026-12-28` — `f265477 [feat] Preview one body in Word with interchangeable style presets`. Independent review, both full verification gates and Tier 1 passed. A2 checked 20 blocks, 36 cells, both PNGs and all three heading levels. Two pages per preset matched independent Word prints at 144 dpi with zero differing pixels. Switching back produced the original DOCX bytes. Late, missing-font, unavailable and failed refreshes were covered.

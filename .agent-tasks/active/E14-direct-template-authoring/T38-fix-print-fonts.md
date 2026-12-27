# E14-T38 · [fix] Preserve Chinese text in the isolated Word print surface

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T23` · `task/E14-T38-print-fonts`

## Outcome and scope

The final desktop walk found a print failure in the multi-body path. The approved report exported and reopened correctly. The pre-print images had the expected page count and dimensions but lost most text or showed boxes. Make PDF.js draw with the fonts it loaded and preserve the isolated, page-only print document. Keep changes local to this path.

## Acceptance

- Exercise Chinese text and a mixed figure page. Compare actual pixels at the print boundary with the independent Word output. Check the cover, table entries, both edited paragraphs, instructions, figure and page numbers. Do not send a physical job.
- Preserve the sandbox without script permission, page order and dimensions, stale-output refusal, final native confirmation, cleanup, cancellation, the main editor and the review boundary. Refuse a failed page before printing anything.
- Cover the font and canvas ownership issue and failure paths with targeted tests. Synchronize the frontend reference. Check `npm run verify:changed`, a clean `npm run verify` and Tier 1 desktop acceptance. T24 repeats the release checks on the integrated revision.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T02:32:59+08:00
- **Branch / Base SHA / Worktree** — main / d6292a5 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on d6292a5, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Retain the script-free frame. Compare actual glyphs in addition to dimensions.

## 进度日志（追加写）

- `2026-12-28` — Opened from the isolated print check in T24 on bf87fb9. A separate empty-frame control reproduced the WebView sandbox diagnostic independently of rendering.
- `2026-12-28` — Landed `d6292a5 [fix] Paint Word print pages in the document that owns PDF fonts`. The canvas now shares the PDF font owner until painting completes. A stale page is never attached. The approved report was reopened from the exact writing snapshot that reproduced the defect in T24. The isolated print job retained all 14 pages and the intended text. See the private results in `.agent-acceptance/2026-12-28-E14-T38/`.

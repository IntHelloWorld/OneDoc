# E14-T38 · [fix] Preserve Chinese text in the isolated Word print surface

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T23` · `task/E14-T38-print-fonts`

## Outcome and scope

The final desktop walk found a print failure in the multi-body path. The approved report exported and reopened correctly. The pre-print images had the expected page count and dimensions but lost most text or showed boxes. Make PDF.js draw with the fonts it loaded and preserve the isolated, page-only print document. Keep changes local to this path.

## Acceptance

- Exercise Chinese text and a mixed figure page. Compare actual pixels at the print boundary with the independent Word output. Check the cover, table entries, both edited paragraphs, instructions, figure and page numbers. Do not send a physical job.
- Preserve the sandbox without script permission, page order and dimensions, stale-output refusal, final native confirmation, cleanup, cancellation, the main editor and the review boundary. Refuse a failed page before printing anything.
- Cover the font and canvas ownership issue and failure paths with targeted tests. Synchronize the frontend reference. Check `npm run verify:changed`, a clean `npm run verify` and Tier 1 desktop acceptance. T24 repeats the release checks on the integrated revision.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace the font owner and the page canvas in the print path.
- **Decisions** — Retain the script-free frame. Compare actual glyphs in addition to dimensions.

## 进度日志（追加写）

- `2026-12-28` — Opened from the isolated print check in T24 on bf87fb9. A separate empty-frame control reproduced the WebView sandbox diagnostic independently of rendering.

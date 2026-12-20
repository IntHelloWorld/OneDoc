# E14-T05 · [feat] Serve revision-bound Word pages on demand

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T03` · `task/E14-T05-word-pages`

## Outcome and scope

Extend the existing render service and typed frontend API to deliver visible Word pages with page boxes, engine, document identity, draft revision and preview content mode. Keep rendering and native layout work off the UI thread. Respect the current worker lifecycle, isolated copies, safe Word settings and bounded resource policy.

Cancel or discard superseded jobs. Preserve the last good page while reporting a stale or failed render and allow a retry. Identify non-Word engines and approximate output explicitly. A page from another engine, document, mode or revision cannot serve as a current Word target.

## Acceptance

- Carry a common pagination generation and distinct page output identities. An early raster remains inspection-only until paired with its verified map. Prove that a replaced page invalidates a multi-page selection even without a draft revision change.
- Bind the page and geometry to the actual Word render and environment, including volatile fields. Reproduce same-byte input with changed rendered digits. Invalidate the previous map even when the page dimensions and logical revision still match.
- Test switching documents, closing, timeouts, out-of-order replies, missing Word and cleanup without interfering with the user's Office sessions. Verify typed command parity and zero-null wire fixtures for any added command.
- Through the desktop render path inspect the first, middle and last pages of a long document. Compare them to corresponding full Word output and demonstrate that an initial page can arrive before a document-wide geometry scan.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T16:42:07+08:00`
- **Branch / Base SHA / Worktree** — `main` / `4a8a88c` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `4a8a88c`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep these rasters inspection-only until T06 verifies a map for the same output.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T05.
- `2026-12-20` — Prerequisites met. Implementation awaits the required orchestration tools or approval of the equivalent workflow.
- `2026-12-20` — Landed `4a8a88c [feat] recheck Word print options before accepting page output`. Includes c56d29a. Two full Word references agreed across 75 pages. On WebView2, pages 1, 38 and 75 matched independently rasterized Word output at 144 dpi. A changed TIME field invalidated both identities at the same draft revision. No unexpected console, page or IPC errors. Local evidence in `.agent-acceptance/2026-12-20-E14-T05/`.

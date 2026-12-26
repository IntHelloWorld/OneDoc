# E12-T08 · [feat] Use the verified projection for preview, Word export, PDF and printing

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T07` · `task/E12-T08-preview-export`

## Outcome and scope

Route preview, DOCX, PDF and print through the validated writing instance and current output mapping. Inspect `commands/document.rs`, `render_service`, `pdf_exporter/engines.rs` and `lintAndExportSlice.ts`. Bind asynchronous results to document, writing snapshot, content revision and render generation. Discard late results after edits or a file switch.

Show a clearly identified approximation only if it preserves all authorized content. Refuse incomplete output. Handle a deferred browser print distinctly from a saved file. Keep Word Track Changes export unavailable for multi-body inputs, including direct native requests. Preserve single-body exports. Update [IPC and rendering](../../../docs/specs/IPC_AND_SIDECAR_RPC.md) and [frontend state](../../../docs/architecture/FRONTEND_AND_STATE.md).

## Acceptance

- Use the detached pair with pictures, a growing table, linked values and duplicate headings. Verify ordinary Word export, current truth pages, PDF and print order. Check measured contents links, page numbers, fixed instructions and retained anchors after repagination.
- Exercise missing native engine, invalid snapshot, missing asset, stale render and a file switch during deferred print. No partial file, wrong-window print, omitted lock or reported success for a missing export. Verify recovery after a failed render.
- Compare unchanged single-body output and confirm a layout-only section still grants no additional edit target.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 output
- **Claimed At** — `2026-12-26T18:57:40+08:00`
- **Branch / Base SHA / Worktree** — `task/E12-T08-preview-export` / `c27e38a` / `E:/Projects/OneDoc-E12-output`
- **Modified / Uncommitted** — Two commits on the integrated T06 and T07 base. The second binds render cancellation to the current Office worker.
- **Last Green Command** — `npm run verify` on `9bb84d5`. Independent review also confirmed that the new patch matches the acceptance candidate.
- **Blocker** — T05 publication stopped after the SSH connection closed on port 22. Resume remote operations when connectivity is restored. Keep all local task branches until the corresponding main push succeeds.
- **Next First Action** — After T06 and T07 land, replay both commits above `c27e38a` and verify the resulting tree before publication.
- **Decisions** — Keep redline unavailable for multi-body documents. The print test intercepts the final iframe dialog and sends no OS print job.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T12.
- `2026-12-20` — Renumbered this scope as E12-T08 in the revised plan.
- `2026-12-26` — Reviewed local revision `9169699`. Tier 1 `desktop-bdnc6E` passed with 15 PNGs and 170 frames. `native-34EWpR` grew the table from 3 to 85 rows and verified Word layout, links, fixed images and matching PDF text on four pages. Evidence in `.agent-acceptance/2026-12-26-E12-T08/`. Publication pending.
- `2026-12-26` — T13 exposed a cold Office startup race. Added explicit ownership retirement, bounded draining of dispatched requests, publication checks and shutdown guards in `9bb84d5`. Independent review passed. The full gate in `verify-lifecycle.log` passed with 1,374 Vitest, 34 Sidecar, RPC smoke, 53 integration and 788 Rust tests. A previous concurrent run exceeded the time budget of a worktree test. The 800 ms typing case also failed once under load and passed eight isolated runs and the fresh full run. No threshold was changed. The identical patch on `47b8b9d` cancelled three new Word instances at 0, 120 and 280 ms after observation. None published a PDF or survived the check. Repeating ordinary desktop switching left no new processes. See `.agent-acceptance/2026-12-26-E12-T08/cancellation/`.

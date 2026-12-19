# E13-T13 · [test] Lock in workflow regressions and repeat all six Word comparisons

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T12`, `E13-T52` · `task/E13-T13-workflow-regression`

## Outcome and scope

Add focused regression tests crossing the revised session, tree, inspector, manual preview and save boundaries. Use deterministic fixtures generated from fictional content. Cover the complete manual journey, the alternative author intents and an existing native template. Do not duplicate each task's unit suite or use hard-coded screenshots as a logic oracle.

Include negative cases for inferred changes, stale updates, wrong target after switch, source mutation, field drift after re-zoning, sample text escaping into a saved package, internal body gaps and ambiguous cells. Check undo/redo across subsystems and a saved draft with no source attached. Verify that no trial or claim action appears anywhere in the revised workflow.

Keep this a test-only change. Report any defect to the owning task or a separate focused fix with its own tests before exit. Do not weaken assertions, ship acceptance assets or introduce CI. The Epic-wide desktop exercise remains an independent gate.

Use synthetic, independently authored test inputs that exercise the observed failure mechanisms. Real corpus entries, local selection coordinates, text, images, hashes and reference renders stay on the acceptance host. Cover the separation between inspection and mutation, direct formatting and inheritance, content-only replay, reflow and a deliberately shifted export that must fail the comparator.

## Integration points

Choose existing suites under `src/components/style-studio/__tests__/`, `src/store/__tests__/`, co-located Rust tests or `tests/contracts/` as appropriate. Review the test matrix and ownership requirements in `DEVELOPMENT_AND_TESTING.md` and `OVERVIEW.md`. Leave existing ODXML Golden inputs untouched.

## Acceptance

Pass the targeted tests and `npm run verify` without access to the private corpus. On the acceptance machine, repeat all six [Word and reuse checks](./EPIC.md) with the same final build. Record separate results for stable source, full-page identity, detached template reuse, changed-content reflow and source integrity per case. Repeat the complete set after fixes. A skipped, blocked or failing case prevents acceptance.

Before Epic archival complete Tier 2 with the live WebView2 walkthrough, recording, PNGs and 12 smoke journeys. Exercise stale saves, locked headers, ambiguous fields, failed renders and source reattachment. For superseded extraction steps, check surviving external entry points and nested Escape behavior, stating exactly what was exercised. Present highlights and the sanitized verdict to the user.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / final regression and acceptance`
- **Claimed At** — `2026-12-19T21:22:25+08:00`
- **Branch / Base SHA / Worktree** — `main` / `9938090` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on both the T13 and T52 branches and main.
- **Blocker** — None.
- **Next First Action** — Archive E13 after presenting desktop highlights.
- **Decisions** — Portable checks cover intent, inspection, reversible edits, stale revisions, clean saves, content-only reuse and a one-pixel displacement. Keep the real Word and desktop checks independent.

## 进度日志（追加写）

- `2026-12-18` — Retained workflow regression and added full-corpus acceptance on a shared final revision.
- `2026-12-19` — Require all six retained DOCX documents in the final comparison and reuse run. The visual criteria and Tier 2 checks are unchanged.
- `2026-12-19` — Started portable cross-layer regressions, final comparisons and the independent desktop walkthrough.
- `2026-12-19` — `4fa2b4a [test] exercise manual template authoring and detached Word delivery`. All six Word and reuse checks passed. The independent Tier 2 review found a transient blank preview on a scrolled update. Canvas dimensions alone missed the issue. Keep the first run and require T52.
- `2026-12-19` — Resumed after T52. Repeat the final comparison and desktop gate on `9938090`.

## Final acceptance on `9938090`

- `2026-12-19` — Go. The portable regression commit and the subsequent viewport fix passed independent review and `npm run verify` on their task branches and main. The last run included 983 frontend tests, 33 sidecar tests and RPC smoke, 53 integration tests, 589 Rust tests and all repository checks.
- The six retained DOCX inputs passed in Microsoft Word at 144 DPI. Each source rendered identically twice. Every page of the exported document matched the complete original with equal page geometry and no pixel tolerance or masks. Detached creation, changed content, repagination and source and master integrity passed for each row.

| Case | Original and equal export pages | Changed pixels | Reflow pages | Detached reuse and integrity |
| --- | ---: | ---: | ---: | --- |
| Meeting minutes | 3 | 0 | 4 | Pass |
| Academic report | 5 | 0 | 6 | Pass |
| Course paper | 8 | 0 | 10 | Pass |
| Technical report | 14 | 0 | 17 | Pass |
| Research proposal | 33 | 0 | 36 | Pass |
| Tender | 75 | 0 | 77 | Pass |
| **Total** | **138** | **0** | **150** | **6/6** |

Tier 2 passed all twelve desktop journeys. Ordinary DOCX conversion opened the role mapping dialog. Escape dismissed only the top dirty-draft confirmation. The run covered an unassigned start, inspection, explicit selection, an ambiguous cell, field repair and undo, numbering choices, protected headers, reference replacement, stale writes and a failed preview with a successful retry. Agent review used the real sidecar with a local test endpoint. Word and WPS rendered the read-only sample. WPS also opened the exact disposable file. The unavailable LibreOffice preference exercised the approximate preview.

Independent review confirmed that a scrolled refresh and both engine switches kept the existing content visible. Initial navigation to an uncached page still needs a first paint. The audit retained all twelve background cancellations during deliberate reloads, related warnings and both negative tests. Both long templates were imported again and their preview, size and inspection requests completed. No unexplained error remained. The complete recordings, lossless stills and reports are local under `.agent-acceptance/2026-12-19-E13/` and `.agent-acceptance/2026-12-19-E13-T52/`. Synthetic screenshots and the sanitized verdict were presented before archival.

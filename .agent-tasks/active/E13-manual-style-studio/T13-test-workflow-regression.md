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
- **Branch / Base SHA / Worktree** — `main` / `4fa2b4a` / main checkout
- **Modified / Uncommitted** — Test commit landed, task branch removed.
- **Last Green Command** — `npm run verify` on branch and main.
- **Blocker** — The recorded split view briefly lost its visible page during refresh. Land T52 and repeat acceptance.
- **Next First Action** — Run a fresh desktop swap with visible page checks and repeat all six deliveries on the fixed build.
- **Decisions** — Portable verification and real Word acceptance are separate gates. Both are required for archival.

## 进度日志（追加写）

- `2026-12-18` — Retained workflow regression and added full-corpus acceptance on a shared final revision.
- `2026-12-19` — Require all six retained DOCX documents in the final comparison and reuse run. The visual criteria and Tier 2 checks are unchanged.
- `2026-12-19` — Started portable cross-layer regressions, final comparisons and the independent desktop walkthrough.
- `2026-12-19` — `4fa2b4a [test] exercise manual template authoring and detached Word delivery`. All six Word and reuse checks passed. The independent Tier 2 review found a transient blank preview on a scrolled update. Canvas dimensions alone missed the issue. Keep the first run and require T52.

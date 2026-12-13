# E13-T10 · [test] Prove the manual workflow across session and export boundaries

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · `task/E13-T10-workflow-regression`

## Outcome and scope

Add focused regression tests crossing the revised session, tree, inspector, manual preview and save boundaries. Use deterministic fixtures generated from fictional content. Cover the complete manual journey, the alternative author intents and an existing native template. Do not duplicate each task's unit suite or use hard-coded screenshots as a logic oracle.

Include negative cases for inferred changes, stale updates, wrong target after switch, source mutation, field drift after re-zoning, sample text escaping into a saved package, internal body gaps and ambiguous cells. Check undo/redo across subsystems and a saved draft with no source attached. Verify that no trial or claim action appears anywhere in the revised workflow.

Keep this a test-only change. Report any defect to the owning task or a separate focused fix with its own tests before exit. Do not weaken assertions, ship acceptance assets or introduce CI. The Epic-wide desktop exercise remains an independent gate.

## Integration points

Choose existing suites under `src/components/style-studio/__tests__/`, `src/store/__tests__/`, co-located Rust tests or `tests/contracts/` as appropriate. Review the test matrix and ownership requirements in `DEVELOPMENT_AND_TESTING.md` and `OVERVIEW.md`. Leave existing ODXML Golden inputs untouched.

## Acceptance

Run the targeted suites and the complete local gate. Separately record Tier 2 evidence against the Epic exit criteria before archive. For smoke steps referring to legacy extraction dialogs, exercise the remaining external entry where available, verify manual studio behavior and nested Escape handling, and document any superseded step explicitly. Never report a skipped legacy action as executed.

Tier 0 for this test-only task. The separate Tier 2 gate belongs to the Epic. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Build a requirement-to-test map from the E13 acceptance journey and identify missing cross-feature coverage after the behavior changes land.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T10 from design 08 and the manual authoring brief.

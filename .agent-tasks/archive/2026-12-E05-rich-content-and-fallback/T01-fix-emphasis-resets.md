# E05-T01 · [fix] Preserve explicit emphasis resets in ordinary documents

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T01-emphasis-resets`

## Outcome and scope

The first retained input explicitly turns off bold on 44 runs. The direct importer refuses these runs and ordinary ODXML writers lose the distinction between absence and an explicit reset. Preserve supported on, off and inherited values from Word through the typed document and both ODXML codecs to DOCX. Audit edits and field or example splitting for loss of explicit values. Keep unsupported formatting closed.

## Acceptance

Add positive and malformed-input tests for both codecs and the native importer. Check that a child run can cancel emphasis inherited from a style after save and reload. Verify the compiled run properties in Word XML and exercise a detached direct template. Check the next diagnostic on the original.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T08:57:32+08:00
- **Branch / Base SHA / Worktree** — `main` / `9494076` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `9494076`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Explicit off is distinct from inherited formatting. Reject ambiguous native flag pairs, malformed values and duplicate declarations.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `9494076 [fix] Preserve explicit emphasis resets through direct Word authoring and ODXML`. Verified 1,508 Vitest tests, 810 Rust unit tests, integration and golden checks. Saved, removed the synthetic DOCX, reopened and exported from the detached document on WebView2. The output inherited emphasis where requested and emitted all four Word reset flags for the next run. The first original advanced to its eighth body item and refused unsupported cell spacing. Unshaded first-row text visibility needs the cell layout fix. Evidence in `.agent-acceptance/2026-12-27-E05-T01/emphasisA/`.

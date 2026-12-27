# E05-T01 · [fix] Preserve explicit emphasis resets in ordinary documents

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T01-emphasis-resets`

## Outcome and scope

The first retained input explicitly turns off bold on 44 runs. The direct importer refuses these runs and ordinary ODXML writers lose the distinction between absence and an explicit reset. Preserve supported on, off and inherited values from Word through the typed document and both ODXML codecs to DOCX. Audit edits and field or example splitting for loss of explicit values. Keep unsupported formatting closed.

## Acceptance

Add positive and malformed-input tests for both codecs and the native importer. Check that a child run can cancel emphasis inherited from a style after save and reload. Verify the compiled run properties in Word XML and exercise a detached direct template. Check the next diagnostic on the original.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Unclaimed
- **Claimed At** — Pending
- **Branch / Base SHA / Worktree** — Pending
- **Modified / Uncommitted** — None
- **Last Green Command** — Pending
- **Blocker** — None
- **Next First Action** — Reproduce the gap with a synthetic DOCX and check the retained case.
- **Decisions** — Preserve all legacy golden fixtures and reject unsupported combinations explicitly.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.

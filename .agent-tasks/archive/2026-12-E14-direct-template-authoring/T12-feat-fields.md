# E14-T12 · [feat] Create fillable values from the page

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T11`, `E14-T09` · `task/E14-T12-fields`

## Outcome and scope

Turn a selected text span, a blank position or a supported cell into a labeled value. Generate stable identities internally. Allow explicit reuse of an existing value, independent values with the same label, rename, locate occurrences, remove and choose an optional initial value. Separate the proof value from what a writer receives.

Keep field exceptions local inside fixed content. Preserve surrounding wording, typography, cell structure and spacing. Show conflicts before a range change removes or invalidates bindings. Reuse the existing field lifecycle and safe reload behavior.

## Acceptance

- Bind a name twice on a cover and independently once in the body. Fill in a new document and verify only the linked pair changes. Inspect longer values in Word, including reflow and untouched adjacent text.
- Test empty fields, mixed runs, duplicate labels, removing a binding, stale reload, conflict cancellation and a single undo restoring the old range and occurrences. Writers cannot change the field definition.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T19:49:52+08:00`
- **Branch / Base SHA / Worktree** — `main` / `2dab09e` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `2dab09e`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Typed references preserve each occurrence and its host. Initial values and proof text are separate. Require the inline field capability even without fixed edges. Refuse tracked changes that would lose mixed formatting and require a native engine for form PDF output.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T12.
- `2026-12-20` — Landed `2dab09e [feat] Bind reusable inline values to verified template locations`. Both Windows verification runs, independent review and Tier 1 passed. Word output for empty, short and 1,584-character values measured 2, 2 and 4 pages. Only the two linked paragraphs changed. The independent same-label value survived six rapid document switches and no proof spans reached the writing archive. Local evidence is in `.agent-acceptance/2026-12-20-E14-T12/final/`. The edit-view counter still estimates manual breaks and raw text. Use Word for reflow comparisons.

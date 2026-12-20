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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace StudioFieldEditor and templateFields from a selected occurrence to a value update in a detached document.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T12.

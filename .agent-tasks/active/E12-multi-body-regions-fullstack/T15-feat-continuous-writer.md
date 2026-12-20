# E12-T15 · [feat] Make protected boundaries usable in one continuous writer

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T09`, `E12-T12` · `task/E12-T15-continuous-writer`

## Outcome and scope

Connect `DocumentCanvas`, `DocumentFieldsForm`, `PagedPreview` and `usePreviewBlockActions` to verified owners. Keep a single continuous document with clear protection cues, keyboard navigation, accessible explanations and insertion points on the writable sides. Keep the ordinary outline unchanged. No mandatory region names, slot picker or Studio controls.

Specify selection, copy, search, word-count and outline behavior in [Frontend and State](../../../docs/architecture/FRONTEND_AND_STATE.md). Use writing content only. Make permitted value edits visibly distinct from changing their protected host. Use the same validation for keyboard, pointer, paste and source edits.

## Acceptance

- Navigate from the first to the last writing span after reflow. Check caret restoration, empty starts, boundary Backspace and Delete, IME input, drag selection and select-all. Copy across fixed content per T01. Refuse a mixed cut, paste or replacement without skipping protected material.
- Verify search results, navigation, writable word counts and field display against independent expectations, including repeated text, a long lock and a table spanning pages. Check valid edits, refusal messages, undo and reopen in narrow and wide windows.
- Reopen an ordinary single-body template with no extra outline wrapper. Verify the Studio still explains and refuses unsupported interior authoring.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Open the seeded document and map keyboard, pointer and field actions to the Store transactions. Record expected navigation and count results.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T15.

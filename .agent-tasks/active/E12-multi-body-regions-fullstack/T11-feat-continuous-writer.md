# E12-T11 · [feat] Make protected boundaries usable in one continuous writer

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T08` · `task/E12-T11-continuous-writer`

## Outcome and scope

Connect `DocumentCanvas`, `DocumentFieldsForm`, `PagedPreview` and `usePreviewBlockActions` to verified owners. Keep a single continuous document with clear protection cues, keyboard navigation, accessible explanations and insertion points on the writable sides. Keep the ordinary outline unchanged. No mandatory region names, slot picker or Studio controls.

Specify selection, copy, search, word-count and outline behavior in [Frontend and State](../../../docs/architecture/FRONTEND_AND_STATE.md). Use writing content only. Make permitted value edits visibly distinct from changing their protected host. Use the same validation for keyboard, pointer, paste and source edits.

## Acceptance

- Navigate from the first to the last writing span after reflow. Check caret restoration, empty starts, boundary Backspace and Delete, IME input, drag selection and select-all. Copy across fixed content per T01. Refuse a mixed cut, paste or replacement without skipping protected material.
- Verify search results, navigation, writable word counts and field display against independent expectations, including repeated text, a long lock and a table spanning pages. Check valid edits, refusal messages, undo and reopen in narrow and wide windows.
- Reopen an ordinary single-body template with no extra outline wrapper. Verify the Studio still explains and refuses unsupported interior authoring.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 writer
- **Claimed At** — `2026-12-26T19:20:19+08:00`
- **Branch / Base SHA / Worktree** — `task/E12-T11-continuous-writer` / `9169699` / `E:/Projects/OneDoc-E12-writer`
- **Modified / Uncommitted** — Two local commits, including DOM selection and caret corrections.
- **Last Green Command** — `npm run verify` on `b909e58`. Independent review passed.
- **Blocker** — T05 publication stopped after the SSH connection closed on port 22. Resume remote operations when connectivity is restored. Keep all local task branches until the corresponding main push succeeds.
- **Next First Action** — After T10, replay commits above 9169699. Use the integrated f4a53f6 tree as the conflict reference. Compare tracked content before the new gate.
- **Decisions** — Preserve the panel toggle and DocumentCanvas together. Retain T12 integration fixes for selection targeting and draft protection.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T15.
- `2026-12-20` — Renumbered this scope as E12-T11 in the revised plan.
- `2026-12-26` — Reviewed local revision `b909e58`. Tier 1 `desktop-6xVJtL` passed with 18 PNGs, 347 frames and 9 expected refusals. The 100-row table occupied five Word pages. `verify-fix.log` includes the range and second-character regressions. Evidence in `.agent-acceptance/2026-12-26-E12-T11/`. Publication pending.

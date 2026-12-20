# E14-T11 · [feat] Fix a selection and restore ordinary editing

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T08`, `E14-T10` · `task/E14-T11-fixed-ranges`

## Outcome and scope

Add fix and release to the range toolbar. Show the entire protected scope, including blank lines, table units, breaks and anchored graphics. Retain a quiet purpose indication and let authors reselect, extend or release a range. Do not ask for a body name or separate editable range.

Persist valid outer ranges using the approved model. Explain a linked structure that would be cut and offer an explicit safe adjustment. If the request splits writing into separate bodies, keep it unavailable until T21. Never merge away editable material to fit the current slot.

## Acceptance

- Fix a multi-page cover and a closing section, revise the cover as author, save and create a detached document. Verify writer and Agent protection after reflow and that permitted edits outside still succeed. Confirm locked formatting and anchored objects in Word.
- Cancel and undo assignment, release, resize and redo. Demonstrate atomic restoration of affected metadata and unchanged document history outside Studio.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Review the current range rules, linked structures and native-shell retention against the paragraph selection output.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T11.

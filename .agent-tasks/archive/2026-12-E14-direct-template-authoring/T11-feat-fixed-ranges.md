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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T19:27:22+08:00`
- **Branch / Base SHA / Worktree** — `main` / `02d4a2e` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `02d4a2e`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Use one exact outer-list change with verified whole objects. Reject interior locks, missing members, unsupported sections and unresolved field exceptions. Use an existing v3 master for the floating anchor. Fresh Word intake retains its narrower import checks.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T11.
- `2026-12-20` — Landed `02d4a2e [feat] Fix and release verified outer ranges in template Studio`. Verified the complete cover (8 units across two pages) including an anchored image, a blank paragraph, one table and a page break, a two-item suffix and an editable middle. Cancellation, release, resize, explicit cell expansion, undo, redo, author edits and reopening passed. The detached document rejected writer and Agent edits at both edges before and after reflow, and accepted ordinary edits. Word expanded from 2 to 4 pages. Its first page matched byte-for-byte at 144 DPI, and only the edited paragraph changed in document.xml. Local evidence under `.agent-acceptance/2026-12-20-E14-T11/head/` contains 25 lossless screenshots and 1,096 frames with no unexpected errors.

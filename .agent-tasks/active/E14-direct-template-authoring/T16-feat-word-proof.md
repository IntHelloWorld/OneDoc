# E14-T16 · [feat] Show complete examples and the real starting document

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T14`, `E14-T15` · `task/E14-T16-word-proof`

## Outcome and scope

Connect the same Studio surface to two Word proofs. Include complete examples and representative values in one. Use the exact document creation path in the other. Recompute linked contents, numbering, section pagination and field results independently. Keep optional original comparison separate.

Switching overlays only changes display. Changing proof content invalidates layout. Show engine, freshness, retry and progress. Preserve a valid reading position, keep old pages visible during refresh and discard late results. A missing engine must never appear as verified Word layout.

## Acceptance

- Compare the clean proof with a newly created and independently exported document. Verify the complete proof contains all sample types and the clean proof includes none. Check different page counts, TOC links and page labels for a sample chapter.
- Exercise mark toggles, switching while rendering, cancellation, missing Word, retry, reopen without the original and return to editing. Confirm no history pollution or nonprinting overlays in either export.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-26T23:19:48+08:00`
- **Branch / Base SHA / Worktree** — `main` / `2558491` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `2558491`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Freeze one document for each proof and all of its pagination rounds. Use original sample selections (the first bounded nonblank selection for linked values, otherwise the field label) in the complete proof. Share initialization and value projection with writing for the starting proof. Keep stale pages visible with their previous mode, without editing targets.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T16.
- `2026-12-26` — Landed `2558491 [feat] Switch between complete and starting Word proofs in Studio`. Includes `d4c3e44` for native projection and cancellation. Windows full verification, independent review and Tier 1 passed. The three-page complete proof matched the unmarked authoring print. The two-page starting proof matched a detached DOCX rendered twice by Word, with stable geometry and zero changed pixels at 144 DPI. Checked representative and initial values, removed samples, links to the surviving chapter, source-free reopen, unsaved edits, undo and redo, page clamping, overlay changes, stale results, cancellation, simulated Word unavailability and real retry. No unexpected errors. See `.agent-acceptance/2026-12-26-E14-T16/proofVerified/` for 21 screenshots and 1,713 frames and the adjacent `proof-FcpfVO/` comparison.

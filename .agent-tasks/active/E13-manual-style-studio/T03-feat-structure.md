# E13-T03 · [feat] Select a single body range in the document tree

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T02` · `task/E13-T03-structure`

## Outcome and scope

Expose source-order structure and short original excerpts for paragraphs, tables, boundaries and relevant header/footer scopes. A group may cover multiple top-level children. Provide an explicit path to every legal cut, even with no PDF anchors. Use stable source identities, independent of PDF page number, display index, text repetition and grouping. Show fixed, body and excluded groupings, counts and current selection.

Allow selection without mutation, set start/end from a block or dropdown, move either end, clear the range, exclude fixed blocks and restore exclusions. The first endpoint can seed a single-block body. Explain inclusive endpoints while preserving the half-open `userTopLevelRange` and `excludedRanges` contract. One continuous body only. Confirm replacement of an existing disjoint range. Prevent internal gaps, invalid cuts and accidental reclassification of excluded or field-bearing blocks.

Respect whole-table boundaries, TOC constraints, section inheritance, page numbering and header/footer scope. Explain an illegal cut and show allowed alternatives. No implicit conversion to style-only. Surface affected fields before applying a boundary change. Commit range, exclusions and affected field state as a single reversible operation through the shared history.

## Integration points

Review `studioZoningModel`, `useStudioZoning`, `studioTrackModel`, rail actions and inspector, `template_pkg/body_structure.rs` and structure DTOs. Prefer extending current structural data to a second interpretation of Word. Review frontend and OOXML specs, plus IPC if data crosses the boundary.

## Acceptance

Cover first/last block, single block, whole document, multi-page range, out-of-order picks, nested table, TOC, section break, no legal body, duplicate excerpts, exclusion recovery and undo/redo. Verify that selection does not modify the source and actual save boundaries match the tree.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T03/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Compare the source group's top-level ranges and legal cut boundaries with the current recommendation-based zoning initializer. Build cases with an indivisible table and a section break.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T03 from design 08 and the manual authoring brief.

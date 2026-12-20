# E12-T11 · [feat] Resolve heading numbers, references and contents across locks

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T10` · `task/E12-T11-numbering-contents`

## Outcome and scope

Apply T01 numbering and reference rules to the ordered input in both numbering implementations, `docx_compiler/bookmarks.rs`, `linked_toc` and `render_service/toc_converge.rs`. Derive outline order and live destinations from logical identities. Preserve authored fixed instructions while recomputing permitted derived values. Do not start a counter or create a target just because ownership changes.

Use the current compiled projection for measured page references. Update [numbering and OOXML](../../../docs/specs/STYLE_AND_OOXML.md). Coordinate shared section and contents work with E14-T14 without requiring its controls.

## Acceptance

- Add paired Rust and TypeScript cases with repeated heading labels, unnumbered subtrees, a genuine restart, section inheritance and a heading moved within its owner. Verify generated labels, cross-references, bookmarks and destinations after growth on each side.
- Check the contents links point to the intended instance and printed page after reflow. Reject missing or duplicate destinations and obsolete pagination results. Test convergence failure explicitly and preserve legacy numbering vectors.
- Keep the original numbered prompt intact. Check the same-section case and a real section change independently. Record actual Word page measurements in T12.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Identify consumers of the single editable range in bookmark, TOC and outline generation. Specify expected destinations before generating output.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T11.

# E12-T07 · [feat] Compile Word content, numbering and linked contents in document order

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T04` · `task/E12-T07-word-assembly`

## Outcome and scope

Use the checked input in `docx_compiler/{slot_plan,body_emitter,sections,native_shell}.rs`. Emit each protected run and writable sequence once in document order. Preserve `w:body` emission order and associate each logical owner with its physical children for linked contents and tracked export. Keep format orchestration outside the compiler.

Preserve inherited section geometry, header and footer links, restart settings, fixed relationships and anchored objects. A lock adds no section, page break, counter reset or target. Test compilation before enabling export.

Apply T01 in both numbering implementations, `docx_compiler/bookmarks.rs`, `linked_toc` and `render_service/toc_converge.rs`. Derive the outline and destinations from logical identities and page references from the current compiled projection. Recompute only permitted derived values. Document the mapping in [Style and OOXML](../../../docs/specs/STYLE_AND_OOXML.md). Coordinate shared files with E14-T14 without depending on its controls.

## Acceptance

### Physical order and sections

- Inspect XML for two locks, equal adjacent text, a table with caption and spacer, a split paragraph, images with reused relationship numbers, an empty-span case and final section properties. Account for zero, one and multiple emitted children without gaps or duplicate ownership.
- Grow one side across a page. Check ordering, section context and asset relationships against an independent expectation, including an explicit section-only control. Reject ambiguous ownership, lost anchors and unsupported structures.
- Run the existing DOCX and tracked Golden suites unchanged. Confirm no change to single-body output and no dependency between `od_format` and `docx_compiler`.

### Numbering, links and contents

- Add paired Rust and TypeScript cases with repeated heading labels, unnumbered subtrees, a genuine restart, section inheritance and a heading moved within its owner. Verify generated labels, cross-references, bookmarks and destinations after growth on each side.
- Check the contents links point to the intended instance and printed page after reflow. Reject missing or duplicate destinations and obsolete pagination results. Test convergence failure explicitly and preserve legacy numbering vectors.
- Keep the original numbered prompt intact. Check the same-section case and a real section change independently. Record actual Word page measurements in T08.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace the current prefix, editable interval and suffix through the slot plan and body emitter. Build a physical child-by-child expectation for the synthetic case.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T10.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T11.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T07 in the revised plan.

# E12-T10 · [feat] Compile the ordered document and record physical Word ownership

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T05` · `task/E12-T10-word-assembly`

## Outcome and scope

Use the approved checked input in `docx_compiler/{slot_plan,body_emitter,sections,native_shell}.rs`. Emit every protected run and writable sequence once in document order. Preserve existing `w:body` emission order. Associate logical owners with the actual emitted children so linked contents and tracked output can use the same evidence. Keep format orchestration outside the compiler and [document the mapping](../../../docs/specs/STYLE_AND_OOXML.md).

Preserve inherited section geometry, header and footer links, restart settings, fixed relationships and anchored objects. A lock adds no section or page break. Test compilation internally before enabling any unverified export.

## Acceptance

- Inspect XML for two locks, equal adjacent text, a table with caption and spacer, a split paragraph, images with reused relationship numbers, an empty-span case and final section properties. Account for zero, one and multiple emitted children without gaps or duplicate ownership.
- Grow one side across a page. Check ordering, section context and asset relationships against an independent expectation, including an explicit section-only control. Reject ambiguous ownership, lost anchors and unsupported structures.
- Run the existing DOCX and tracked Golden suites unchanged. Confirm no change to single-body output and no dependency between `od_format` and `docx_compiler`.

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

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T10.

# E13-T26 · [feat] Rebuild a complete multi-paragraph contents field with live destinations

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T16` · Unblocks `E13-T10`

## Outcome and scope

The illustrated academic case contains an outer native table of contents field across 35 paragraphs and a section transition immediately afterward. Its cached results contain 34 linked rows. Eight internal links have no named target and seven rows have no page reference field. A surviving link cannot rely on an earlier cache. Extend the explicitly selected manual template path to rebuild a complete field from verified live targets while preserving the section boundary and the following body. Give authors an itemized review of changed, added, removed and unresolved entries while the source is available. Never embed the old titles in the detached template. Do not infer a new writing range.

## Acceptance

Cover detached authoring and two different documents. Resolve an existing whole field only after proving its structure. Omit stale labels, recompute page numbers for live targets and ensure all generated links resolve. Cover nested fields, deleted headings, reused names, fixed and editable targets, malformed input, unknown field switches, story references and references outside the field. A partial cut or an unproven retained target remains a blocking error. Confirm the actual illustrated document in Word before accepting T10.

Include targeted tests and the owning specifications. Run `npm run verify`, demonstrate the affected desktop journey, rerender through Word and recheck the letter and course paper. Preserve the Epic’s manual controls, security rules and exact full-document comparison. Keep evidence under `.agent-acceptance/<YYYY-MM-DD>-E13-T26/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Prove the outer field can be replaced without losing its surrounding section breaks or retaining any orphaned row.
- **Decisions** — Use the current headings and flag the changed entries. Keep a separate strict comparison against the original Word pages.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured differences in E13-T16. The author requested live regeneration and an itemized change notice.

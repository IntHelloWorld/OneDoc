# E14-T13 · [feat] Capture and apply styles from a selection

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T09` · `task/E14-T13-capture-styles`

## Outcome and scope

Use the selected paragraph, heading, caption or picture as the source for built-in style and object layout settings. Show effective formatting including inheritance, run exceptions, indentation and numbering. Compare with the target and explain unsupported properties. Require a deliberate destination and a choice between an occurrence and a reusable change.

Integrate the existing format inspector and layout controls into contextual properties. Keep capture independent of fixed or example assignment. Keep image layout and caption behavior reusable without retaining private image bytes. Table style generation belongs to T19.

## Acceptance

- Capture body, heading levels, a caption and picture layout without retyping source metrics. Apply to different content in a detached document and verify numbering, paragraph spacing, image placement and unaffected local exceptions in Word.
- Ensure inspection, cancelled changes and unsupported choices produce no mutation. Test undo, reopening and reassignment. Do not introduce automatic role claiming or custom style categories.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare the source format inspector and named layouts with Word effective properties for a mixed-format heading.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T13.

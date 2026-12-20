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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T20:29:35+08:00`
- **Branch / Base SHA / Worktree** — `main` / `8e13c7b` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `8e13c7b`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Require exact compiled input, logical owner and projected child for inspection. Preserve mixed properties unless a specific run resolves them. Generated prefixes afford whole-heading selection only. Picture placement and caption styling are independent. Treat inherited exact body leading as a minimum for inline drawings while preserving explicit host rules.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T13.
- `2026-12-20` — Landed `8e13c7b [feat] Capture verified Word formatting and reuse text styles and picture placement`. Independent review, both Windows verification runs and Tier 1 passed. Reopened an independent synthetic master after capturing a mixed paragraph, four numbered heading levels, a standalone caption and a right-aligned inline picture. Verified explicit reassignment, cancellation and undo. In two detached Word exports only the target picture paragraph changed. Both media hashes remained stable, the target measured 168 by 57.6 pt, and numbering, local colors and caption text survived. See `.agent-acceptance/2026-12-20-E14-T13/verified/` for 19 lossless screenshots and 1,100 frames.

# E16-T05 · [feat] Generate and revise structured content with review

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A5 · Depends on `E16-T04`

## Scope

Connect one configurable model using the smallest suitable provider integration. If a Sidecar is needed, resolve the new app's own executable or entry point. Show the input scope. Support generation from an instruction and supplied text, continuation and replacement of a selected passage.

Validate proposed content and roles before showing a change for review. Bind acceptance to the requested target and its current revision. Apply one accepted proposal as one undo step. Keep formatting and numbering under template control. Never send template examples, unrelated files or credentials as document context.

## Acceptance

- With a real configured provider and synthetic text, generate two heading levels, paragraphs and a comparison table, continue it and revise one paragraph. Check heading roles, content outside the selection and formatting under both presets.
- Use repeatable tests for reject, cancel, undo, stale targets, malformed proposals, out-of-scope edits and connection failure. Verify no unauthorized change to content, files or templates.
- Confirm request scope and redacted errors, then disable the provider and repeat a manual edit and preview. Recheck offline export in T06.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T18:54:08.9151917+08:00
- **Branch / Base SHA / Worktree** — main / 6f0f410 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Implement export and formatted copy, then verify the full combined journey in E16-T06.
- **Decisions** — Use an optional session-only Chat Completions connection. A strict content proposal cannot change formatting, attach images or select a different target. A document edit, undo or selection change invalidates the active ticket. One accepted proposal is one history entry.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A5. Planning only.
- `2026-12-28` — `6f0f410 [feat] Review scoped model drafts, continuations and revisions before applying edits`. A5 passed with a local Qwen3-8B connection. Three reviewed edits generated two heading levels, paragraphs and a numeric comparison table, continued from the table and revised one selected paragraph. Each undid in one step. A loopback test verified the wire scope and ten refusal, cancellation and failure paths. Both templates and an offline manual image edit matched three independent Word pages. Both verification gates and independent review passed.

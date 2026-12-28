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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Define a single reviewable content proposal and its rejection cases using one selected paragraph.
- **Decisions** — See the [product boundaries](../../../onedoc-next/MVP.md#8-boundaries).

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A5. Planning only.

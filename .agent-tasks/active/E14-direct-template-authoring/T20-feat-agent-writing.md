# E14-T20 · [feat] Expose permitted writing actions to the Agent

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T18`, `E14-T19` · `task/E14-T20-agent-writing`

## Outcome and scope

Provide the writing Agent with the current document's allowed targets, built-in styles, reusable table choices and structured actions for fields, allowed cells, row insertion and new table generation. Prefer existing tools where their validated contracts suffice. Coordinate protocol, typed registry and docs for any required change.

Resolve unambiguous stable targets and recheck document revision, permissions, data shape and capabilities at proposal and acceptance. Route changes through ordinary diff review and support rejection. Prevent generic edit or full-source paths from bypassing the same rules.

## Acceptance

- Exercise a linked value, long cell, added rows and a fresh table with new data through the real frontend and Sidecar. Accept, reject and undo proposals, then reopen and export. Compare the result with equivalent human edits.
- Test ambiguous and stale targets, protected content, mixed batches and sample-only identifiers. Inspect tool reads, search results, prompts, compacted context and error messages for example leaks. Preserve typed errors and optimistic locking.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Inventory existing tools, host validators and the review path before proposing any change to the protocol.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T20.

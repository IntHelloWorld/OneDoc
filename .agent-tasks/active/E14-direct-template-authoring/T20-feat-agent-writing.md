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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-27T00:28:25+08:00`
- **Branch / Base SHA / Worktree** — `main` / `9b810bf` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `9b810bf`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Use the same native permissions and revision binding for manual and Agent writing. Keep review atomic and compare saved row metadata independently of wire key order.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T20.
- `2026-12-27` — Landed `9b810bf [feat] Review permitted Agent field and table actions as one batch`. Real WebView2 and Sidecar against a scripted local provider exercised refusal, stale proposals, review, save, undo and redo. All 48 requests including compaction excluded private markers. Manual, approved and reopened two-page Word exports matched at 144 DPI. Evidence under `.agent-acceptance/2026-12-26-E14-T20/agentVerified/`.

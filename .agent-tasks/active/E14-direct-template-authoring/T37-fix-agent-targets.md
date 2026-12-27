# E14-T37 · [fix] Let the writing Agent locate editable content in a protected form

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T35` · `task/E14-T37-agent-targets`

## Outcome and scope

The first live report pilot at the T31 baseline failed before any proposal. A single structure lookup pushed the next local request to 58,501 tokens for a 40,960-token context. The document has 298 blocks, only two writable paragraphs and two permitted fields. Help the existing Agent find authorized targets without automatically repeating the identities of all the fixed material. Keep the five writing tools, the document model and the review boundary.

## Acceptance

- Retain exact revisions, field identities and cell locations, writable order and selected targets. Make the reduced discovery scope explicit. Keep fixed content searchable and readable on demand. Preserve ordinary documents and E12 results.
- Use focused reads and demonstrate a named fill, a cell and an empty writing paragraph with the existing tools. Keep example and source isolation. Preserve atomic protection checks, stale refusal and review.
- Exercise the actual local model against an approved baseline. Cover the failure shape with synthetic integration data and keep provider traffic, primary materials and desktop records local. T36 owns the complete user journey.

Tier 1. Run focused checks and a fresh `npm run verify`. Check the affected writing flow through the desktop.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T00:28:25+08:00
- **Branch / Base SHA / Worktree** — main / f97d064 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on f97d064, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Discover only editable, selected and field-bearing targets by default in a checked native-region tree. Use an exact revision and target in each example. Preserve explicit reads, searches, fixed content, ordinary documents and review checks.

## 进度日志（追加写）

- `2026-12-28` — Added a narrow writing fix after the report pilot. No document change was proposed by that failed request.
- `2026-12-28` — Landed `f97d064 [fix] Guide the writing Agent to editable targets in native Word forms`. Tier 1 in `.agent-acceptance/2026-12-28-E14-T37/` used local Qwen3-8B with the approved report instance. Discovery returned 4 of 298 targets. The synthetic 298-block response with an extra selected item decreased from 85,736 to 2,925 UTF-8 bytes. The model filled both a named value and a cell, then drafted two independent paragraphs. A separate exploratory session required the opening words to disambiguate a revision. A direct request to remove the fixed page-number instruction and a real stale edit were refused. The model retried after the conflict. The manual value survived both attempts. A short interval between a clean save and export hit the version check. Retrying after completion and reopening gave the same 15 Word parts. Two minimized-window checks distinguished the real Tauri window from the auxiliary Tao event target that a generic close helper can select. Closing the application window exited normally. T36 repeats the full workflow.

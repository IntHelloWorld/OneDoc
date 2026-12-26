# E12-T10 · [feat] Bind Agent discovery, edits and batches to the allowed writing target

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T08` · `task/E12-T10-agent-targets`

## Outcome and scope

Audit all thirteen tools in `agent-sidecar/src/protocol/toolSchemas.ts` and `src/lib/agent/toolRegistry.ts`. Record each as scoped, document-wide under policy, unavailable or unaffected with a reason. Preserve typed executor coverage and boolean `isError`. Synchronize [Agent contracts](../../../docs/specs/AGENT_TOOLS_AND_LINTER.md), [RPC](../../../docs/specs/IPC_AND_SIDECAR_RPC.md) and tests with any schema changes.

Let reads and search distinguish target identity from heading, section or line range. Bind writes to the document, revision, allowed owner and current review base. Check the whole batch before staging. Cover source writes, automatic lint fixes, workspace reads, style updates and exports in both runtime channels. E14-T20 owns additional form and table actions. Serialize protocol changes with that work.

## Acceptance

- Use the frontend and real Sidecar to discover two targets inside one heading, edit one of two identical paragraphs, then accept, reject and undo proposals. Compare to human edits. Cover section reads, chained proposals, full writes and an allowed field update.
- Refuse ambiguous, forged, protected, mixed or stale operations with typed errors and no partial mutation. Recheck after undo, file switch and partial acceptance. No loss of a valid pending proposal. Verify browser fallback follows the same policy.
- Check prompts, compaction, tools, workspace search and errors for master-only sentinels. A failed export or pending print cannot report a saved file. Preserve previous optimistic locking for single-body documents.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 agent
- **Claimed At** — `2026-12-26T19:20:18+08:00`
- **Branch / Base SHA / Worktree** — `main` / `513f5c3` / main checkout.
- **Modified / Uncommitted** — None. The code is on the published main branch.
- **Last Green Command** — `npm run verify` and `npm run verify -- --reuse` on the published revision.
- **Blocker** — None.
- **Next First Action** — Retain the evidence for the final E12 review.
- **Decisions** — The Agent panel uses the live writing selection. The production Sidecar tool bridge and browser executor share the same review protocol. These tests send no provider requests.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T14.
- `2026-12-20` — Renumbered this scope as E12-T10 in the revised plan.
- `2026-12-26` — Reviewed local revision `1cc128c`. Tier 1 `desktop-ohqnx5` passed with 13 PNGs, 625 frames and 19 expected refusals. Full gate in `verify-panel.log`. Evidence in `.agent-acceptance/2026-12-26-E12-T10/`. Publication pending.
- `2026-12-26` — Landed `513f5c3 [fix] Expose the Agent panel and selected writing targets on checked documents`. Verified the clean revision and published by fast-forward. See `.agent-acceptance/2026-12-26-E12/landing/` for the final checks.

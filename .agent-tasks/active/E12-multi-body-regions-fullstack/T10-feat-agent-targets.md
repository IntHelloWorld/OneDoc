# E12-T10 · [feat] Bind Agent discovery, edits and batches to the allowed writing target

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T08`, `E12-T09` · `task/E12-T10-agent-targets`

## Outcome and scope

Audit all thirteen tools in `agent-sidecar/src/protocol/toolSchemas.ts` and `src/lib/agent/toolRegistry.ts`. Record each as scoped, document-wide under policy, unavailable or unaffected with a reason. Preserve typed executor coverage and boolean `isError`. Synchronize [Agent contracts](../../../docs/specs/AGENT_TOOLS_AND_LINTER.md), [RPC](../../../docs/specs/IPC_AND_SIDECAR_RPC.md) and tests with any schema changes.

Let reads and search distinguish target identity from heading, section or line range. Bind writes to the document, revision, allowed owner and current review base. Check the whole batch before staging. Cover source writes, automatic lint fixes, workspace reads, style updates and exports in both runtime channels. E14-T20 owns additional form and table actions. Serialize protocol changes with that work.

## Acceptance

- Use the frontend and real Sidecar to discover two targets inside one heading, edit one of two identical paragraphs, then accept, reject and undo proposals. Compare to human edits. Cover section reads, chained proposals, full writes and an allowed field update.
- Refuse ambiguous, forged, protected, mixed or stale operations with typed errors and no partial mutation. Recheck after undo, file switch and partial acceptance. No loss of a valid pending proposal. Verify browser fallback follows the same policy.
- Check prompts, compaction, tools, workspace search and errors for master-only sentinels. A failed export or pending print cannot report a saved file. Preserve previous optimistic locking for single-body documents.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — List all tool names from the schema and trace each executor, including indirect writes and reads of pending proposals.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T14.
- `2026-12-20` — Renumbered this scope as E12-T10 in the revised plan.

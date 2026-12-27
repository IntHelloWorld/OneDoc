# E14-T27 · [feat] Round-trip a native shell with one editable span

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T26` · `task/E14-T27-native-slot`

## Outcome and scope

Validate the reviewed extent against the pinned original and resolve its relationships on the backend. Reuse native before and after material only after validating passive content and cross-boundary dependencies. Convert only the selected ordinary children using existing capabilities. Reconnect those blocks to a single insertion point. Validate complete and starting proofs, publish a checked master, reopen independently and create a detached writing instance. Reject an unrepresentable selection with the offending location. Leave original, current draft and previous library revision untouched on failure.

## Acceptance

Prove a fixed dynamic field or nontrivial table outside a simple writing span survives a same-content Word export. Remove the working source and reopen, edit the initial text, reflow, save, recover and export again. Assert native ordering, assets, stable bindings and no duplicate or missing content. Check both changed and unchanged outputs. Reject stale source identity, split field or bookmark, lost resources, misplaced sections and unsafe content. Test old readers and human and Agent write boundaries.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T17:55:53+08:00
- **Branch / Base SHA / Worktree** — main / 5fd0862 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 5fd0862, independent review and Tier 1 desktop acceptance passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Landed `5fd0862 [feat] Keep native Word edges around a confirmed editable span through detached writing`. Tier 1 on the final commit used a single-section synthetic DOCX with a double-border merged table, an editable paragraph and a fixed note. The original was moved before publication. Word reference stability and the unchanged detached export both matched at 144 dpi with zero changed pixels. Reopening the library, extending the body, exporting again, then editing and reopening an independent file preserved both edges and the section exactly once. The 54, 198 and 202 character versions contained only ordinary editable content in ODXML. Native capability, receipt, cancellation, Agent and recovery checks passed. The final desktop run had 21 screenshots, 365 frames and no IPC or console issues. See `.agent-acceptance/2026-12-27-E14-T27/hybridB/`. Six-input parity remains a later gate.

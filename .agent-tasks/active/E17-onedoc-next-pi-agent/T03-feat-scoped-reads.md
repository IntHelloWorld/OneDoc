# E17-T03 · [feat] Let the agent inspect an authorized draft

[E17](./EPIC.md) · [Design](../../../onedoc-next/WRITING_AGENT.md) · Depends on `E17-T02`

## Deliverable

Add an Agent view to the writing workspace with instruction, optional material, destination, inspectable scope, run progress, tool activity, answer and stop. Start with read-only operation. Register exactly `get_outline`, `read_blocks` and `search` with Pi at this stage.

## Stream validation

The pinned adapter can repair malformed JSON string literals and Pi can coerce argument types. Retain the per-call argument fragments only in memory until validated, reject malformed JSON and duplicate fields, and compare the uncoerced object with Pi's validated arguments before executing. Preserve the cumulative failure flag even when a later turn ends normally.

## Scope

- Port the original `HostToolBridge`, protocol declaration pattern, host executor registry, event filtering and request correlation. Validate raw arguments against the schema before coercion can change their meaning. Bind instance, configuration revision, run and call IDs through both directions. Return boolean errors. Make duplicate delivery unable to execute a tool twice.
- Project only authorized content. Show selection or an explicit current-document choice. Use run-local handles, position-aware literal matches and paged reads. An image, its caption or an out-of-range block cannot be addressed through another tool. Never send the template, stale conversation data or internal document identifiers.
- Use Pi sequential execution and the [run lifecycle](../../../onedoc-next/WRITING_AGENT.md#one-run). Enforce step, time, repetition and size limits. Distinguish accepted prompts, turns and terminal events. Keep session text in memory. Switching away or canceling invalidates pending results.

## Acceptance

- With the real provider, locate a repeated value, read the correct row and identify the associated section. Show the tool sequence and the exact eligible data locally. Compare all transmitted fields against an allowlist with the fake provider. Verify no history entry or dirty-state change.
- Cover empty and changed selections, duplicate headings, paging, malicious source instructions, attempts to read an image, unknown commands, replayed calls and old-instance replies. Include cancellation during a host call and after the terminal event but before presentation.
- Exercise disabled AI, the three direct assistant actions and offline editing after the run. Migrate relevant tool, prompt-fencing and session-isolation tests without expecting a workspace session file.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E17
- **Claimed At** — 2026-12-29T23:01:27.2627092+08:00
- **Branch / Base SHA / Worktree** — main / cab82a2 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and the required acceptance checks.
- **Blocker** — None
- **Next First Action** — Introduce candidate-only changes and the guarded writer transition for E17-T04.
- **Decisions** — Three read tools use scoped handles and single-use pages. A missing acknowledgement retires the session. A crossed stop and cancellation drops the answer. A new question starts with a fresh transcript.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T03. Planning only.
- `2026-12-29` — `cab82a2 [feat] Let Pi inspect an authorized OneDoc Next draft`. Both clean gates, isolated build, independent review and Tier 1 passed. The first five-turn run ended with a provider error and no edits. A fresh Pi request used outline, search and read in four turns (9.3 seconds, 5217 input and 375 output tokens). It identified the payment section, row 3 and 40 of 50 at 80 percent. Five eligible blocks excluded the image and caption. Saved state and history were unchanged. Three direct actions used an isolated fixture. Manual editing and saving worked offline.

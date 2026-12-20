# E12-T02 · [feat] Validate ordered ownership and whole transactions in Rust and TypeScript

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T01` · `task/E12-T02-writing-ownership`

## Outcome and scope

Apply the approved decision in `models/writing_policy.rs`, the matching frontend types and `src/lib/writingPolicy.ts`. Validate the current structure and compare a proposed transaction to its trusted baseline. Reuse the same rules for every later path. Keep the immutable policy separate from editable membership as specified by the ADR. Never authorize a target using its page, label, heading, text or current index.

Exercise both validators with shared synthetic vectors. Integrate validation at the model boundaries without exposing new authoring or write paths. Update the [document contract](../../../docs/specs/OD_FORMAT_AND_ODXML.md) and typed wire contracts as applicable.

## Acceptance

- Accept insertion on both writable sides of a lock, reordering within one owner, and legal field values. Check empty and adjacent ranges, last-block deletion, multiple locks, fixed outer edges and the section-only control against T01.
- Reject gaps, overlap, duplicate or dangling IDs, forged ownership, swapped identical blocks, cross-lock moves, broken field hosts, split anchors and indirect restyling. One illegal operation invalidates the whole batch. Assert matching Rust and TypeScript decisions and meaningful locations.
- Exercise existing unprotected, edge-only, field-only and combined policies. Preserve their validation, wire shape, command parity and zero-null behavior. No special case limited to exactly two writable spans.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Read the approved decision and pair the current prefix and suffix checks in both validators with the shared acceptance matrix.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T02.

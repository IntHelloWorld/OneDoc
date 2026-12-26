# E12-T02 · [feat] Validate writing ownership and preserve it through ODXML

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T01` · `task/E12-T02-ownership-odxml`

## Outcome and scope

Apply T01 in `models/writing_policy.rs`, the matching frontend types and `src/lib/writingPolicy.ts`. Compare every proposed transaction to the trusted baseline. Separate immutable policy from editable membership. A page, label, heading, text or current index cannot authorize a target.

Preserve the same ownership in `od_format` and `src/lib/odxml`. The legacy canonical writer can omit block IDs and restore edges by ordinal. [ADR-0017](../../../docs/adr/0017-multi-body-writing.md) requires explicit owner and block IDs for the new `od-multibody` root. Reject missing identities before normalization. Never restore them by ordinal. Account for identity through normalization, reconciliation and repeated round trips. Distinguish displayed source from canonical disk bytes where required. Keep new authoring and write paths closed.

Use shared positive and negative Rust and TypeScript vectors outside the sixteen existing profile-less cases. Document the encoding, missing data, validation and read/write behavior in the [document contract](../../../docs/specs/OD_FORMAT_AND_ODXML.md) and update affected typed wire contracts.

## Acceptance

### Ownership and changes

- Accept insertion on both writable sides of a lock, reordering within one owner, and legal field values. Check empty and adjacent ranges, last-block deletion, multiple locks, fixed outer edges and the section-only control against T01.
- Reject gaps, overlap, duplicate or dangling IDs, forged ownership, swapped identical blocks, cross-lock moves, broken field hosts, split anchors and indirect restyling. One illegal operation invalidates the whole batch. Assert matching Rust and TypeScript decisions and meaningful locations.
- Exercise existing unprotected, edge-only, field-only and combined policies. Preserve their validation, wire shape, command parity and zero-null behavior. No special case limited to exactly two writable spans.

### Encoding and recovery of identities

- Round-trip duplicated text, empty and split paragraphs, significant spaces, headings, image references, a whole table and linked field hosts. Compare canonical bytes and ordered owners in both languages after repeated saves.
- Reject missing, duplicate, rearranged, fabricated or ambiguous structural evidence before lenient normalization can discard it. A source edit cannot transfer an existing identity across a lock or turn structural markup into ordinary text.
- Keep ordinary and single-body serialization and tolerant legacy reads unchanged. Run both Golden suites and prove the existing fixture files are untouched.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 core
- **Claimed At** — `2026-12-26T16:59:45+08:00`
- **Branch / Base SHA / Worktree** — `main` / `e0f47d0` / main checkout. Integration and worker branches removed.
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `0f454b2`, then `npm run verify -- --reuse` on main.
- **Blocker** — None for T03. No change to the live desktop, IPC or storage routes.
- **Next First Action** — Build a detached instance with fresh owner, block and occurrence IDs from a verified master. Keep `runs: []` for an empty paragraph and preserve the exact XML. Resume only after the requested pause following T02.
- **Decisions** — Use the separate [version 2 policy and codecs](../../../docs/specs/OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans). The operation scope is internal to replay. Opening canonical XML cannot authorize the instance or its edits.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T02.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T04.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T02 in the revised plan.
- `2026-12-26` — Landed `0f454b2 [feat] Validate multi-body ownership and preserve identities in ODXML`. Tier 0 and independent review passed. The shared suite covers two blank starts without fields, the 13 block variants with three writable owners, 36 malformed encodings and 32 transactions. The 16 legacy pairs remain unchanged. Final verification passed 1,333 Vitest, 34 Sidecar, RPC smoke, 53 integration and 702 Rust tests. Local results in `.agent-acceptance/2026-12-26-E12-T02/`. Paused at the user's request with T03 unclaimed.

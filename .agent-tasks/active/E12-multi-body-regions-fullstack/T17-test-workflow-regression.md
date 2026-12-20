# E12-T17 · [test] Lock the end-to-end writing and compatibility matrix

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T16` · `task/E12-T17-workflow-regression`

## Outcome and scope

Add durable tests across the [canonical test layout](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#3-test-directory-layout-constraints--automated-matrix). Reuse the synthetic fixtures and compare against independently specified owner order, permitted changes, visible content and physical output. Include the real frontend and Sidecar boundary, native container, recovery and output paths without private resources or an installed Office dependency for the portable gates.

Keep production fixes separate. Record a reproducible desktop fixture recipe for T18. Update the [testing guide](../../../docs/guides/DEVELOPMENT_AND_TESTING.md) and [overview](../../../docs/architecture/OVERVIEW.md) as required.

## Acceptance

- Cover two detached instances and a three-span control. Edit each side, undo, partially accept an Agent proposal, recover, reopen, export and compare fixed units, fields, assets and tracked locations. Exercise duplicate text, changed IDs and rapid switches.
- Assert atomic failures for corrupt capability data, stale writes and proposals, cross-lock operations, unsupported migration and bad output correspondence. Verify no master-only leak across indexing, recovery or serialized artifacts.
- Run unmodified legacy fixtures and single-body controls. Exercise both accepting and refusing paths. Preserve deterministic outputs, typed protocol parity and regression coverage for the T06 matrix. Leave actual Word and earlier-binary replay to T18.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Map each Epic acceptance case to existing focused tests, then add only missing cross-boundary coverage and independent expected results.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T17.

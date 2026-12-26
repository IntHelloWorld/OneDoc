# E12-T12 · [feat] Create independent documents and test the full template workflow

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T04`, `E12-T10`, `E12-T11` · `task/E12-T12-template-reuse`

## Outcome and scope

Connect verified multi-body masters to library import and document creation in `commands/authoring.rs` and the Store. Use the same validated projection as the seeded tests. Recheck the exact master revision and create the destination exclusively. Keep creation separate from updating a library entry or upgrading an existing document. Preserve refusal of unsupported Studio operations until E14-T21.

Apply T01 to upgrade, rollback, reattachment and Save As. Check every protected range in `template_pkg/attach_align.rs` and `attach_anchors.rs`. Update [template](../../../docs/specs/STYLE_AND_OOXML.md), [IPC](../../../docs/specs/IPC_AND_SIDECAR_RPC.md) and [state](../../../docs/architecture/FRONTEND_AND_STATE.md) contracts.

Consolidate the tests shipped with each feature and fill cross-module gaps using the [canonical test layout](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#3-test-directory-layout-constraints--automated-matrix). Compare the synthetic workflow to independent expectations for owner order, permissions, visible content and physical output. Exercise the real frontend and Sidecar boundary, native container, recovery and exports. Keep portable tests independent of private resources and installed Office software. Document the fixture recipe for T13 and update the [testing guide](../../../docs/guides/DEVELOPMENT_AND_TESTING.md) and [overview](../../../docs/architecture/OVERVIEW.md) as required.

## Acceptance

### Creating and upgrading documents

- Import a validated synthetic master, remove source access, reopen and create A and B through ordinary controls. Make the library unavailable and edit A. Verify B, the master and the source are byte-identical to their baselines. Inspect nested snapshots and media for unwanted material.
- Exercise a compatible reviewed update under T01 and a conflicting split, merge or changed anchor. Preserve edits and field values, or explicitly refuse before mutation when mapping is unsupported. Verify cancel, stale library revision, missing pin, interrupted write and rollback.
- Prove an ordinary template continues to create its prior single-body format. Provide the verified logical operation, preconditions, errors and fixture recipe for E14-T21 without implementing its gesture.

### Cross-module regression coverage

- Cover two detached instances and a three-span control. Edit each side, undo, partially accept an Agent proposal, recover, reopen, export and compare fixed units, fields, assets and printed locations. Exercise duplicate text, changed IDs and rapid switches.
- Assert atomic failures for corrupt capability data, stale writes and proposals, cross-lock operations, unsupported migration and bad output correspondence. Verify no master-only leak across indexing, recovery or serialized artifacts.
- Run unmodified legacy fixtures and single-body controls. Exercise both accepting and refusing paths. Preserve deterministic outputs, typed protocol parity and regression coverage for the T04 matrix. Leave actual Word and earlier-binary replay to T13.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 reuse
- **Claimed At** — `2026-12-26T19:40:14+08:00`
- **Branch / Base SHA / Worktree** — `task/E12-T12-template-reuse` / `f4a53f6` / `E:/Projects/OneDoc-E12-reuse`
- **Modified / Uncommitted** — The T12 branch is retained at `4ebe097`. The same worktree now holds the T13 candidate branch with the T08 follow-up.
- **Last Green Command** — `npm run verify` on `4ebe097`. Independent review passed.
- **Blocker** — T05 publication stopped after the SSH connection closed on port 22. Resume remote operations when connectivity is restored. Keep all local task branches until the corresponding main push succeeds.
- **Next First Action** — Once T10 and T11 have landed, compare the integrated base before replaying commits above f4a53f6. Do not replay the additional T08 commit from the candidate branch a second time. Reverify the rebased revision before publication.
- **Decisions** — Import, create, delete and export require checked library revisions. Upgrade is an explicitly reviewed separate copy. No Studio gesture has been added.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T16.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T17.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T12 in the revised plan.
- `2026-12-26` — Reviewed local revision `4ebe097`. `verify-final.log` passed with 1,436 Vitest, 36 Sidecar, RPC smoke, 59 integration and 788 Rust tests. Tier 1 `desktop-zM3Nmz` covered independent creation and upgrade with 17 unchanged digests, 23 screenshots and 273 frames. T13 repeated the combined workflow including an actual process restart. Evidence in `.agent-acceptance/2026-12-26-E12-T12/`. Publication pending.

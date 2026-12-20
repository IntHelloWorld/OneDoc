# E12-T16 · [feat] Create independent documents and guard template updates

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T06`, `E12-T14`, `E12-T15` · `task/E12-T16-detached-creation`

## Outcome and scope

Connect verified multi-body masters to the existing library, import and new-document flows in `commands/authoring.rs` and the Store. Use the same validated projection as the seeded test paths. Recheck the exact master revision and create the destination exclusively. Keep creation separate from updating a library entry or upgrading an existing document. Preserve explicit refusal of unsupported Studio operations until E14-T21.

Implement the T01 rules for upgrade, rollback, reattachment and Save As. Check all protected ranges when comparing template versions, including `template_pkg/attach_align.rs` and `attach_anchors.rs`. Update [template](../../../docs/specs/STYLE_AND_OOXML.md), [IPC](../../../docs/specs/IPC_AND_SIDECAR_RPC.md) and [state](../../../docs/architecture/FRONTEND_AND_STATE.md) contracts.

## Acceptance

- Import a validated synthetic master, remove source access, reopen and create A and B through ordinary controls. Make the library unavailable and edit A. Verify B, the master and the source are byte-identical to their baselines. Inspect nested snapshots and media for unwanted material.
- Exercise a compatible reviewed update under T01 and a conflicting split, merge or changed anchor. Preserve edits and field values, or explicitly refuse before mutation when mapping is unsupported. Verify cancel, stale library revision, missing pin, interrupted write and rollback.
- Prove an ordinary template continues to create its prior single-body format. Provide the verified logical operation, preconditions, errors and fixture recipe for E14-T21 without implementing its gesture.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Recreate the T06 master in a clean library. Follow template validation through detached creation, then inventory update and reattachment entry points.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T16.

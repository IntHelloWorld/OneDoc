# E12-T05 · [feat] Bind opening, saving and recovery to the checked writing instance

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T04` · `task/E12-T05-save-recovery`

## Outcome and scope

After a Go decision, connect the validated seeded documents to the desktop through `fileOpenService.ts`, the typed IPC layer and native commands. Restore IDs and source from the checked document. Use the exact source writing revision for explicit save, Save As, autosave and native FIFO recovery. [Save As](../../../docs/adr/0017-multi-body-writing.md#saving-recovery-and-output) creates fresh instance identities and a separately bound snapshot while preserving the original. Validate on both queue publication and restore, including `odRecoveryStorage.ts` and `recovery.rs`. Keep any operation that cannot preserve ownership unavailable.

Document the [IPC](../../../docs/specs/IPC_AND_SIDECAR_RPC.md), [state](../../../docs/architecture/FRONTEND_AND_STATE.md) and persistence changes. Keep the master, writing snapshot and user document distinct when paths or library versions change.

## Acceptance

- Open the synthetic pair without the source or library. Verify fresh state, current revision, Save As, reopen and crash restoration using a draft containing permitted changes on both sides. Seed it through the native recovery guard before testing interactive edits in T06. Check asset identity, history boundaries and absence of author-only material.
- Exercise queued writes during file switch, stale recovery after external replacement, missing or forged policies and cancellation. Preserve the newer file and last valid draft. Ignore late replies for the other instance. Recovery must never silently reopen as an ordinary document.
- Test short-circuited unsupported paths and ordinary recovery alongside the new IPC fixtures. Exercise recovery and refused overwrite in the real WebView.

Tier 1. Run `npm run verify` and exercise this path in `npm run tauri dev` using WebView2 CDP. Keep lossless PNGs, transition frames and logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Check T04 evidence, then follow a protected package from native open to the Store and the serialized recovery queue.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T07.
- `2026-12-20` — Renumbered this scope as E12-T05 in the revised plan.

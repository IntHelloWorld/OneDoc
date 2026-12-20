# E12-T03 · [feat] Round-trip the master and derive a writing-only snapshot

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T02` · `task/E12-T03-master-projection`

## Outcome and scope

Implement the approved authoring operation on validated logical ranges in `render_service/studio_authoring` and `template_pkg/{authoring,writing}.rs`. Cover fixing, resizing and releasing an interior range including split and merge effects. Require explicit conflict handling for affected fields, tables, section properties and anchors. Leave the Studio gesture and its current refusal untouched.

Validate a synthetic `.odtpl`, reopen prospective bytes and derive a detached writing snapshot. Map each master reference, field occurrence and owned object to the correct writing identity when `initialize_writing` regenerates block IDs. Define the package checks in [Style and OOXML](../../../docs/specs/STYLE_AND_OOXML.md).

## Acceptance

- Round-trip the same-section case and two locks with outer material. Releasing a lock restores ordinary writing in order. Reject a partial table, detached anchor, stale selection or unresolved linked reference before publication.
- Project twice with independent document identities. Check all references, fixed styles and required relationships. Preserve shared live assets once per package and remove original archives, master-only content, proof strings and unreferenced assets from writing bytes.
- Check purpose, revision, supported features, resource limits and deterministic serialization for identical input. Reject mismatched metadata, dangling assets and unsafe objects. Retain legacy bytes on unchanged controls. Supply a reproducible synthetic master for T04 without a Studio workaround.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace how authoring bytes are reopened and how writing block IDs and field hosts are regenerated. Construct the smallest valid case through those paths.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T03.
- `2026-12-20` — Routed the synthetic master to T04 for package and compatibility checks.

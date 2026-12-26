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

- **Claimant / Session** — Codex / E12 core
- **Claimed At** — `2026-12-26T17:22:40+08:00`
- **Branch / Base SHA / Worktree** — `main` / `e2326af` / main checkout. Task and worker branches removed.
- **Modified / Uncommitted** — None. Local evidence under `.agent-acceptance/2026-12-26-E12-T03/`.
- **Last Green Command** — `npm run verify` on `4bdbe50` and `npm run verify -- --reuse` on main.
- **Blocker** — None.
- **Next First Action** — Use both synthetic masters in `workspace/` with `render_service::multi_body::open_master` and the pinned revision. Repeat all three readers on the actual document bytes in T04.
- **Decisions** — The v4 authoring and writing APIs are native only. The layout revision binds the canonical compiler shell. Reject loss of section content when removing examples. Keep desktop activation closed.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T03.
- `2026-12-20` — Routed the synthetic master to T04 for package and compatibility checks.
- `2026-12-26` — Landed `4bdbe50 [feat] Validate multi-body masters and derive detached writing snapshots`. Independent review and Tier 0 passed with 1,333 Vitest, 34 Sidecar, RPC smoke, 53 integration and 717 Rust tests. Checked split, resize, release, linked table cells, artwork, detached instances and rejected substitutions. Readers `76b6789`, `771f139` and `f0a6ecb` refused both generated masters on direct open, lookup and import, left the libraries empty and preserved all input bytes. The earlier document probes still require replacement with T04 output.

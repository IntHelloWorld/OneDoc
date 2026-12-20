# E12-T05 · [feat] Validate protected packages and guard native file replacement

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T03`, `E12-T04` · `task/E12-T05-document-package`

## Outcome and scope

Integrate the validated master projection and codecs in `od_format/{container,protection,revision}.rs`. Produce real synthetic `.od` packages for compatibility testing. Bind the manifest, exact writing snapshot, policy, document, profile, ordered protected blocks, field markers and asset bytes. Reopen candidate bytes before publishing. Keep incompatible input out of normal editing until the compatibility check.

Apply the native checks to open, asset access and workspace extraction, including `extract_od_plain_lines` when there are no fields. Recheck source and existing destination revisions under the native write guard. Reject missing pins, conflicting destinations and stale writes. Keep exclusive creation. Document the [container rules](../../../docs/specs/OD_FORMAT_AND_ODXML.md).

## Acceptance

- Open packages with and without fields. Repeated saves of identical input are deterministic. Validate fixed pictures and shared media after removal of an unrelated editable reference. Preserve live assets needed by both sides.
- Remove or alter capability evidence, snapshot purpose, IDs, marker hosts, protected content and asset bytes individually. Exercise malformed XML and ZIP inputs. Refuse before recovery, extraction, plain-text indexing or overwrite. Test forged IPC proposals against the trusted baseline.
- Cover save, Save As, concurrent creation, stale sources, replaced destinations and write failures. Compare existing files byte for byte on rejection and ensure no partial output. Keep the public creation path closed and provide the exact generated controls to T06.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace checked package reads, workspace extraction, protected binding verification and destination revision checks with the T03 and T04 controls.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T05.

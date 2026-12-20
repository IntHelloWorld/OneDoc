# E12-T04 · [feat] Persist protected documents and verify compatibility with older readers

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T02`, `E12-T03` · `task/E12-T04-document-compatibility`

## Outcome and scope

Integrate the T02 codecs and T03 projection in `od_format/{container,protection,revision}.rs`. Bind the manifest, exact writing snapshot, policy, document, profile, ordered protected blocks, field markers and asset bytes. Reopen candidate bytes before publishing. Keep public creation and desktop access to the new format closed during compatibility testing.

Apply native checks to open, asset access and workspace extraction, including `extract_od_plain_lines` when there are no fields. Recheck source and existing destination revisions under the native write guard. Reject missing pins, conflicting destinations and stale writes. Keep exclusive creation. Document the [container rules](../../../docs/specs/OD_FORMAT_AND_ODXML.md).

For each compatibility pass, allow one working day. Use disposable copies of the T03 master and the actual synthetic `.od` produced here. Run pinned, unmodified readers from three generations in isolated workspaces, using the last pre-change reader with inline fields, a fixed-edge-only reader and a reader predating protection. Exercise master import and reopen, document open, recovery and rewrite where applicable. Open each generation's valid controls in the current reader.

## Acceptance

### Package integrity and writes

- Open packages with and without fields. Repeated saves of identical input are deterministic. Validate fixed pictures and shared media after removal of an unrelated editable reference. Preserve live assets needed by both sides.
- Remove or alter capability evidence, snapshot purpose, IDs, marker hosts, protected content and asset bytes individually. Exercise malformed XML and ZIP inputs. Refuse before recovery, extraction, plain-text indexing or overwrite. Test forged IPC proposals against the trusted baseline.
- Cover save, Save As, concurrent creation, stale sources, replaced destinations and write failures. Compare existing files byte for byte on rejection and ensure no partial output. Retain the exact generated controls for the compatibility pass.

### Required compatibility check

- Each older reader accepts its own controls and refuses incompatible masters and documents before publishing writable state or flattening on resave. Test combined capabilities, field-free packages and stripped or contradictory evidence in the new reader.
- Prove legacy content, single-body layout and permissions survive the new reader. Document any independent overwrite limitation separately. Do not claim protection against unrelated writers.
- Record the reader revisions, operations, expected and actual results, before/after byte comparisons and local evidence location in the task log. Require a Go decision in the handoff before closing T04. Record No-Go if refusal or byte preservation cannot be reproduced. Keep activation closed, identify the failing contract, revise T01 or schedule focused fixes and repeat the failed check. Recheck after any change to the discriminators or emitted shape.

Tier 0. Run `npm run verify` and record the result. Keep reader binaries, packages and raw logs local. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace checked package reads, workspace extraction, protected binding verification and destination revision checks with the T02 and T03 controls.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T05.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T06.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T04 in the revised plan.

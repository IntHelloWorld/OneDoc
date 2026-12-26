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

- **Claimant / Session** — Codex / E12 core
- **Claimed At** — `2026-12-26T17:38:08+08:00`
- **Branch / Base SHA / Worktree** — `main` / `60d370f` / main checkout. Task and worker branches removed.
- **Modified / Uncommitted** — None. Local evidence under `.agent-acceptance/2026-12-26-E12-T04/`.
- **Last Green Command** — `npm run verify` on `e315311` and `npm run verify -- --reuse` on main.
- **Blocker** — None.
- **Next First Action** — Use both checked synthetic documents for T05 and T07. Repeat the historical matrix if the emitted shape changes and again at T13.
- **Decisions** — Compatibility Go. Only the native checked reader accepts this family until T05. A separate legacy overwrite remains possible on `76b6789`.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T05.
- `2026-12-20` — Planned the scope and acceptance criteria for E12-T06.
- `2026-12-20` — Consolidated both scopes and their acceptance criteria under E12-T04 in the revised plan.
- `2026-12-26` — The current reader reopened seven legacy documents and four masters, checking canonical document XML, layout revisions, style hashes and edge and field permissions. The T03 masters generated real `candidate.od` and `candidate-with-fields.od` packages (SHA-256 `d06a86b2373c8ecf6b5802b15ad191a4f234bd91ca3ce303764b1c3ce1bccfe3` and `e45fedfc54d67adbae396c545917810520b492d452eb51d759ec76cc8585e9f4`). The T01 readers at `76b6789`, `771f139` and `f0a6ecb` accepted their valid controls and refused both new masters on open, library lookup and import, both new documents on open and text extraction, and both XML roots as expected. No writable state was returned. The two readers with recovery guards refused before the callback. All 15 original inputs per generation were byte-identical after each run. An independent ordinary writer changed separate scratch copies only on `76b6789`. Logs, packages, hashes and screenshots remain in `.agent-acceptance/2026-12-26-E12-T04/` under `fixture.log`, `workspace/`, `historical/`, `persistence2.log` and `desktop-6uIxVn/`.
- `2026-12-26` — Landed `e315311 [feat] Bind multi-body documents to checked snapshots and guarded publication`. Independent review and full verification passed with 1,333 Vitest, 34 Sidecar, RPC smoke, 53 integration and 738 Rust tests. Save As uses exclusive creation even for another spelling of the source path. The original startup favicon 404 reproduced on the main baseline. Tier 1 passed in `desktop-pkee6n/` with 5 lossless screenshots, 79 transition frames, 14 expected refusals, 8 unchanged file hashes and zero unexpected errors. Both new documents were rejected by legacy access and recovery without replacing the open ordinary file or its last valid draft.

# E12-T06 · [spike] Prove compatibility against actual earlier readers

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T05` · Non-PR investigation

## Outcome and scope

Time box each pass to one working day. In isolated workspaces run unmodified earlier readers from pinned revisions against real T03 and T05 output. Include the last pre-change reader with inline fields, an edge-only reader and an ordinary reader predating protection. Identify the supported control for each. Exercise master import and reopening, `.od` open and applicable recovery and rewrite paths. Open the corresponding old controls in the new reader.

Use disposable copies only. Log the revision matrix, operation, expected and actual result and before/after byte comparison. Keep artifacts local and distinguish refusal during open from a separate old writer overwriting a destination.

## Acceptance

- Each older reader accepts its own controls and refuses incompatible masters and documents before publishing writable state or flattening on resave. Test combined capabilities, field-free packages and stripped or contradictory evidence in the new reader.
- Prove legacy content, single-body layout and permissions survive the new reader. Document any independent overwrite limitation separately. Do not claim protection against unrelated writers.
- Record Go only with reproducible refusal and byte preservation for supported paths. On failure or missing evidence keep activation closed, identify the failing contract, revise T01 or schedule focused fixes and repeat. Recheck after any change to the discriminators or emitted shape.

Tier 0. Run `npm run verify` and record reproducible earlier-reader results. Keep all packages, binaries and logs local.

## 实测结论与裁决

Record the environment, revisions, results, local evidence location, Go or No-Go decision and downstream changes here. Do not commit experimental code.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Pin actual reader revisions and create an isolated copy set from the native writer plus known-good controls for each generation.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T06.

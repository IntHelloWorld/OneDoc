# E12-T01 · [docs] Decide how separated writing areas survive edits and upgrades

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E11`, `E14-T02` · `task/E12-T01-writing-contract`

## Outcome and scope

Use the [verified case](../E14-direct-template-authoring/T02-spike-authoring-cases.md#decision-on-protected-interior-writing) and [ADR-0015](../../../docs/adr/0015-direct-template-authoring.md) with [ADR-0016](../../../docs/adr/0016-inline-writing-fields.md). Write a dedicated decision under the next available number in the [ADR index](../../../docs/adr/README.md). Identify exactly which clauses change and preserve prior text. Keep the current format reference accurate until each implementation lands.

Compare at least two ways to represent ownership. Trace a split, extension, release, merge, empty span, undo and reflow with repeated text. Specify authoritative ordering, stable IDs and their lifetimes, insertion affinity, last-block deletion, fresh copies versus moves, field hosts, whole tables, anchors, section inheritance and upgrade conflicts. Define how a writer and an Agent distinguish two targets within one heading. Specify source, proposal, history, recovery, ordinary Word and PDF output obligations. Defer multi-body Word Track Changes export.

## Acceptance

- Draw the complete master → writing snapshot → ODXML and `.od` mapping with one valid and one refused transaction. Define which facts are immutable, which change on edit and how the native boundary proves ownership. Include a stale whole-document rewrite which preserves the fixed text but swaps the two sides.
- Specify required discriminators, prior-reader matrix, budgets, downgrade refusal, migration and rollback. Show actual earlier-reader behavior on disposable candidate envelopes and valid controls. A larger positive schema number or an optional property alone is inadequate. T04 repeats this with real emitted packages.
- Obtain and record an independent technical review, reviewed revision, findings, resolutions and explicit approval here before closing. A negative or inconclusive result keeps implementation gated. Revise the decision and affected task specs and repeat review. No production code, prototype commits or UI changes.

Tier 0. Run `npm run verify` and record the result. Keep the earlier-reader probes and their artifacts local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare the real same-section edits with the edge policy, canonical XML and tracked alignment. Identify the next free ADR number and pin prior reader revisions.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T01.
- `2026-12-20` — Linked the earlier-reader replay to the persistence checks in T04.
- `2026-12-26` — Deferred multi-body Word Track Changes at the user's request. Removed T09 from the active scope and T10 prerequisites. Kept T10 through T13 IDs, ordinary exports, in-app review and single-body regression checks. The deferred spec remains in Git at `5cd07c2`.

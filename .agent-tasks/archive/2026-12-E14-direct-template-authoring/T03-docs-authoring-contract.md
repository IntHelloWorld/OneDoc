# E14-T03 · [docs] Review the template lifecycle and page mapping contracts

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T01`, `E14-T02` · `task/E14-T03-authoring-contract`

## Outcome and scope

Use the two spike verdicts to write the architectural decision for authoring. Separate the immutable reference, mutable draft, saved reusable master, proof inputs and detached writing document. Define how an ordinary unmarked document becomes editable without a manually chosen body. Document how retained samples are disclosed, stripped and replaced by neutral examples.

Specify stable anchors, versioned rendering and hit confidence, conflict resolution, history and the allowed mutations for a writer or Agent. Define compatibility for existing single-slot templates, capability rejection, asset ownership, package validation and export obligations. Cover field identity, repeatable cells and table styles. Use the next available ADR number and link affected specs. Leave multiple independent bodies to E12.

## Acceptance

- Account for the [observed workflows](./T02-spike-authoring-cases.md#workflow-exit-checks) and [measured selection limits](./T01-spike-page-targets.md#measurements-and-release-budgets). Distinguish structural hints from safe insertion points, and test older readers against indispensable capabilities before permitting a new writing format.
- Walk the proposed contract through save, reopen without the source, empty-start writing, sample stripping, undo, external changes and a rejected unsafe edit. Show which existing decisions remain in force. Get independent review and record an explicit decision before dependent code work.
- Resolve any No-Go findings by revising downstream scopes and dependencies before closing. Keep current API and format reference tables accurate. This PR contains documentation only.

Tier 0. Run `npm run verify` and record the results. Keep any private test inputs and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 architecture review
- **Claimed At** — `2026-12-20T15:51:39+08:00`
- **Branch / Base SHA / Worktree** — `main` / `6b99344` / main checkout
- **Modified / Uncommitted** — Landed, pushed and removed the documentation branch and worktree.
- **Last Green Command** — `npm run verify` on the task branch and main.
- **Blocker** — None for the architecture decision.
- **Next First Action** — Use the approved design for T04 and T05. Reserve multi-body support for the separately approved E12 decision.
- **Decisions** — Accepted ADR-0015 after independent review. Preserve legacy behavior, admit qualified Word targets and validate a writing-only projection.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T03.
- `2026-12-20` — Started the architecture review on the two accepted investigations.
- `2026-12-20` — `cd0f2f5 [docs] define editable template masters and Word page selection`. Tier 0 passed on branch and main. Independent reviewers confirmed the compatibility split, isolation and cross-page generation checks. No runtime changes.

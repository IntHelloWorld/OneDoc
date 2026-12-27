# E14-T25 · [docs] Define the hybrid authoring contract

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T21` · `task/E14-T25-hybrid-contract`

## Outcome and scope

Record the decision in a new ADR and the owning workflow spec. Retain supported unmarked authoring, ordinary undo, current masters, existing single-slot templates and E12 documents. Specify how a pinned Word source becomes a draft with reviewed native boundaries before conversion, how it is detached and how it is reopened. Identify which guarantees need a new reader and which can reuse a validated native shell.

## Acceptance

Review an example with editable text surrounded by fixed content, an interior fixed statement, a linked footer and a rejected active object. Address user consent, selection evidence, dependency closure, version refusal, example isolation, sample-free writing, safe recovery, two proofs and changes after selection. Keep broad editor expansion out of this release.

Tier 0. Run a fresh `npm run verify` and independent review.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-27T17:18:57+08:00
- **Branch / Base SHA / Worktree** — main / 339adc7 / merged branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 339adc7, independent review passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Landed `339adc7 [docs] Define selective Word conversion and native fixed regions in Studio`. Approved the source-first workflow in ADR-0019. The existing typed paths keep their current guarantees. Full verification and independent review passed.

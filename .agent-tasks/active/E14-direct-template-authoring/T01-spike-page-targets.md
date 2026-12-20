# E14-T01 · [spike] Prove safe targeting on Word pages

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E13` · Non-PR investigation

## Outcome and scope

Use the local page probe as a starting point. Reconstruct an independent target set on the long tender and at least one other retained DOCX with different layout. Exercise real illustrations where available and identify added synthetic controls separately. Keep all prototypes local. Time box this investigation to two working days.

Compare document identities, Word ranges and PDF geometry against independently labeled glyphs, cell interiors, objects and XML-backed formatting marks. Include whitespace, empty paragraphs, split paragraphs, cell borders, merges, landscape pages, manual breaks, repeated text, reverse and cross-page drags, zoom and a preceding edit that causes repagination.

## Acceptance

- Count eligible, mapped, correct, wrong and unresolved targets per class and distance from edges. Reproduce the unguarded and guarded cases on separate controls. Any wrong accepted edit, stale write or unsupported target accepted by guessing is a No-Go. Require successful ordinary selections for every core class on held-out examples.
- Record hardware and renderer settings. Separate cold first paint and first usable selection from warm page navigation, hover, drag, memory and edit-to-fresh-page timing. Include sample sizes and p50/p95 for repeated cases. Set measurable per-class coverage and latency budgets for T06, T08 and T22 before implementation. A failure requires a revised downstream plan.

Tier 0. Run `npm run verify` and record the results. Keep any private test inputs and evidence local.

## 实测结论与裁决

Record the environment, observed results, evidence location, Go or No-Go decision and downstream changes after the investigation. Do not commit prototype code.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Read the local page-probe report and list which assertions still need independent Word or OOXML controls.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T01.

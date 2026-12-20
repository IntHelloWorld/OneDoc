# E14-T06 · [feat] Resolve page positions to document targets

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T05` · `task/E14-T06-page-map`

## Outcome and scope

Bind Word story and range information to logical identities and actual PDF geometry per revision. Resolve visible text spans and offsets, paragraph fragments, table cell origins, picture anchors and rendered bounds. Handle page origin, rotation, zoom and device scaling consistently. Keep table interval selection distinct from cell targeting.

Map paragraph and cell endings, tabs, spaces, manual line and page breaks, section boundaries and page-break-before settings using structural evidence. Expose line-level hints or unresolved targets for ambiguous marks. Natural wrapping, automatic pagination, generated numbers and tab stops must never become inserted characters.

## Acceptance

- Apply the [measured gates](./T01-spike-page-targets.md#measurements-and-release-budgets) per layout. Retest unguarded and guarded hits at disjoint positions, including the fill edge. Start with a 2.5 pt cell uncertainty band on the studied layouts and include device rounding and measured layout uncertainty. Refuse unbounded errors. Verify centered single-picture paragraphs against PDF objects. Require independent evidence for space hits, and withhold contiguous spaces, field terminators and off-page hints.
- Use independent controls from T01 and new deterministic fixtures for repeated words, merged or empty cells, drawings, inline pictures and discontinuous fields. Record wrong and unresolved hits separately and enforce the coverage thresholds. No nearest-neighbor writes across uncertain edges.
- Verify position-to-target and target-to-fragments at multiple zooms on desktop. Invalidate old mappings on reflow, render replacement and document or view switches. No stale rectangle can authorize a mutation.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Review T01 ground truth alongside Studio source geometry and document inspection identities.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T06.

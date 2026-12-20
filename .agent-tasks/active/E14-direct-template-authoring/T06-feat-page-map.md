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

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T17:35:11+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a3ae8b3` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `a3ae8b3`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Bind a click to a verified physical page output. Allow inspection of confirmed local positions without granting an edit offset for a non-linear paragraph. Withhold uncertain edges and generated content. Keep all samples and captures local.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T06.
- `2026-12-20` — Landed `a3ae8b3 [feat] Resolve Word page targets from verified story ranges and PDF geometry`. Replayed 80 pages against their own Word PDF and independent labels. All 453 text centers, 351 cell centers, 1,404 cell insets at 4 pt, four pictures and 80 endpoint pairs passed. The guarded controls had zero wrong hits. Of 634 space controls, 162 were confirmed and 472 withheld. The full drag matrix remains in T08. Tier 1 verified fit and three fixed zooms, same-revision replacement, authoring reflow and session isolation. Independent review and both full Windows runs passed. See T22 for timing and memory gaps.

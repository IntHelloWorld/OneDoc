# E05-T11 · [feat] Preserve independent script emphasis in ordinary text and marks

[E05](./EPIC.md) · Depends on `E05-T01` · `task/E05-T11-script-emphasis`

## Outcome and scope

The third and sixth original files independently set complex-script bold or italic in ordinary text and paragraph marks. Preserve on, off and inheritance independently of the other script. Keep existing stored documents and legacy paired Word emission stable. Include typed mark and supported table handling where representable. Do not relax field, symbol, section or object validation.

## Acceptance

Check isolated complex-script overrides, opposite explicit states, malformed declarations, absence, paragraph marks, editing, ODXML and detached DOCX. Verify the next actual rejection on the two retained inputs and retain existing golden assertions.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T12:24:51+08:00
- **Branch / Base SHA / Worktree** — `main` / `8ee3102` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `8ee3102`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Resolve ordinary and complex-script properties independently. Preserve legacy paired switches. Check that no output role introduces an inherited emphasis or highlight when the source text or mark leaves that slot unset.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `8ee3102 [feat] Preserve independent Word script emphasis and reject unintended inherited formatting`. Tier 1 scriptsA checked the paragraph marks, individual runs and detached AST. A regular weight emitted by the existing body profile on the final run remained independent of the explicit complex-script italic reset. The first original matched two stable Word references on all three pages. The script emphasis fixture matched on its single page as well. The third original progressed to a top-level bookmark end at child 28 and the sixth to a mixed break at child 43. The five refusals produced no template. Evidence is local under `.agent-acceptance/2026-12-27-E05-T11/`.

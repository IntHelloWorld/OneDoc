# E05-T04 · [feat] Retain paragraph bottom borders in ordinary authoring

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T04-paragraph-borders`

## Outcome and scope

The first retained file has three explicit paragraph bottom rules that disappear on direct detached export. Carry validated bottom rule style, width, space and color with the paragraph layout through authoring, writing, edits and compilation. Require precise diagnostics for unsupported combinations rather than dropping them. Do not accept arbitrary XML.

## Acceptance

Exercise positive rules, absence, malformed values, layout interning and detached save and reopen. Check three bottom rules in the original, including their physical dimensions and color. Compare stable pairs of independent Word renders and report any remaining differences without a tolerance.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T09:46:49+08:00
- **Branch / Base SHA / Worktree** — `main` / `6c01b8e` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `6c01b8e`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Retain measured paragraph rules and reject malformed edges and unbound paragraph prefixes before slicing. Keep original role switches independent.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `6c01b8e [feat] Preserve measured paragraph bottom borders in direct Word templates`. Tier 1 on the clean commit preserved the three bottom rules (12, 6 and 6 eighth-points), their gaps, colors and all 747 text characters through source removal, independent reopen and detached export. Both reference prints were stable. The desktop output still differed by 165,090 pixels with preset typography. Earlier native source-style comparison had 5,546 differences on page three. T05 and T06 track these independently.

# E05-T04 · [feat] Retain paragraph bottom borders in ordinary authoring

[E05](./EPIC.md) · Depends on `E04` · `task/E05-T04-paragraph-borders`

## Outcome and scope

The first retained file has three explicit paragraph bottom rules that disappear on direct detached export. Carry validated bottom rule style, width, space and color with the paragraph layout through authoring, writing, edits and compilation. Require precise diagnostics for unsupported combinations rather than dropping them. Do not accept arbitrary XML.

## Acceptance

Exercise positive rules, absence, malformed values, layout interning and detached save and reopen. Check three bottom rules in the original, including their physical dimensions and color. Compare stable pairs of independent Word renders and report any remaining differences without a tolerance.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Unclaimed
- **Claimed At** — Pending
- **Branch / Base SHA / Worktree** — Pending
- **Modified / Uncommitted** — None
- **Last Green Command** — Pending
- **Blocker** — None
- **Next First Action** — Reproduce the gap with a synthetic DOCX and check the retained case.
- **Decisions** — Preserve all legacy golden fixtures and reject unsupported combinations explicitly.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.

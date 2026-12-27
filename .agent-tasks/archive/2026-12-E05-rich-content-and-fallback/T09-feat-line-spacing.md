# E05-T09 · [feat] Preserve before and after spacing in hundredths of a line

[E05](./EPIC.md) · Depends on `E05-T04` · `task/E05-T09-line-spacing`

## Outcome and scope

The five-page and long originals use beforeLines or afterLines. Carry typed values and their precedence through effective ordinary paragraph layout, profile validation, serialization and native Word emission. Keep automatic spacing and any unsupported combinations explicit.

## Acceptance

Compare omission, zero, values with simultaneous absolute spacing, inheritance, malformed and excessive values. Test direct conversion through re-export and legacy absence, plus the retained-file preflight.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T11:57:49+08:00
- **Branch / Base SHA / Worktree** — `main` / `974a4bf` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `974a4bf`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep nonzero inherited line counts over later absolute spacing. Distinguish explicit zero, automatic spacing and omission. Check both preview and detached target styles when the numbering choice is none. Reject unrepresentable table and role inheritance.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `974a4bf [feat] Preserve line-based paragraph spacing through direct Word authoring`. Tier 1 spacingC exercised eight spacing cases including inherited values and explicit zero through independent export. The explicit-leading fixture and the first three-page original matched fresh stable Word references with zero changed pixels. The other five retained inputs still failed safely without publication. An earlier implicit-leading control differed by 4,285 pixels on one page, consistent with the separate default leading discrepancy. Local evidence is in `.agent-acceptance/2026-12-27-E05-T09/`.

# E05-T03 · [fix] Validate story ownership per source section

[E05](./EPIC.md) · Depends on `E08` · `task/E05-T03-section-stories`

## Outcome and scope

Four retained documents fail at the header and footer check because the same variant occurs in different sections. Two and eight sections in the measured layouts carry four and 24 valid references. Resolve each direct section separately before pruning. Keep all reachable references, inherited bindings and passive resources during direct import. Preserve the strict single-section and legacy paths.

## Acceptance

Reject duplicate declarations in one section, nested or malformed carriers, unresolved links and wrong part kinds. Test inherited, shared, inactive and disconnected parts. Verify both retained layouts get past false duplicate detection. Keep publication closed for unsupported body or section layouts pending end-to-end detached representation. Do not drop a section or assume that making it through this check proves an editable master.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T09:20:42+08:00
- **Branch / Base SHA / Worktree** — `main` / `0f51ff4` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `0f51ff4`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Scope source validation to the owning section. Keep publication closed for inline sections until their layouts can survive source removal and reflow.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `0f51ff4 [fix] Validate direct Word headers and footers within their source sections`. Passed 1,508 Vitest and 815 Rust unit tests, integration and golden checks. Four verified original files passed header and footer validation in the desktop application. Preview and save stopped at a table style, a script-specific emphasis flag, a floating table and a highlight respectively. No unsupported master was published. A single-section control retained both stories after removal, reopen, creation and export. Evidence in `.agent-acceptance/2026-12-27-E05-T03/storyA/`.

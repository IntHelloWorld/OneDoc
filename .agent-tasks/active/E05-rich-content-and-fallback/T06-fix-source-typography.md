# E05-T06 · [fix] Seed direct Studio typography from the pinned source

[E05](./EPIC.md) · Depends on `E14-T09` · `task/E05-T06-source-typography`

## Outcome and scope

Opening the first retained input through the desktop exposed preset typography in the detached output. The native comparison had used source-derived defaults. Use the immutable session source to initialize the applicable typography for new direct Word drafts. Keep edits authoritative and preserve existing masters, reference-only access and unsupported-content diagnostics. Do not import source names, example text or page stories as typography.

## Acceptance

Exercise initial defaults, explicit overrides and reopening a saved template. Verify that draft render and saved output use the same style and that the original path is unnecessary after import. Check the first retained input through the desktop and compare the detached output against double-rendered Word references across all pages.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T10:12:04+08:00
- **Branch / Base SHA / Worktree** — `main` / `ef452d9` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `ef452d9`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Seed only the body role of a new direct DOCX draft. Preserve explicit edits, document defaults and valid inheritance. Check the pinned bytes once. Never re-analyze the original when reopening the master.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `ef452d9 [fix] Seed direct Studio body typography from the pinned DOCX source`. Desktop source removal, master reopen, detached creation and DOCX export of the first retained input matched two stable Word references on all three pages at 144 DPI with zero differing pixels. Text, emphasis resets, grids, widths, rules and alignment were independently checked. The other five inputs returned consistent render and save errors without publishing a partial master. See E14-T22 for remaining blockers. Evidence under `.agent-acceptance/2026-12-27-E05-T06/sourceA/` and `word-CbJBAP/`.

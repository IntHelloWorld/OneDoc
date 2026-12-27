# E05-T10 · [feat] Keep distinct paragraph settings in a long template

[E05](./EPIC.md) · Depends on `E05-T04` · `task/E05-T10-paragraph-capacity`

## Outcome and scope

The long original has at least 211 distinct ordinary paragraph layouts across the 975 paragraphs which pass isolated inspection. Another 197 items could contribute additional layouts. Give the paragraph dictionary an independent bound of 512 definitions. Preserve the separate limits on headings, tables, names, ID syntax, XML and archive sizes. Avoid retaining duplicate definitions or scanning a large list repeatedly during direct conversion.

## Acceptance

Check old and extended collections, 512 versus 513, generated IDs when changing roles, and retained metadata size. Exercise import, independent save and reopen, writing and DOCX output with more than 211 distinct layouts. Confirm older readers reject oversize collections and document the compatibility boundary.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T11:08:22+08:00
- **Branch / Base SHA / Worktree** — `main` / `3a47215` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `3a47215`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Reserve the dictionary of an implicit new draft for its source. An explicitly chosen base keeps its definitions. Preserve the separate heading, table, name and archive bounds. Older readers reject profiles with more than 64 paragraph layouts.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `3a47215 [feat] Retain up to 512 distinct paragraph layouts in long templates`. Full verification passed after a timed-out development run and two corrections to fresh-draft isolation. In WebView2, opening a new source after a full dictionary and switching directly from the opened master both succeeded. The 512 paragraphs survived detached creation and Word export with 512 distinct after-spacing values. The writing profile occupied 109,078 bytes. The first retained original matched two stable Word references across all three pages. The additional synthetic 21-page comparison found 506,198 different pixels with implicit line height. The first 64 exported paragraphs plus styles, settings and numbering match the previous compiler output byte for byte on the corresponding 64-paragraph control. Track implicit line spacing separately from dictionary capacity. See local `.agent-acceptance/2026-12-27-E05-T10/largeC/`, `word-s4rGMF/`, `word-1BncGH/` and `small/`.

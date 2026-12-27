# E05-T10 · [feat] Keep distinct paragraph settings in a long template

[E05](./EPIC.md) · Depends on `E05-T04` · `task/E05-T10-paragraph-capacity`

## Outcome and scope

The long original has at least 211 distinct ordinary paragraph layouts across the 975 paragraphs which pass isolated inspection. Another 197 items could contribute additional layouts. Give the paragraph dictionary an independent bound of 512 definitions. Preserve the separate limits on headings, tables, names, ID syntax, XML and archive sizes. Avoid retaining duplicate definitions or scanning a large list repeatedly during direct conversion.

## Acceptance

Check old and extended collections, 512 versus 513, generated IDs when changing roles, and retained metadata size. Exercise import, independent save and reopen, writing and DOCX output with more than 211 distinct layouts. Confirm older readers reject oversize collections and document the compatibility boundary.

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

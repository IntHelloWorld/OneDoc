# E13-T19 · [feat] Preserve validated native vector drawings in fixed Word stories

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T18` · Unblocks `E13-T10`

## Outcome and scope

Introduce a native Word package policy for explicitly supported EMF and WMF records. Retain placement, size, relationships and content types in fixed body, header and footer stories across sanitized template save, import, snapshot and DOCX export. Require bounded parsing, canonical internal paths, valid records and explicit diagnostics. Inspect nested metafile comments and private escape records. Never accept arbitrary payloads by extension or expose the new formats through the generic image picker or WebView data URIs. Record the decision in an ADR and update the owning specifications.

## Acceptance

Test valid minimal vector records and the required bitmap-bearing EMF record sequence. Reject malformed, oversized, unsupported, external and ambiguous inputs. Verify the fixed drawing against its original page in Word through a fresh template and two documents. Confirm excluded body graphics are removed, and check leak audit and the original raster contracts.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T19/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / native vectors`
- **Claimed At** — `2026-12-19T11:41:28+08:00`
- **Branch / Base SHA / Worktree** — `main` / `370d49e` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on task and main. Desktop delivery through two independent documents and three byte-identical regressions passed.
- **Blocker** — None for the fixed artwork.
- **Next First Action** — Check the inline equation separately in T20.
- **Decisions** — Keep validated EMF and WMF records inside native fixed Word stories only. Omit private duplicate metafile data. See ADR-0012.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `370d49e [feat] preserve validated native vector drawings in fixed Word stories`. After fresh import, the first four pages matched in A. The only cover change in B was the second author occurrence. Both short diagnostic bodies leave T10 open. See `.agent-acceptance/2026-12-19-E13-T19/`.

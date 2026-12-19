# E13-T19 · [feat] Preserve validated native vector drawings in fixed Word stories

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T18` · Unblocks `E13-T10`

## Outcome and scope

Introduce a native Word package policy for explicitly supported EMF and WMF records. Retain placement, size, relationships and content types in fixed body, header and footer stories across sanitized template save, import, snapshot and DOCX export. Require bounded parsing, canonical internal paths, valid records and explicit diagnostics. Inspect nested metafile comments and private escape records. Never accept arbitrary payloads by extension or expose the new formats through the generic image picker or WebView data URIs. Record the decision in an ADR and update the owning specifications.

## Acceptance

Test valid minimal vector records and the required bitmap-bearing EMF record sequence. Reject malformed, oversized, unsupported, external and ambiguous inputs. Verify the fixed drawing against its original page in Word through a fresh template and two documents. Confirm excluded body graphics are removed, and check leak audit and the original raster contracts.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T19/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the specific T10 observation on a minimal example.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.

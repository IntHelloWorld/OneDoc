# E13-T18 · [spike] Decide how to reproduce fixed artwork and inline equation appearances safely

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

A fixed EMF drawing lost its relationship and placement on sanitization. A separate writable equation uses a WMF preview nested inside an OLE object. Investigate whether each individual visible element can be represented by a validated inert rendition at its exact inline extent under ADR-0010. Distinguish ordinary editable PNGs from fixed artwork. Never activate objects, copy embedded binaries, allow vector containers through the raster policy or use a page image.

## Acceptance

Require reproducible Word evidence for each graphic, independent of the surrounding body. Specify safe rejection and an actionable diagnostic when no safe conversion is possible. Record the decision and split approved implementation and tests into separate tasks. Keep T10 blocked until the original visible artwork and the substantive writing region both pass.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T18/`.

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

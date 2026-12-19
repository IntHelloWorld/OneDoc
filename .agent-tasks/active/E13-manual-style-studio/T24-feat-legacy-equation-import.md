# E13-T24 · [feat] Import supported legacy equations without object activation

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T23` · Unblocks `E13-T10`

## Outcome and scope

Use the typed equation path for supported records. Bind the source object and display unambiguously. Validate container, stream, record, nesting and size limits. Resolve the author-facing export choice before choosing a default. Any appearance-only option must be explicitly authorized, independently validated and accompanied by a warning about editability. Never copy opaque object data into the master or output.

## Acceptance

Test malformed and unsupported records without activating an object. Verify the observed inline formula as part of a fresh authored document and a changed second document. Compare expression structure, placement, baseline, number and editability separately from the full Word pixel gate.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T24/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Bind the legacy reader to validated document relationships after T23.
- **Decisions** — Prioritize native editable Word equations. Convert supported legacy MathType expressions to that representation afterward. Do not choose a static fallback.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.
- `2026-12-19` — The author chose editable native Word math first and legacy MathType compatibility second. Keep pixel evidence separate.

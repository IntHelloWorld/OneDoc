# E13-T24 · [feat] Import supported legacy equations without object activation

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T23` · Unblocks `E13-T10`

## Outcome and scope

Use the typed equation path for supported records. Bind the source object and display unambiguously. Validate container, stream, record, nesting and size limits. Resolve the author-facing export choice before choosing a default. Any appearance-only option must be explicitly authorized, independently validated and accompanied by a warning about editability. Never copy opaque object data into the master or output.

## Acceptance

Test malformed and unsupported records without activating an object. Verify the observed inline formula as part of a fresh authored document and a changed second document. Compare expression structure, placement, baseline, number and editability separately from the full Word pixel gate.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T24/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 equations`
- **Claimed At** — `2026-12-19T12:52:34+08:00`
- **Branch / Base SHA / Worktree** — `main` / `f7c568f` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Tier 1 two fresh documents, separate Word edits and reopens, native equation and letter regression controls passed.
- **Blocker** — None.
- **Next First Action** — Continue T17 and T16. Keep the full illustrated template test open in T10.
- **Decisions** — Convert supported inline Equation.DSMT4 records to native Office Math after strict validation. Do not activate or carry the embedded object. Warn about font, width and baseline changes.

## 进度日志（追加写）

- `2026-12-19` — Split from the equation investigation in E13-T20.
- `2026-12-19` — The author chose editable native Word math first and legacy MathType compatibility second. Keep pixel evidence separate.
- `2026-12-19` — Landed `f7c568f [feat] convert supported inline MathType equations to native Office Math`. The converted expression, its whitespace and its number survived. Word edited both x and z to y. The isolated modern-report control differed by 1,236 ink pixels after alignment at 144 dpi. See `.agent-acceptance/2026-12-19-E13-T24/`.

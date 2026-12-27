# E14-T28 · [feat] Keep section and story ownership through reflow

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T33` · `task/E14-T28-native-sections`

## Outcome and scope

Preserve checked native section carriers, margins, orientation, page borders, headers and footers, inheritance and restarts around writing spans. Preserve fixed run breaks, bookmark relationships, live safe fields and numbering without expanding the ordinary editor. Validate passive drawings and reachable dependencies against the package limits. Flag unrepresentable cross-boundary dependencies before applying changes.

## Acceptance

[Source inventory](./T32-spike-native-safety.md) — Check the live field and native contents across the two sides, dormant stories, external template attachments, links inside fields and long bookmark ranges.

Use the two- and eight-section originals, adjacent boundaries, linked and unlinked stories, landscape pages, page number resets and a volatile field. Inspect detached XML and relationships and compare paired Word renders after unchanged replay and a paginating edit. Reject ambiguous or dangling references atomically. Never activate or silently drop embedded objects.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / native sections
- **Claimed At** — 2026-12-27T18:55:18+08:00
- **Branch / Base SHA / Worktree** — main / 79c0681 / E:/Projects/OneDoc. The reviewed subset landed from task/E14-T28-native-sections at base 7e7dda0. The task branch and temporary worktrees were removed.
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify at 79c0681, independent review, Tier 1 for original 3 and detached edits of originals 1 and 3, then npm run verify -- --reuse on main.
- **Blocker** — The mandatory two- and eight-section originals still fail admission. Case 2 has a volatile TIME field, a TOC with an internal hyperlink and a PAGEREF across the writing span, and four numbered styles. Case 6 has a hidden style switch, a URL-bearing field and alternate drawing data. Synthetic section fixtures do not clear these gates. Keep external template settings in case 5 and embedded objects in case 4 outside the admitted route.
- **Next First Action** — Start a fresh task branch from main. Use reference-summary.json to test paired cached TOC fields and unique bookmark targets on opposite sides in case 2, including a mutation invalidating one target. Verify field safety, live TIME stability and style numbering before testing case 2 unchanged and after reflow. Require the same original-file checks for case 6. Keep T22 blocked.
- **Decisions** — The delivered route has one writing span. Preserve the unmarked workflow, defer general editor changes and keep the full six-source pixel criteria. Do not follow external links, flatten fields, activate objects or synthesize missing stories.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.
- `2026-12-27` — T27 follow-up measured the retained children containing an element name outside its supported vocabulary for the six T32 intervals. Lower bounds in source order were 35/51, 23/49, 60/83, 280/297, 189/332 and 1190/1190. The scan reads only document XML, checks the pinned inputs and makes no rendering or admission claim. Two runs matched. See `.agent-acceptance/2026-12-27-E14-T28/` for the local breakdown. Hold the embedded object in case 4 for a safe explicit decision.
- `2026-12-27` — Moved the single-section example to T33. Keep the two- and eight-section cases and cross-boundary checks here.
- `2026-12-27` — Landed `d807365 [feat] Preserve Word sections and their native dependencies around one writing span` as a partial delivery.
- `2026-12-27` — Landed `79c0681 [fix] Validate implicit styles, allocation bounds and native role ownership before replay`. The final incremental checks passed after closing the application. Full verification passed with six Vitest workers after timeouts at the default concurrency. No deadline or comparison tolerance changed.
- `2026-12-27` — Original 3 matched the stable Word reference on all eight pages at 144 DPI. The 64-character paragraph grew to 2,704 characters and the export grew to eleven pages, retaining the last section's 1, 2, 3 page labels and all 83 fixed children. Generated two- and eight-section fixtures separately verified orientation, linked footers, a restart at 7 and story replacement.
- `2026-12-27` — In an empty library with only two independent document copies, used Replace, Undo, Redo, Save, file switching and export. Embedded templates stayed byte-identical. The two changed exports matched the equal-content library versions on seven and eleven pages with zero pixel differences. See `.agent-acceptance/2026-12-27-E14-T28/evidence.md`. Cases 2 and 6 still require independent admission and verification.

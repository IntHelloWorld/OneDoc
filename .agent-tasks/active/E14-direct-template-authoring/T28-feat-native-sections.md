# E14-T28 · [feat] Keep section and story ownership through reflow

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T27` · `task/E14-T28-native-sections`

## Outcome and scope

Preserve checked native section carriers, margins, orientation, page borders, headers and footers, inheritance and restarts around writing spans. Preserve fixed run breaks, bookmark relationships, live safe fields and numbering without expanding the ordinary editor. Validate passive drawings and reachable dependencies against the package limits. Flag unrepresentable cross-boundary dependencies before applying changes.

## Acceptance

[Source inventory](./T32-spike-native-safety.md) — Check the live field and native contents across the two sides, dormant stories, external template attachments, links inside fields and long bookmark ranges.

Use the two- and eight-section originals, adjacent boundaries, linked and unlinked stories, landscape pages, page number resets and a volatile field. Inspect detached XML and relationships and compare paired Word renders after unchanged replay and a paginating edit. Reject ambiguous or dangling references atomically. Never activate or silently drop embedded objects.

Tier 1. Run targeted regression checks and a fresh `npm run verify`. Exercise the changed path in `npm run tauri dev` with an isolated profile, lossless screenshots, transition frames, console and IPC checks. Keep all original documents and evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Locate section carriers and relationship ownership before removing the selected content.
- **Decisions** — Preserve the supported unmarked workflow. Keep general editor expansion deferred.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.

# E16-T03 · [feat] Create and reuse style templates against a standard sample

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A3 · Depends on `E16-T02`

## Scope

Build the style template library and editor. Present eight collapsible style groups beside a Word preview of the shared sample. Put numbering and page settings outside the count. Reuse the renderer from T02.

Support named local templates, editing a preset as a copy, opening a saved template, restoring defaults, explicit refresh and pending, confirmed or unused groups. Valid defaults can be saved even with pending groups. Keep the sample separate from user documents.

## Acceptance

- Change a heading, first-line indent, header cell and just one caption role. Confirm only the intended roles change in Word. Change numbering and margins and verify the refreshed preview.
- Exercise pending, confirmed, restored and unused groups, including all unused. Check count, validation, duplicate-name handling and progress after restart.
- Save a custom template from a preset. Verify the preset is intact after reopening and that the template contains no sample text or media.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Walk through the eight groups against the two T02 presets and map each control to a rendered example.
- **Decisions** — See the [product boundaries](../../../onedoc-next/MVP.md#8-boundaries).

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A3. Planning only.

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

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T18:15:25.5948593+08:00
- **Branch / Base SHA / Worktree** — main / 9534c91 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Connect the manual editor and local document snapshots without a model dependency.
- **Decisions** — Built-in presets are immutable. Named templates store settings and review state independently. Updates check the saved revision. Only explicit selection applies a revised copy to a document.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A3. Planning only.
- `2026-12-28` — `9534c91 [feat] Edit and reuse eight style groups in a local template library`. Independent review, both verification gates and Tier 1 passed. A3 confirmed four of seven applicable roles and the all-unused case, enforced duplicate, stale and invalid settings checks, and preserved the template across restart. Word confirmed precisely the four modified roles. Ten pages matched at 144 dpi.

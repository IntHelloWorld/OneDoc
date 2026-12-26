# E14-T21 · [feat] Connect fixed interior ranges to independent writing

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T02`, `E14-T11`, `E14-T20`, `E12` · `task/E14-T21-interior-locks`

## Outcome and scope

Use the [separated-writing case](./T02-spike-authoring-cases.md#decision-on-protected-interior-writing). Keep the numbered directions fixed while growing the preceding narrative and the following set of entries independently, within one section. E12 owns any new multi-body migration, dedicated approved ADR, format capabilities, write routing, and ordinary output compilation. Consume its verified contract here. Never ship a second apparent target against a single-slot engine. Keep E12 independent of E14 completion.

Fix the statement in the paragraph strip. Derive legal editing targets internally and keep the UI continuous. Preserve one selection gesture and no required region names. Reopen a detached document and independently revise content on both sides without moving the protected material in document order.

## Acceptance

- Test human editing, Agent targeting, a mixed replacement crossing the fixed material, section changes, undo, reflow, save/reopen, ordinary Word and PDF export under the approved contract. Check old single-body templates retain their behavior.
- Verify the two independent targets survive reordering on either side, selective Agent edits and recovery. A legacy single-slot reader must refuse the incompatible document before mutation. Verify that a new section alone creates no target.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## E12 integration contract

Keep the existing Studio refusal until all four dependencies land. See [E12-T13](../../archive/2026-12-E12-multi-body-regions-fullstack/T13-spike-desktop-acceptance.md) for the verified implementation at `2a53c38`, the release decision and local evidence under `.agent-acceptance/2026-12-26-E12/`. Recheck the landed revision before connecting the paragraph strip.

1. Resolve the gesture to complete, contiguous typed blocks in master order. Call `review_range` in `render_service/studio_authoring/ranges.rs` with the current native master, its lowercase 64-digit revision and generation, and the exact block before-images for `Fix`, `Resize` or `Release`. A resize or release also names the existing fixed owner.
2. Present the returned moves, retired owners, affected tables, anchors, sections, linked occurrences and single-span result. Pass the entire approved impact to `RangeReview::confirm` against the current master and revision. On `STUDIO_PAGE_STALE` require reselection. On `OD_PROTECTED` refuse the change. Releasing the last interior lock requires separate representability checks before saving to an older format.
3. Validate the resulting master with `build_master`. Keep the immutable library revision and use exclusive `create_od_file` with `directAuthoring`, matching template ID, shell hash, revision and profile. `CheckedMaster::initialize_writing` derives the writing snapshot. Use the native writing session for edits and proposals. Page geometry and section boundaries never grant ownership.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Read the T02 decision and verify the prerequisite E12 contract and its landing evidence before opening this integration path.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T21.
- `2026-12-26` — Recorded the E12 range review and writing contract for later integration. All prerequisites remain in force.
- `2026-12-26` — Confirmed the E12 landing and desktop acceptance. The remaining E14 prerequisites and integration scope are unchanged.

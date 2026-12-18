# E13-T11 · [spike] Validate the technical report and its forms through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Non-PR investigation

## Outcome and scope

Time-box the technical report to one working day. Recreate the report using the local recipe. Confirm which sections are writable, where fields belong in the fixed forms and which tables need to remain native. Distinguish fidelity of a preserved native table from support for writing a new table in the body.

Inspect merged and shaded cells, grid widths, padding, row heights, line positions, continuous section breaks, anchored graphics and visible vector content. Check whole-table boundaries and the same field in a repeated or ambiguous context. Compare both ordinary and locked regions.

## Checks

Compare selected source cells and actual Word output. Trace a mismatch to a structural cut, field rewrite, cleanup, editable table conversion, section assembly or unsupported media. Pull in individual E05 capabilities only where the intended workflow requires them. Do not weaken sanitization or unlock protected scopes to satisfy a visual test.

## Acceptance

The report must pass the [Word and reuse checks](./EPIC.md). Change a fixed form value, verify the correct occurrence and restore the original. Check every unaffected cell and border. Grow the writable material and verify layout transitions, graphics and page numbering. Repeat the impacted earlier cases after repairs.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T11/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

Record the tested revision, environment, observed result, first failure if any, Go/No-Go decision and follow-up task IDs here. Omit document contents, filenames, hashes and machine-specific paths.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Map the actual editable and fixed parts of each form, including the exact cell coordinates and story locks.
- **Decisions** — A requirement to preserve a complex fixed table does not automatically imply a new editable table model.

## 进度日志（追加写）

- `2026-12-18` — Added technical report acceptance with focused checks for form fields and complex tables.

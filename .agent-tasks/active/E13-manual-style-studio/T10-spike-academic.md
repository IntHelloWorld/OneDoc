# E13-T10 · [spike] Validate three academic layouts through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Non-PR investigation

## Outcome and scope

Time-box the three academic cases to two working days. Make three independent templates using the original documents and their local T02 recipes. Record which heading levels, paragraphs and cover fields the user must be able to edit.

- For the academic report, check the shaded cover table, heading hierarchy, contents page, page references, dynamic time field and section transition. Diagnose source instability before comparing.
- For the course paper, check title and underlined fields, first-page and inherited stories, VML, table position and spacing around section breaks.
- For the illustrated thesis, inspect figure placement, visible vector artwork, contents references, alternate stories and footer text boxes. Use the same markup visibility on both renders. Preserve security rules for embedded objects.

## Checks

Inspect cross-referenced bookmarks and TOC behavior before accepting boundaries. Distinguish a missing fixed asset from an editable figure that failed to import. If safe layout reproduction is unavailable, identify the exact unsupported case and route it to a dedicated decision.

## Acceptance

Require separate [Word and reuse verdicts](./EPIC.md) for all three templates. Change cover values, add a heading and extend the body. Verify intended styles, page sequence, header/footer inheritance and references under the chosen field policy. Recheck the letter after any shared repair.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T10/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

Record the tested revision, environment, observed result, first failure if any, Go/No-Go decision and follow-up task IDs here. Omit document contents, filenames, hashes and machine-specific paths.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Check the three writing contracts and freeze the Word field-update policy with a repeated source render.
- **Decisions** — Every academic layout must pass independently. A stable reference is required even for dynamic fields.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T10 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved workflow regression to T13 and grouped the three academic acceptance cases.

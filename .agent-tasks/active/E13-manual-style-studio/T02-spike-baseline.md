# E13-T02 · [spike] Measure the current Studio workflow on all seven DOCX inputs

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T01` · Non-PR investigation

## Outcome and scope

Time-box this baseline to one working day. Use the unmodified current app before T03. Establish what a user can do through the Studio and ordinary editor for each required document. Capture the revision and environment. Use the government letter to rehearse the procedure, then attempt every remaining case even if the first fails.

Review each local selection hint in the tree and original Word pages. Record a meaningful editable range, representative style roles, exact field occurrences, retained fixed areas, content-only replay and a changed-content exercise. Check legal cuts, linked headers and referenced bookmarks before freezing the recipe. Keep recipes private. Do not narrow the intended writing task to fit current limitations.

Follow the [Word acceptance contract](./EPIC.md) wherever possible. If a step is unavailable, record its first blocker. Distinguish unsupported author actions, loss during import, template cleanup, export drift, rendering instability and missing environment prerequisites. A successful structure scan, style-only import or A/B preview is insufficient.

## Checks

Trace the Studio entry, source analysis, `template_pkg` zoning, `docx_inspector` conversion diagnostics, save, new-document flow and native-shell export. Use the comparator from T01 for actual deliverables. Inspect differences by fixed or editable region before assigning ownership.

## Acceptance

Produce seven separate local records with the first failed action or measured page result, affected feature and reproduction steps. Include one changed-content check per completed path. Map concrete gaps to T03–T08 or new focused work. Decide which paths to retain and which require changes before the first letter acceptance. A documented product failure is valid baseline evidence. Missing files or an invalid environment require a rerun.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T02/`. Record the decision and revise downstream specs before closing.

## Findings and decision

Record the tested revision, environment, observed result, first failure if any, Go/No-Go decision and follow-up task IDs here. Omit document contents, filenames, hashes and machine-specific paths.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Confirm the seven inputs and stable Word control, then attempt the letter from a fresh Studio session.
- **Decisions** — Baseline measurements guide implementation. Only an accepted final replay counts toward fidelity.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T02 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved workbench design to T03 and added a baseline before behavior changes.

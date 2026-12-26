# E12-T13 · [spike] Verify detached writing and Word output on the release candidate

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T12` · Non-PR investigation

## Outcome and scope

Time box each pass to two working days. Record the candidate revision, independent review, environment and local evidence directory. Use the synthetic master from T12 and a clean workspace. Complete the entire journey without E14-T21, manual zoning or injecting editor state. Repeat the T04 reader checks on candidate output. Keep the six private authoring comparisons in E14.

Run the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev) and [Epic exit checks](./EPIC.md#exit-criteria). Use an isolated WebView2 profile and disposable copies. Preserve user Office sessions and keep private inputs, screenshots and recordings local.

## Acceptance

- Create two documents through desktop controls. Grow the first narrative with a table and picture, then revise and reorder the later headings and entries. Exercise boundary deletion, mixed paste, source, recovery, save, reopen and the Agent with a stale proposal. Check the second instance and original bytes.
- Inspect ordinary DOCX output in Word and WPS and check PDF output. Verify owner order, unchanged directions, printed numbers and links after reflow. Run the Track Changes smoke check on the existing single-body control only. Verify legacy controls and document every unsupported case.
- Complete all twelve smoke journeys, console and IPC checks, a continuous recording or frame sequence and lossless key screenshots. Present highlights before archival. Record Go only after all checks pass. Otherwise name the failing case, schedule focused follow-up and rerun on the corrected candidate. Provide E14-T21 with the tested contract and evidence location.

Tier 2. Run `npm run verify` on the candidate and store the full desktop evidence under `.agent-acceptance/<YYYY-MM-DD>-E12/`.

## 实测结论与裁决

Record the environment, revisions, results, local evidence location, Go or No-Go decision and downstream changes here. Do not commit experimental code.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Pin the verified revision and prepare a clean library, the synthetic master, reader controls and the twelve-step desktop checklist.
- **Decisions** — -

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T18.
- `2026-12-20` — Renumbered this scope as E12-T13 in the revised plan.

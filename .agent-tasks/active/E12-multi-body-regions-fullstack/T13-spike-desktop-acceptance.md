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

Initial decision on **4ebe097** — No-Go. The twelve Windows smoke journeys and detached writing workflow produced the expected documents. Word and WPS confirmed the four-page result and both linked headings. Three hidden Word automation processes that started during ordinary preview switching were still present more than three minutes after exit. The failure required a T08 cancellation fix and a complete rerun. Evidence stays in `.agent-acceptance/2026-12-26-E12/`.

**Corrected decision — Go for the local candidate only.** The clean Windows 11 build at `47b8b9d96ae08029f24eb44917a687b5197db7f5` passed fresh `npm run verify` with 1,436 Vitest, 36 Sidecar, RPC smoke, 59 integration and 794 Rust tests. Independent review matched the T08 follow-up patch and checked the release evidence. All twelve journeys ran across six isolated WebView2 sessions with 172 lossless screenshots, 5,893 frames and no unexpected console, page or IPC failures. All three cold Word cancellations returned no PDF and the observed processes exited. None of the corrected sessions left additional Office processes. Four previously observed hidden Word processes lacked a confirmed OneDoc caption and were left untouched.

- The picker created two instances from an offline master. A detached edit and reviewed upgrade left the original and B unchanged. A changed fixed instruction prevented upgrading. Mixed paste and deletion across a lock were refused. Source, undo, Agent selection, duplicate text, a stale proposal and individual decisions survived a real application restart with only accepted changes restored.
- The first writable span gained a picture and an 85-row table. Both fixed directions moved to page 4 in order. The later heading and entries retained their revised order. Word 16, WPS 12, preview and PDF agreed on four pages, contents targets 1 and 4 and the printed page labels. Each desktop host reported two tables, two inline images and one floating drawing. The second contents number sits close to its title in the synthetic style. Both hosts identified four revisions in the single-body Track Changes control. Multi-body redline remains deferred.
- The current reader opened seven historical documents and four masters. Three older readers refused the final outputs with and without fields. All 15 original inputs per generation were unchanged. The independent overwrite limitation on `76b6789` remains. A local model endpoint exercised the real Sidecar. LibreOffice was unavailable. Print validation covered the browser print request and CSS, without a physical job. External deletion appeared in the title and tree alongside the read-only notice. The implicit development favicon and standalone PDF font warnings are recorded separately.
- Local evidence in `.agent-acceptance/2026-12-26-E12/` includes `report.md`, `release-audit.json`, `verify-candidate.log`, `final-replay/` and the exact run paths in `release-inputs.json`. See `writing-f5T1QX/screenshots/07-live-review.png` and `restored-zZkqqg/screenshots/14-final-page.png`. E14-T21 now records the reviewed range and creation contracts. Its other prerequisites and the Studio refusal remain unchanged.

**Final decision — Go for archival on `2a53c38623a4af838f2309a459fce3b1af92e3f7`.** All implementation changes reached `main` through fast-forward merges. Independent review confirmed that the only differences from the corrected candidate outside task records were the test clock and undo boundary assertions. The production clock is unchanged. A clean `npm run verify` passed 1,436 Vitest, 36 Sidecar, RPC smoke, 59 integration and 794 Rust tests. The push policy update at `c416539` also passed the full gate.

All twelve desktop journeys passed again on the published implementation in six isolated sessions. The final capture has 172 lossless PNGs and 5922 frames. Three cold Word cancellations returned no PDF and left no worker running. No new Office process remained at the end of any session. The Sidecar tools used the registered desktop executors to target repeated text and reject stale proposals. Recovery restored approved edits only. The table and reorder replay used checked edit and output commands. The ordinary Agent journey used a real Sidecar with a local endpoint. The four-page Word and WPS outputs agreed with preview and PDF, including the two linked destinations on pages 1 and 4. Both applications counted four revisions in the single-body control. The three older readers refused the new files and preserved all original inputs. The second contents page label still sits close to its title. The same scope limits apply as in the corrected pass.

Independent review confirmed the release evidence under `.agent-acceptance/2026-12-26-E12/`. See `landed-inputs.json`, `landed-audit.json`, `landing/T12-verify.log`, `reader-landing.log`, `landed-replay/` and `report.md`. The shared highlights are `writing-9K32SL/screenshots/07-live-review.png` and `restored-lgFW8l/screenshots/14-final-page.png`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 release walkthrough
- **Claimed At** — `2026-12-26T20:19:43+08:00`
- **Branch / Base SHA / Worktree** — `main` / `2a53c38` / main checkout.
- **Modified / Uncommitted** — None. This spike produced only findings and evidence.
- **Last Green Command** — `npm run verify` and local `node landed-audit.mjs`.
- **Blocker** — None.
- **Next First Action** — Follow the verified contract and remaining prerequisites in E14-T21.
- **Decisions** — Go for E12. Keep multi-body Track Changes deferred and retain the Studio refusal until E14-T21. Store all private artifacts locally.

## 进度日志（追加写）

Original planning entries at `5413f88` use the previous task numbers.

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T18.
- `2026-12-20` — Renumbered this scope as E12-T13 in the revised plan.
- `2026-12-26` — Held initial candidate `4ebe097` for T08. Repeated the entire desktop and compatibility matrix on `47b8b9d`. Local Go with independent review. Recorded the E14-T21 integration contract and retained the release gate.
- `2026-12-26` — Replayed all twelve journeys on published `2a53c38`, checked compatible and refused formats, presented the highlights and recorded independent Go for archival. Updated the E14-T21 evidence reference.

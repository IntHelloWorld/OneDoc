# E14-T24 · [spike] Accept the four desktop journeys and their Word outputs

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T39` · Non-PR investigation

## Outcome and scope

Run a bounded desktop acceptance pass on the integrated release candidate. Allow up to two working days per pass. Use a clean workspace and library, the [four case definitions](./EPIC.md#mvp-cases) and the preparation record from T28. Keep the wider compatibility and performance campaigns outside this release decision.

## Acceptance

1. For each case, record the input as original or prepared. Verify the original is unchanged and any preparation was reviewed. Record what was replaced, what cannot be edited and which file was compared. Never activate objects or resolve external templates. A missing usable input leaves the case open.
2. Through visible controls, open the DOCX in Studio, select the intended areas, review the starting document and save. Close the source, reopen the master and create two instances. Edit one, save, reopen, preview and export. Verify independence from the original, master and other instance. Test manual editing on every case. Repeat the T36 live Agent journey on at least one of the same four approved baselines using safe test values. Identify that case in the result.
3. Compare unchanged exports against fresh stable renders of the **declared input** using the [Word procedure](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#15-local-word-comparisons). Record page geometry, changed pixels and a visual disposition for each difference. Keep pixel equality as evidence. Require preserved layout, legibility and all expected content. Reject unexplained shifts, clipping, missing objects, changed fixed content and broken page numbering. Check intentional reflow after writing separately. A copy pass cannot establish support for its untouched source.
4. Verify correct selection, clear processing feedback, cancellation and recovery from errors. Block hangs, wrong targets, private-data leakage, unauthorized writes, corruption and silent loss. No numeric timing or memory threshold applies.
5. Require independent candidate review, a fresh `npm run verify` and Tier 2 desktop acceptance. Complete the twelve smoke journeys, inspect Word and WPS results, keep the screencast and lossless PNGs locally and present highlights before archival.

## 实测结论与裁决

### First candidate

No-Go on `bf87fb9`. All four manual journeys and the live report export passed. A print-frame check found missing glyphs and empty text on the 14 output canvases even though the Word file, preview and page count were correct. The empty-frame control also produced a sandbox script diagnostic. Preserve isolation. Correct the rendering in T38 and repeat the desktop walk on the integrated build. See the private `FourCases` and `LiveReplay` results under `.agent-acceptance/2026-12-28-E14/`.

### Second candidate

No-Go on `c338f82`. All four manual writing and export paths completed. The masters and other instances stayed intact. A separate cold-start pass opened the template library at 1.9 seconds. It incorrectly reported an empty list until four entries appeared at 19.0 seconds. Correct the loading indication in T39 and repeat the integrated checks. See the private `FourRetest` results under `.agent-acceptance/2026-12-28-E14/`.

Record one result per case with its baseline, reproduction steps, evidence, differences and limitations. Report Go only when all four journeys and release checks pass. Record any No-Go with a specific correction and retest. No prototype code belongs in this task.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T02:52:52+08:00
- **Branch / Base SHA / Worktree** — desktop acceptance / c338f82 / E:/Projects/OneDoc-E14-T24
- **Modified / Uncommitted** — No code changes. Second-pass evidence stays local.
- **Last Green Command** — npm run verify on c338f82 and four manual exports verified against the prior candidate.
- **Blocker** — The Studio manager reports an empty library while it is still loading. Require T39 and a successful desktop retest.
- **Next First Action** — Recheck cold startup after T39 and repeat the integrated release walk.
- **Decisions** — Use the four-document MVP scope. No T22 prerequisite, universal pixel gate or substitution of prepared results for original-file compatibility.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T24.
- `2026-12-27` — Applied the hybrid authoring decision. Retained the existing acceptance evidence and original-file gates.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.
- `2026-12-27` — Replaced the full compatibility campaign with four desktop journeys, explicit prepared-copy disclosure and usable-output checks. Kept the repository release gates.
- `2026-12-28` — No-Go on bf87fb9 for printing. The Word export and the approved baselines are unaffected. Added T38 before the release retest.
- `2026-12-28` — No-Go on c338f82 for the incorrect empty library message. Added T39 before the retest.

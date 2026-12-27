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

No-Go on `bf87fb9`. The initial manual journeys and real Agent exports passed. The script-free print frame lost Chinese glyphs in the report, although its 14 canvases, preview and Word export had the expected dimensions. The print check found 654 blank text areas out of 1,045. See the private `FirstCandidate` report under `.agent-acceptance/2026-12-28-E14/`. T38 fixed font ownership before release acceptance resumed.

### Second candidate

No-Go on `c338f82`. All four manual writing and export paths completed. The masters and other instances stayed intact. A separate cold-start pass opened the template library at 1.9 seconds. It incorrectly reported an empty list until four entries appeared at 19.0 seconds. T39 corrected the loading indication before the next integrated pass. See the private `FourRetest` results under `.agent-acceptance/2026-12-28-E14/`.

### Integrated candidate

**Go for the four-document MVP at `919ec95`.** T38 corrected the print canvases and T39 corrected the loading state. The live Windows build passed a fresh `npm run verify` on the clean detached checkout. The private Tier 2 report, local kit, checksums, PNGs and screencast sequences are in `.agent-acceptance/2026-12-28-E14/`. See `report.md`, `desktop-summary.json` and `MVP/README.md`. The author approved both prepared copies on 2026-12-27. All four originals were hash-checked and remain unchanged. No embedded payload was run and no external template was resolved.

1. In `ReleaseFour`, open each declared input in Studio, select the writing and fill locations, inspect the actual starting pages and save. Take the working source offline, reopen the master and create two writing files. Edit the first, undo and redo, save, reopen, review and export. The two identities, unchanged master packages and unedited second files were verified in every case. A held destination, four occupied paths and a cancelled stale result were refused. The cancelled proposal could be retried. The populated library displayed its loading state before showing all four entries.
2. Each fresh Word baseline matched its own repeat at 144 dpi. All 58 unedited export pages had the expected geometry. The starting previews matched the exports. The Word comparisons below used matching starting content. Intentional edits were checked separately.
3. Repeat the four imports using the private kit. Close the library and open the sample writing documents in a separate empty profile. The four independent DOCX exports matched all 64 internal parts of their supplied references. The two longer single-region files also reopened, showed the expected Word page counts and exported identically.

| Case | Declared input and edits | Word result |
| --- | --- | --- |
| 1 | Original letter. Expand the second-page paragraph between fixed material. | Three initial pages, zero differing pixels. All 51 other body children stayed fixed. The seven-page stress test, including the trailing rule and footers, matched a direct edit control. |
| 3 | Original thesis. Expand the first-page section. | Eight initial pages, zero differing pixels. The picture, all 83 fixed children, intentional blank and final page-number restart survived. All eleven expanded pages matched the control. |
| 4 | Approved report copy without its attached template. The page 9 object is now a same-size static image with the labels and caption. Double-click object editing is unavailable. Fill the cover and title cell, write an introduction and a figure note. | Fourteen pages. On page 10 a final punctuation mark differed by 23 pixels in a 5 by 6 box. Same text, origin and size, with a 0.01464 pt width difference. No line shift or clipping. All 294 other fixed items survived. |
| 5 | Approved proposal copy without its attached template, retaining revisions. Fill the project cell and write two independent paragraphs around the instructions on page 10. | Thirty-three pages, zero differing pixels. All 330 other fixed items, both floating tables, six landscape pages, headers, footers and revision markup survived. |

WPS matched its own four baselines on all 55 initial pages. It paginated the thesis differently from Word and wrapped part of the expanded letter differently from its direct edit control. The letter's complete text, punctuation and seven page numbers matched when checked separately. Both readers opened the edited outputs. These results qualify only the two originals and two prepared inputs specified here.

**Live Agent.** Both `FinalAgent` and `SelectedAgent` used the report master with author examples omitted, the real Sidecar and a local Qwen3-8B model. Rejecting a proposed fill changed nothing. Accepting a second fill, drafting both paragraphs and revising the first produced the expected results. When the previous selection remained on body 2, one proposed revision followed that selection despite a request for body 1. The review showed body 2. Rejecting it preserved the draft. Selecting body 1 and retrying worked. A fresh seven-turn run with an explicit click before each paragraph request targeted the right location each time. Check the selection and review before accepting.

The fixed instruction and an intervening manual change resisted both direct and retried writes. No author example signature was found in the 44 combined tool replies, snapshots or exports. In each run, both Word exports before and after reopening matched across 14 pages. No empty text region remained in either print check (1,046 and 1,045 rectangles). The isolated frame kept its script restriction. Data sent to the print call was checked without submitting a physical print job.

**Tier 2.** The twelve journeys passed, including Studio and legacy templates, unavailable-engine fallback, both external application launches, PDF import and export, revision review, sessions and external moves. The recordings were retained locally and visual highlights were presented before archival. The local report identifies the explicit browser reloads, driver corrections, rejected suggestion and expected refusals. The largest master took about 110 seconds to save and 83 seconds to reopen in the manual pass. Performance, general document-model extensions and the other two original layouts remain outside this decision. Wait for saving to finish before export. Single-region writing is limited to prose.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T03:39:25+08:00
- **Branch / Base SHA / Worktree** — main / 919ec95 / removed the clean acceptance worktree
- **Modified / Uncommitted** — None. Evidence remains local.
- **Last Green Command** — npm run verify on 919ec95, Tier 2 desktop smoke, four Word comparisons, WPS checks and live local writing.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Go for the four approved workflows with selection review and the two documented preparation limits. No performance threshold.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T24.
- `2026-12-27` — Applied the hybrid authoring decision. Retained the existing acceptance evidence and original-file gates.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.
- `2026-12-27` — Replaced the full compatibility campaign with four desktop journeys, explicit prepared-copy disclosure and usable-output checks. Kept the repository release gates.
- `2026-12-28` — No-Go on bf87fb9 for printing. The Word export and the approved baselines are unaffected. Added T38 before the release retest.
- `2026-12-28` — No-Go on c338f82 for the incorrect empty library message. Added T39 before the retest.
- `2026-12-28` — Integrated retest at `919ec95` passed the four workflows, live review, print and loading checks. Delivered the private kit and presented highlights. Submitted the desktop decision for independent review.
- `2026-12-28` — Independent review confirmed the candidate, local gates and desktop results.

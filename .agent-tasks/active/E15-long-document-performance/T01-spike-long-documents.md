# E15-T01 · [spike] Decide whether to ship the long-document candidate (formerly E14-T22)

[E15](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14` · Retained branch `task/E14-T22-long-documents`

## 实测结论与裁决

**No-Go for integration.** The owner deferred further optimization until a concrete need arises. This closes the investigation only. The original performance implementation and its Tier 1 acceptance remain unfinished. The four-document MVP is independent of the two long-document cases.

The nine commits ending at `b399b07be3c889327785452e608a8fa8e839da7f` remain on `task/E14-T22-long-documents` and its matching remote branch. They have not landed on main. Retain the historical worktree and local evidence. The original performance scope and measurements below remain the starting point for a future task.

- The 80 reference pages matched Word. Neither original supplied an accepted edit-to-fresh-page measurement. The separate three-page control cannot establish it.
- In the last candidate run the 75-page UI working set grew by 370.60 MiB, above the original 350 MiB budget and within the adjusted 416 MiB allowance. Earlier runs showed variability. The five-page case retains its 350 MiB limit.
- If a real use case returns, open a new implementation task from current main. Recheck safe authoring and real edits on both originals before judging the candidate. Keep the original-file checks, measurements and comparison criteria below.

## Scope after E14

Preserve the original E14-T22 investigation below. Its five-page academic report and 75-page tender, budgets and original-file comparisons apply only to this follow-up. References to T01 through T34 in the earlier measurements use the former E14 numbering. Keep the candidate separate until both unchanged sources support safe authoring and real edits. The four-document MVP has no dependency on this work.

## Deferred implementation scope

Measure the desktop path against the T01 budgets. Prioritize visible pages and nearby selections, bound page and geometry caches, deduplicate in-flight requests and cancel obsolete work. Keep local pointer events independent of Word and avoid a whole-document scan before the first usable page.

Refresh affected mappings after a committed edit, including all downstream pagination changes. Preserve stable visible pages, reject obsolete selection events and release resources on close or switch. Avoid changing layout, target coverage or protection semantics to improve timing.

### Baseline from T06

In the Windows development build, the inspector requested a fresh Word export for each new map. In three warm first, middle and last page checks per file, nearest-rank p50 / p95 from the page jump through the next frame and verified hit was 7,928 / 8,082 ms for the 75-page tender and 1,242 / 1,700 ms for the five-page layout. Thirty cached jumps per layout took 10.5 / 22.0 ms and 6.9 / 10.3 ms respectively. In the combined instrumented run, peak Word working set was 519.8 MiB and summed desktop tree working sets excluding Word grew 668.8 MiB over idle. This includes the earlier comparison views, the inspector and capture overhead. It can double-count shared pages.

The tender warm selection and recorded memory peaks exceed the original budgets. Prioritize eliminating redundant full exports for nearby selections while preserving same-generation evidence, bound resident page buffers and release inactive comparison views. Repeat measurements with a single surface, separately for each layout, and sample idle and post-close memory. Keep the original ceilings. Local measurements are under `.agent-acceptance/2026-12-20-E14-T06/head/`.

### Baseline from T08

In WebView2 on the 75-page reference, 80 pairs in both directions at page fit, 75% and 100% produced 480 trusted automatic drags and 480 paired scripted scrolls. All endpoints and ordered members matched, including the table on pages 8 through 12 and the paragraph with two anchors. No pointer event started a new Word request. The T01 scripted-scroll control met both ceilings, with nearest-rank hover p50 / p95 of 2.56 / 5.40 ms and drag of 12.25 / 21.38 ms. Automatic drag elapsed time was 44.78 / 75.46 ms. Subtracting just the measured wait for edge scrolling left 23.88 / 36.04 ms, including the extra CDP moves and result read. This exceeds 33 ms at p95. Do not substitute the 4.2 / 10.2 ms event-handler sum for end-to-end results. Recheck both paths and aim to reduce input handling, scheduling and full-window refresh costs. Retain the T01 ceilings. Raw measurements are under `.agent-acceptance/2026-12-20-E14-T08/head/`.

## Acceptance for future implementation

- Use the p95 and memory ceilings recorded in `E14-T01` on each layout. Include the actual visible frame and usable hit, warm Word work versus cached navigation, and peak Word versus incremental UI working sets. Report nearest-rank quantiles with sample counts and prewarm conditions.
- Use the long tender and a contrasting case. Report separate cold first-page display and first usable selection, warm jumps to first/middle/last, scroll, hover, cross-page drag, edit-to-fresh-proof, cancellation and peak memory. Record machine, sample counts and p50/p95 where applicable.
- Add deterministic regression tests for cache eviction, stale completions and request counts. Re-run independent target checks and full-page comparisons. Require no wrong accepted target, no blank flash and no regressions against the approved timing and coverage budgets.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

### Desktop measurements on 2026-12-27

Candidate `accd6fa` on `56eac4e`. Windows 11, Ryzen 9 9950X, 126 GiB reported, Word 16.0.20817.20000 and WebView2 148.0.3967.54. Used isolated `npm run tauri dev` profiles, real Word and visible Studio controls. Original first-page measurements start at selecting the reference. The six cold starts per layout have distinct Word processes and warm OS caches. Jumped to the middle, last and first pages in each session. The first page was already cached. Counted each first visible raster and an independently labeled trusted hit separately. Ranks below are sample count and nearest-rank p50 / p95 in milliseconds. No active screen recording during timing.

| Operation | 75 pages | 5 pages |
| --- | ---: | ---: |
| Cold display | 6 · 4399.7 / 4516.2 | 6 · 3314.4 / 3452.8 |
| Cold verified hit | 6 · 5647.5 / 5712.8 | 6 · 4032.3 / 4318.7 |
| Warm Word display | 12 · 1079.3 / 1163.2 | 12 · 598.1 / 625.2 |
| Warm Word verified hit | 12 · 1545.1 / 1689.1 | 12 · 957.5 / 1021.4 |
| Cached return to first page, verified hit | 6 · 22.2 / 26.3 | 6 · 24.9 / 26.3 |
| Cached jump to visible frame | 90 · 6.7 / 12.9 | 90 · 6.6 / 13.1 |
| Cached hover during scripted control | 480 · 7.0 / 8.1 | 84 · 7.2 / 8.2 |
| Scripted scroll drag | 480 · 9.0 / 14.6 | 84 · 9.4 / 18.9 |
| Automatic edge drag, full elapsed | 480 · 24.2 / 48.9 | 84 · 25.2 / 46.1 |
| Measured edge wait | 480 · 2.4 / 23.4 | 84 · 2.8 / 16.3 |
| Automatic drag excluding only measured wait | 480 · 22.1 / 27.0 | 84 · 23.3 / 31.0 |
| Synthetic edit display | 5 · 1331.2 / 1469.8 | 5 · 612.5 / 669.3 |
| Synthetic edit verified hit | 5 · 1868.8 / 2042.3 | 5 · 991.1 / 1007.8 |

Both reference views matched fresh stable Word double renders on all 80 pages, including date-field checks, with equal page geometry and zero differing pixels at 144 DPI. Body and table coverage was 33,342/33,555 and 3,590/3,600 on the tender, 1,245/1,302 and 40/40 on the other layout. The independent checks passed including 162/634 space controls, 80 endpoint pairs and zero wrong guarded hits. On the two layouts all 480 and 84 drags in each mode matched ordered members and both endpoints at three zooms. No pointer action called Word. Automatic mid-drag movement is included in the full elapsed row. The wait-subtracted row is diagnostic only.

Measured a dedicated single-surface session per layout, without PDF or layout capture. Sampled the application process tree at 150 ms intervals, excluding Word. From 628.5 and 632.9 MiB idle, peak incremental working sets were 400.7 and 240.8 MiB respectively. Shared pages may be counted twice. Per-process Word peaks were 353.1 and 296.7 MiB. Five seconds after leaving Studio the UI tree used 891.6 and 790.5 MiB. Both owned Word processes had exited. The 75-page case exceeded the 350 MiB growth ceiling. Both automatic drag results exceeded 33 ms even though scripted controls passed.

One refresh-and-cancel per layout took 182.8 and 194.4 ms from the stale frame through the cancelled frame, including the driver's delay before clicking. Both withheld stale targets and passed single-page retry. On a synthetic authoring page, returning to a cached page required revalidation and a new selection before approving the correct interior lock. Synthetic edits changed page counts between 75 and 76 or 5 and 6 without a blank frame. These controls cannot establish edit performance on the original files.

**Direct authoring preflight.** All six hash-checked inputs failed direct rendering and explicit save. No template was published. One failed on an explicit run-format reset, four at section header/footer validation and one on an embedded object. Address typed formatting, section-specific story ownership and safe passive representation separately. Audit further unsupported structures on each case. Do not flatten sections, discard formatting, preserve active content or reuse a source-backed proof as an independent master. Repeat original edit timing after the representation work. T23 and T24 remain gated. This preflight does not constitute Tier 2.

Local measurements, screenshots, recordings and paired references are under `.agent-acceptance/2026-12-26-E14-T22/` in `tenderCheck/`, `secondCheck/`, `targets-accd6fa/` and `metrics-accd6fa.json`.

A separate A/B trial kept one scoped PDF worker alive across consecutive windows and bounded disposal with a watchdog. Growth reached 483.0 MiB on the same tender journey, above the 350 MiB budget and the measured 400.7 MiB baseline. Kept the original candidate. The local patch and profile remain in `poolTrial/`.

### Integrated desktop follow-up, 2026-12-27

`b98c1b6` includes the E05 fixes on `ef452d9`, caches bounded Word windows and reuses painted sheets and selection geometry. Canvas context loss is tracked from the beginning of a paint. A restored surface cannot publish stale targets, including when a later page is still rendering. The clean candidate passed full verification and independent review. The initial verification manifest included E05-T06 relative to `2c6d678`. The T22-only manifest has 49 files relative to `ef452d9`.

Repeated the T01 controls with the same desktop configuration and isolated profiles. Each memory pass used a single surface, 35 seconds of idle stabilization before the recorded journey, 150 ms process-tree sampling, first/middle/last jumps and all consecutive five-page windows. The samples include short-lived processes. Peak Word is separate from incremental UI. No video capture during gesture measurements. Entries give count and nearest-rank p50 / p95 in ms, including edge scroll in automatic elapsed time.

| Measure | 75 pages | 5 pages |
| --- | ---: | ---: |
| Automatic hover | 480 · 6.46 / 8.86 | 84 · 6.36 / 7.70 |
| Automatic drag | 480 · 22.75 / 42.56 | 84 · 22.87 / 28.41 |
| Scripted hover | 480 · 6.47 / 7.87 | 84 · 6.71 / 7.68 |
| Scripted drag | 480 · 8.74 / 23.71 | 84 · 9.13 / 16.51 |
| Idle / peak incremental UI, MiB | 642.60 / 388.21 | 640.51 / 211.37 |
| Peak owned Word, MiB | 360.03 | 296.95 |

All 480 and 84 drags in each mode at three zooms matched the expected endpoints and ordered members, with no Word calls during pointer input. Both owned Word processes exited. All 80 reference pages matched two fresh Word prints at 144 DPI with the same geometry, stable date fields and zero pixel differences. The PDF parser reported an undefined TrueType function on the five-page comparison. Its two references and the observed output still matched. Target coverage was 33,342/33,555 and 1,245/1,302 text positions and 3,590/3,600 and 40/40 table positions, with zero incorrect guarded hits. Independent space and endpoint controls passed. Each initial unmarked render refusal was recorded as an IPC error before selecting reference. These are the expected first failures described below. Reference timings cannot establish edit performance.

Before the interrupted-paint fix, `ead14e4` measured 345.38 / 222.37 MiB growth and 28.10 / 24.90 ms automatic p95 respectively, with a second five-page result of 23.54 ms. The integrated tender memory pass overlapped part of a separate main verification. Its UI peak coincided with higher renderer memory and a transient second GPU process. The last window had 277 JS event listeners, compared with 291 in the earlier trial. In the last two pages 28 of 30 automatic drags exceeded 33 ms. Their inputs, scroll distances and targets matched the previous run, with slowdown also visible in scripted controls. No cause is established.

**Repeat on the same revision.** A fresh profile without an overlapping project build recorded 639.16 MiB idle and 407.19 MiB incremental peak, with Word peaking at 373.48 MiB and exiting after close. Despite the local directory name, this was not an idle machine. Other CPU activity was present. The largest rise this time came from the WebView2 renderer. At the last window the JS heap and listener count were below the prior run. This does not establish a single cause for the working set. Paired 480-sample p50 / p95 results in milliseconds were automatic hover 6.706 / 13.508, automatic drag 22.54 / 54.788, scripted hover 6.706 / 13.187 and scripted drag 8.756 / 29.529. Both modes matched all endpoints and members, with no pointer Word calls. Retain both runs.

**Real edit control.** The first retained file is now editable. Five first-paragraph changes produced 3, 4, 3, 4 and 3 pages. Fresh display was 1,958.8 / 2,173.6 ms, mapping 2,435.8 / 2,757.6 ms and a verified usable hit 2,438.8 / 2,761.4 ms. No blank frames. Stale targeting was disabled and the edited value was checked by reopening after each change. The two required originals still need independent measurements.

Local artifacts are under `.agent-acceptance/2026-12-26-E14-T22/` in `b98c1b6/`, `tenderChecked/`, `secondChecked/`, `tenderIdle/`, `targets-b98c1b6/` and `metrics-b98c1b6.json`. Earlier controls are in `tenderRail/`, `secondRail/` and `targets-ead14e4/`.

### Six-file desktop replay

The session on `ef452d9` exercised each SHA-256-checked input through the desktop. For the first file, save a master, remove the working copy of the source, reopen the master from the library, create an independent document and export it. At 144 DPI the three exported pages match the two independent Word references exactly, including geometry. Retained all 747 text characters, 44 explicit bold resets, three paragraph rules, both grids and the exact spacing and alignment choices. The earlier desktop control on `7c6164d` had 165,090 changed pixels. Independent source-style conversion alone was insufficient to catch the preset discrepancy.

For the remaining inputs explicit save and render failed for the same reason on each. No new library entry appeared on any failure. Each of these ten negative IPC outcomes corresponds to its recorded assertion.

| Retained input | First refusal |
| --- | --- |
| 2 | Table style `tblStyle` at child 10 |
| 3 | Independent complex-script emphasis at child 11 |
| 4 | Embedded OLE package part |
| 5 | Floating table placement `tblpPr` at child 2 |
| 6 | Unrepresentable `highlight` at child 1 |

Further unsupported structures may become visible after fixing each first failure. Case four must retain the no-activation boundary. No safe passive representation has been proven. The comparison evidence is local under `.agent-acceptance/2026-12-27-E05-T06/sourceA/` and `word-CbJBAP/`. This was a targeted compatibility check only. It cannot replace the six-file Tier 2 journey.

The five-page input uses an unconditional table style chain with direct overrides, a TIME field, a leading run-level page break, hundredth-line paragraph spacing and style-linked native heading numbers. The 75-page input includes 5,034 explicit highlight resets, a mix of underline types, checkboxes, symbols, bookmarks and floating drawings. The isolated diagnostic in `sectionProbe/` counted at least 211 distinct paragraph layouts, over the current 64-entry dictionary. That probe intentionally examined items separately. It cannot establish whole-file compatibility. Preserve explicit off and omission separately. Do not raise the dictionary limit without compatibility and resource review.

Both inputs also require independent section carriers. Sample two has two sections with a linked default footer and numbering restarts. Sample six has eight sections, adjacent section boundaries, page borders and landscape content. Validation of part ownership is only the first step. The current independent master rejects inline sections because it cannot preserve their page geometry, linkage and numbering. Bind these to stable, editable document boundaries before retiming. Keep active embedded objects rejected.

### Follow-up on 2026-12-27

The user authorized a limited performance adjustment where further optimization did not bring the measured cost within budget. Retain the T01 targets for comparison. For the deferred long-document measurements only, allow up to **416 MiB** incremental working set for the 75-page desktop UI tree without Word. This is 66 MiB above the original target. Keep 350 MiB on the five-page case, 512 MiB per Word process, the original latency limits including 33 ms for both drags, all hit tests, edit freshness and every fidelity and safety requirement. Record overshoots of either threshold. Recheck the same 150 ms sampling interval, reference selection, single-surface wide window tour and post-close behavior on the final candidate.

A separate experiment disposed of each measured page's PDF.js display operators between rasterization and target extraction. It still measured 400.44 MiB incremental peak on the long file and overlapped with project builds. No reliable improvement over 388.21 and 407.19 MiB on the previous candidate. Reverted that experiment. Earlier worker pooling cost 483.0 MiB. The adjusted ceiling covers the three retained implementation results with less than 9 MiB above their maximum and still excludes that higher-cost trial.

Retested the unchanged performance implementation on `747e162` with a fresh profile and the same 35 second idle stabilization. The long input measured 610.65 MiB idle, 395.10 MiB incremental peak at the window starting on page 71 and 770.71 MiB total five seconds after close, over 594 samples. Word peaked at 352.84 MiB and exited. In 480 automatic edge drags, nearest-rank hover p50 / p95 was 6.491 / 8.491 ms and full drag was 22.653 / 30.250 ms. In 480 paired scripted drags the results were 6.467 / 7.414 ms and 8.590 / 16.754 ms respectively. All 960 matched endpoints and ordered members. Pointer activity made zero Word calls. Both expected render refusals occurred before entering the original reference. Other local builds were active during part of this run. Keep the slower earlier results visible and do not infer that all future runs will meet the drag budget.

Local evidence is under `.agent-acceptance/2026-12-26-E14-T22/tenderEarly/` and `tenderRetest/`. Reference timings cannot substitute for original-file edit and reflow measurements.

### Independent authoring after the compatibility work

The E05 follow-ups addressed table style inheritance and row placement, explicit highlight resets, hundredth-line paragraph spacing, long-document layout capacity, independent script emphasis and Word border suppression. Keep the earlier results as dated baselines. The expanded dictionary accepts up to 512 distinct paragraph layouts, sufficient for the known lower bound. The 512-layout desktop control survived reopening and detached export. Older readers can reject profiles beyond the previous bound. The implicit-leading minimal controls still show baseline differences when unspecified spacing defaults are materialized. The controlled explicit-leading spacing sample matched. The remaining style metadata ambiguity on foreign same-local-name attributes warrants separate review.

The strict projection now groups adjacent equivalent plain text within a single paragraph, preserving whitespace and differing run properties. The isolated table from the second original then passed the complete detached round trip. It still differed by one pixel at a rule endpoint. In a separate diagnostic copy, changing only the six table border values from `nil` back to `none` made both this table and a two-pixel synthetic counterexample match. The production model now distinguishes the two. No diagnostic post-processing is allowed for acceptance.

| Original | Latest desktop outcome |
| --- | --- |
| 1 | Unmarked save, removal of the working source, reopen, independent writing and export. All three pages match paired Word references at 144 DPI. |
| 2 | Dynamic field at child 19. The table at child 10 no longer blocks conversion. |
| 3 | Top-level bookmark end at child 28. |
| 4 | An embedded OLE part remains disallowed. |
| 5 | Floating table placement at child 2. |
| 6 | A manual page break mixed with text at child 43. Explicit highlights and independent script emphasis no longer stop the first and seventeenth items. |

A failed render and a failed explicit save on each unsupported file produced ten expected IPC rejections. None published a template. Further gaps may surface after each first refusal. Preserve field updates, section-specific geometry, story linkage and resets across edits. Do not flatten or remove any of these elements to time an edit. The original five- and 75-page documents still cannot produce the required independent edit-to-fresh-page distributions.

### Strict per-item audit on the landed compatibility changes

Ran an isolated, test-only diagnostic on `e382753` with hash-checked inputs. The probe invoked the ordinary converter on individual children and kept the original strict rules. These counts describe which individual conversions returned successfully. They cannot establish complete authoring, layout fidelity or coverage of unrelated cases. An item can expose another issue after its first refusal is resolved.

- The five-page document passed on 43 of 50 children, including the table and the contents control. The seven remaining refusals are a live TIME field at 19, an inline section at 20, a leading page break in the same paragraph as text at 30 and four paragraphs with style-linked native numbering at 44, 45, 46 and 49.
- The 75-page document passed on 1,046 of 1,191 children. The remaining 145 include 126 paragraphs, ten tables and nine top-level bookmark ends. Paragraphs first fail on symbols (44), inherited tabs (23), automatic spacing (15), text or object checks (14), structured controls (10), section properties (7), run switches (5), mixed page breaks (4), and one each for a field, alternate content, vertical alignment and a paragraph rule. Five tables first fail on row exceptions, two on paragraph properties, one on a top edge, one on a structured control and one on vertical alignment.
- Section ownership validation succeeds for the three headers and one footer on the short input and eleven headers and thirteen footers on the long input. Section conversion still fails independently at 20 and 308. Adjacent section boundaries, differing page geometry, footer linkage and numbering resets need to survive edits and independent export. A single reusable section cannot preserve them.

For a focused first case, use child 30 of the five-page file. A leading page break in a paragraph or heading must keep its own run formatting, a single body child, the correct offset for the leading Word character and the existing paragraph identity. Substituting an extra paragraph or a paragraph property would change these invariants. Preserve bookmark boundaries on the long input. A live time field needs its instruction, result and refresh semantics, including invalidation after a change. The isolated diagnostic log is in `integratedProbe/` under the local T22 evidence directory.

### Integrated candidate on 2026-12-27

Rebased the nine candidate commits on `e382753`. Clean `b399b07` passed a fresh `npm run verify`. Independent review verified the SHA, the 49-file manifest and full results. Earlier development runs had a stalled Sidecar test and a separate Word teardown timeout during compatibility testing. The affected checks passed on retry without exclusions. The table below records new measurements under the same hardware, isolated development profiles, idle interval and sampling procedure as above. Each memory journey preceded the recorded gestures and the capture pass. Hover and drag entries are sample counts and nearest-rank p50 / p95 in milliseconds. Full automatic times include the wait for scrolling. The earlier cold, warm and cancellation baselines belong to their recorded revisions.

| Measure | 75 pages | 5 pages |
| --- | ---: | ---: |
| Automatic hover | 480 · 7.239 / 8.998 | 84 · 7.073 / 8.172 |
| Automatic drag | 480 · 23.974 / 25.967 | 84 · 24.185 / 26.301 |
| Scripted hover | 480 · 7.268 / 8.274 | 84 · 7.446 / 8.383 |
| Scripted drag | 480 · 8.924 / 10.434 | 84 · 9.377 / 12.793 |
| UI idle / incremental peak, MiB | 608.51 / 370.60 | 613.07 / 209.92 |
| Peak owned Word, MiB | 370.17 | 304.55 |
| UI total five seconds after close, MiB | 890.45 | 741.82 |
| Process samples | 522 | 109 |

Both owned Word processes exited. The long document exceeded the original UI limit by 20.60 MiB. Eleven of its automatic drags took over 33 ms. All other drags completed within 33 ms. The p95 met the original target on both layouts in this run. Earlier long-input p95 results above 33 ms remain evidence of variability. All 1,128 gestures matched both endpoints and ordered members at three zoom levels with zero additional Word requests during pointer activity.

All 80 reference pages matched two stable independent Word renders at 144 DPI, with the same geometry, zero changed pixels and the same visible TIME value. The offline date extractor logged a font warning. Text and table coverage remained 33,342/33,555 and 3,590/3,600 on the long file and 1,245/1,302 and 40/40 on the short file. Guarded wrong hits stayed at zero. The combined space control yielded 162/634. Independent review confirmed the source and all 16 window PDF hashes, 80 endpoint checks and the timing and memory results. Each reference session's memory, gesture and capture passes recorded one initial render rejection before selecting the reference. The driver marked those six passes as errors. Checked the reports individually against the expected source failures. No other reported session problem or driver assertion failed.

As a separate authoring control, five edits to the first retained document produced 3, 4, 3, 4 and 3 pages. Fresh display was 1,868.3 / 1,965.4 ms, mapping 2,397.7 / 2,528.4 ms and usable verified hit 2,402.7 / 2,531.7 ms. The control verified the edited text after reopening the paragraph, disabled stale selection and observed no blank frame. These results cannot establish edit-to-fresh-page timing on the two required originals. Tier 1 remains incomplete.

Local evidence is under `.agent-acceptance/2026-12-26-E14-T22/` in `b399b07/`, `tenderIntegrated/`, `secondIntegrated/`, `targets-b399b07/` and `metrics-b399b07.json`. The six-input desktop check and detached rule comparisons are under `.agent-acceptance/2026-12-27-E05-T13/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — No active claimant. Codex recorded the deferral.
- **Claimed At** — 2026-12-28T07:30:10+08:00
- **Branch / Base SHA / Worktree** — Retained `task/E14-T22-long-documents` / `e382753` / `E:/Projects/OneDoc-E14-T22`
- **Modified / Uncommitted** — Clean candidate `b399b07`, backed up to the matching remote branch and kept separate from main.
- **Last Green Command** — Historical `npm run verify` on `b399b07`. The archive review checked the matching revisions, 49-file manifest and reference comparisons.
- **Blocker** — The implementation still lacks verified real edits on the two original layouts. The deferral decision is complete.
- **Next First Action** — No work scheduled. Revisit only on demand under the conditions above.
- **Decisions** — No-Go for shipping the candidate. The 416 MiB adjustment applies only to the 75-page UI tree. No timing or memory result gates the E14 MVP.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T22.
- `2026-12-27` — Blocked after two desktop runs and a separate PDF worker experiment. See the desktop measurements and original-file preflight above. Full verification and independent review passed for `accd6fa`. No merge.
- `2026-12-27` — Reopened, landed E05-T01 through T06, repeated the six-input preflight and measured the integrated T22 candidate `b98c1b6`. All 80 reference pages and the first three-page detached file match Word. Remaining original edit and performance gates keep this task blocked.
- `2026-12-27` — Retested after E05-T07 through T13. Recorded the scoped long-document memory adjustment. Candidate `b399b07` remains blocked on independent original-file edits.
- `2026-12-27` — Applied the hybrid authoring decision. Retained the existing acceptance evidence and original-file gates.
- `2026-12-27` — Moved E14-T22 to E15-T01. Preserved the unmerged branch, working copy, history and original evidence. Removed the E14 release dependency.
- `2026-12-28` — The owner deferred performance work until needed. Closed the investigation with a No-Go on integration. Left the original performance acceptance open and confirmed that all nine candidate commits are backed up and absent from main. The shared 12-step desktop and Word/WPS checks cover the unchanged application only. The isolated board validation fix `10d7f18` allows an empty checkout after archival. See `.agent-acceptance/2026-12-28-E15/report.md` for the review, recording index and original evidence.

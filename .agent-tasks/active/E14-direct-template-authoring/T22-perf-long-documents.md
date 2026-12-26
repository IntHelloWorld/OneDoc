# E14-T22 · [perf] Keep long-document navigation and editing responsive

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T09`, `E14-T16`, `E14-T18`, `E14-T19` · `task/E14-T22-long-documents`

## Outcome and scope

Measure the desktop path against the T01 budgets. Prioritize visible pages and nearby selections, bound page and geometry caches, deduplicate in-flight requests and cancel obsolete work. Keep local pointer events independent of Word and avoid a whole-document scan before the first usable page.

Refresh affected mappings after a committed edit, including all downstream pagination changes. Preserve stable visible pages, reject obsolete selection events and release resources on close or switch. Avoid changing layout, target coverage or protection semantics to improve timing.

### Baseline from T06

In the Windows development build, the inspector requested a fresh Word export for each new map. In three warm first, middle and last page checks per file, nearest-rank p50 / p95 from the page jump through the next frame and verified hit was 7,928 / 8,082 ms for the 75-page tender and 1,242 / 1,700 ms for the five-page layout. Thirty cached jumps per layout took 10.5 / 22.0 ms and 6.9 / 10.3 ms respectively. In the combined instrumented run, peak Word working set was 519.8 MiB and summed desktop tree working sets excluding Word grew 668.8 MiB over idle. This includes the earlier comparison views, the inspector and capture overhead. It can double-count shared pages.

The tender warm selection and recorded memory peaks exceed the original budgets. Prioritize eliminating redundant full exports for nearby selections while preserving same-generation evidence, bound resident page buffers and release inactive comparison views. Repeat measurements with a single surface, separately for each layout, and sample idle and post-close memory. Keep the original ceilings. Local measurements are under `.agent-acceptance/2026-12-20-E14-T06/head/`.

### Baseline from T08

In WebView2 on the 75-page reference, 80 pairs in both directions at page fit, 75% and 100% produced 480 trusted automatic drags and 480 paired scripted scrolls. All endpoints and ordered members matched, including the table on pages 8 through 12 and the paragraph with two anchors. No pointer event started a new Word request. The T01 scripted-scroll control met both ceilings, with nearest-rank hover p50 / p95 of 2.56 / 5.40 ms and drag of 12.25 / 21.38 ms. Automatic drag elapsed time was 44.78 / 75.46 ms. Subtracting just the measured wait for edge scrolling left 23.88 / 36.04 ms, including the extra CDP moves and result read. This exceeds 33 ms at p95. Do not substitute the 4.2 / 10.2 ms event-handler sum for end-to-end results. Recheck both paths and aim to reduce input handling, scheduling and full-window refresh costs. Retain the T01 ceilings. Raw measurements are under `.agent-acceptance/2026-12-20-E14-T08/head/`.

## Acceptance

- Use the [T01 p95 and memory ceilings](./T01-spike-page-targets.md#measurements-and-release-budgets) on each layout. Include the actual visible frame and usable hit, warm Word work versus cached navigation, and peak Word versus incremental UI working sets. Report nearest-rank quantiles with sample counts and prewarm conditions.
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

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-27T00:30:04+08:00`
- **Branch / Base SHA / Worktree** — `task/E14-T22-long-documents` / `56eac4e` / `E:/Projects/OneDoc-E14-T22`
- **Modified / Uncommitted** — No uncommitted changes. Candidate `accd6fa` is backed up on the task branch and remains unmerged.
- **Last Green Command** — Fresh `npm run verify` on `accd6fa` with independent review. The automated gate passed. Tier 1 did not pass.
- **Blocker** — Tender UI growth and both automatic drag p95 measurements exceed the original ceilings. Neither retained input supports direct authoring. Required original edit/reflow timing is missing.
- **Next First Action** — Rebase the task branch onto current main, retain the independent controls and repeat the isolated memory profile with per-process and WebView heap samples. Bound resource churn between five-page windows. Check edge acceleration without skipping close endpoints. Coordinate separate representation fixes for explicit formatting, multi-section stories and passive objects before retesting direct edits on both originals.
- **Decisions** — No performance waiver or broadening of import permissions. Keep T23 and T24 gated until this task passes. Recheck all six retained cases after each relevant conversion fix.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T22.
- `2026-12-27` — Blocked after two desktop runs and a separate PDF worker experiment. See the desktop measurements and original-file preflight above. Full verification and independent review passed for `accd6fa`. No merge.

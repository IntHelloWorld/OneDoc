# E14-T01 · [spike] Prove safe targeting on Word pages

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E13` · Non-PR investigation

## Outcome and scope

Use the local page probe as a starting point. Reconstruct an independent target set on the long tender and at least one other retained DOCX with different layout. Exercise real illustrations where available and identify added synthetic controls separately. Keep all prototypes local. Time box this investigation to two working days.

Compare document identities, Word ranges and PDF geometry against independently labeled glyphs, cell interiors, objects and XML-backed formatting marks. Include whitespace, empty paragraphs, split paragraphs, cell borders, merges, landscape pages, manual breaks, repeated text, reverse and cross-page drags, zoom and a preceding edit that causes repagination.

## Acceptance

- Count eligible, mapped, correct, wrong and unresolved targets per class and distance from edges. Reproduce the unguarded and guarded cases on separate controls. Any wrong accepted edit, stale write or unsupported target accepted by guessing is a No-Go. Require successful ordinary selections for every core class on held-out examples.
- Record hardware and renderer settings. Separate cold first paint and first usable selection from warm page navigation, hover, drag, memory and edit-to-fresh-page timing. Include sample sizes and p50/p95 for repeated cases. Set measurable per-class coverage and latency budgets for T06, T08 and T22 before implementation. A failure requires a revised downstream plan.

Tier 0. Run `npm run verify` and record the results. Keep any private test inputs and evidence local.

## 实测结论与裁决

**Decision, 2026-12-20.** Go for on-demand Word pages and qualified logical selections. No-Go for the original marker hit test, raw Word caret coordinates, the original cell guard or guessing through a stale page. These are prototype observations. Enable each operation only after the desktop tests below pass. An error in a new control blocks that operation even if aggregate coverage is high.

### Controls and results

Windows 11 Pro 26200, Ryzen 9 9950X, 128 GiB RAM, Word 16.0.20813, reference printer and print export settings, isolated read-only copies, macros and link updates disabled. Use physical pages, top-left PDF points and 144 DPI RGB. Evidence stays local in `.agent-acceptance/2026-12-20-E14-T01/` (timings, held-out labels, edge results, `second/`, `interaction/` and fresh references). Reused the earlier same-day long-document geometry, independent color fills and cached rasters. Rebuilt the ordered XML controls, sampled new Word ranges disjoint from the previous glyph set, and opened a different five-page source in fresh Word sessions. Non-space streams matched by page across each original and color control.

**Coverage and correctness have different denominators.** The uncolored range-to-glyph maps cover 33,384/33,555 body and 3,598/3,600 cell candidates on the tender, 1,245/1,302 and 40/40 on the second layout. The latter excludes 55 nonlinear positions and two picture placeholders from matches. These counts alone cannot validate offsets.

In the following table each result is **eligible / mapped / correct / wrong / unresolved**. Mapped means a unique returned ID. All other hits are unresolved. Insets are measured from the independent PDF fill, glyph or object bounds. Color labels identify the original glyphs and physical cell origins. Compare the same points and repeat on disjoint portions along the edges. Never interpret a fill edge as a precise border stroke.

| Controls | Result |
| --- | --- |
| Tender body and cell glyph centers, 0.5 pt inset guard | 272/272/272/0/0 and 73/73/73/0/0 |
| Tender glyphs 0.25 pt inside either side, raw then guarded | 690/682/682/0/8 and 690/0/0/0/690 |
| Second layout body and cell centers | 93/93/93/0/0 and 15/15/15/0/0 |
| Tender and second layout cell centers, including 136 and 3 empty | 339/339/339/0/0 and 12/12/12/0/0 |
| Tender two clipped native shapes, center plus 2 pt insets | 10/10/10/0/0 |
| Two actual centered inline PNGs, center plus 2 pt insets, raw COM then centered line | 10/0/0/0/10 and 10/10/10/0/0 |
| Two **synthetic** inline and floating images, center plus 2 pt insets | 10/10/10/0/0 |
| Tender spaces at independent PDF centers, marker hit then isolated-gap hit | 571/151/150/1/420 and 571/145/145/0/426 |
| Disjoint interior spaces using a unique neighboring window, same policies | 63/10/10/0/53 and 63/19/19/0/44 |

The real images were uniquely identified by embedded dimensions. Raw positioning missed by up to 188.35 pt. Using XML alignment and Word line geometry in a centered, single-picture paragraph reduced maximum error to 0.575 pt. No claim for overlap, crop, rotation or mixed alignment. The space error selected the previous space in a run. Test isolated gaps only with both adjacent glyph offsets, at least 6 pt vertical overlap, a gap over 1 pt no wider than the smaller glyph height, 0.5 pt insets and exactly one match. All other marks remain structural hints unless independently proved.

**Cell edge stress.** Each row uses four points per origin, 1,356 on the tender and 48 on the other layout. Entries are correct / wrong / unresolved. Sum the first two for mapped. Nine vertical continuations contribute no new tender origin. Includes landscape geometry. Fresh disjoint runs reproduced the paired counts.

| Layout and inset (pt) | Raw | 0.5 pt guard | 2.5 pt guard |
| --- | --- | --- | --- |
| Long, on fill edge | 923/376/57 | 546/41/769 | 0/0/1356 |
| Long, 0.25 | 1082/231/43 | 761/0/595 | 3/0/1353 |
| Long, 0.5 | 1315/41/0 | 923/0/433 | 3/0/1353 |
| Long, 1 | 1356/0/0 | 1315/0/41 | 8/0/1348 |
| Long, 2 | 1356/0/0 | 1356/0/0 | 546/0/810 |
| Long, 4 | 1356/0/0 | 1356/0/0 | 1356/0/0 |
| Second, 0.5 | 47/1/0 | 28/0/20 | 0/0/48 |
| Second, 1 | 48/0/0 | 47/0/1 | 0/0/48 |
| Second, 2 | 48/0/0 | 48/0/0 | 4/0/44 |
| Second, 4 | 48/0/0 | 48/0/0 | 48/0/0 |

**Structure.** Reconciled 1,172 top-level paragraphs and ten tables in order. XML eligible / confirmed unique in-page marker / unresolved counts were 883/860/23 paragraph ends, 282/279/3 empty paragraphs, 339/339/0 cell ends, 6,200/417/5,783 top-level ASCII spaces. Three paragraph hints were off-page and three space markers ambiguous. All confirmed IDs agreed, including two tabs, thirteen manual page breaks, seven section ends, one run carriage return and one page-break-before property. Exclude 54 tab stops, automatic wraps and non-ASCII spaces. The probe sampled only the first space on eligible lines. Marker-center checks establish identity only. On the second layout, XML and Word agreed on 23 empty paragraphs, 135 body and 17 cell spaces, 12 cell ends, three page breaks and a section. Withheld nine field tabs and one apparent empty field terminator.

**Gestures.** In headless Chrome 159.0.8154.108, 1560 × 1250 at DPR 1, 80 adjacent-page pairs ran forward and backward at fit, 75% and 100%. Independent labels came from XML order, Word positions, unique PDF text context and colored interiors. Per direction and zoom there were 18 natural splits and six repeated pairs each for text and strip, plus 27 empty and five table pairs on the strip. All 480 hovers and 480 drags matched, including 144 text and 336 strip selections, zero wrong or unresolved. Forty-eight changes of identity, revision, view or geometry and twelve cancellations returned no selection. Five earlier insertions moved a Word bookmark from page 37 to 43. Each stale range differed and was refused by the prototype, then the freshly mapped glyph matched the bookmark. This tests scripted scrolling and a revision gate. Desktop auto-scroll, actual write enforcement and arbitrary anchor tracking remain implementation checks.

### Measurements and release budgets

Nearest-rank p50 / p95 in milliseconds, recomputed from the raw series including `timings.json`. For six samples the median uses rank three. Disregard the earlier convenience summary in the local log. The small Word series provide planning baselines only. Cold starts include a new Word process with OS caches available. Warm runs use the same open file. Word paint ends at a decoded page bitmap. Usable adds a fresh linear-line map and a unique Word-verified text hit. The 15 unedited first/middle/last bitmap checks matched the corresponding full-export pages. Edit timing includes insertion, repagination and new page lookup. Browser jumps end at the following animation frame. Hover and drag measure input dispatch through result read, including automation and scripted scroll, excluding user dwell and scanout.

| Operation | n | Measured p50 / p95 | Desktop p95 ceiling (ms) |
| --- | ---: | ---: | ---: |
| Cold paint / usable | 6 | 3303 / 4531 and 4861 / 6039 | 6000 / 8000 |
| Warm Word page paint / usable | 9 | 640 / 894 and 1174 / 1857 | 1500 / 3000 |
| Edit to fresh paint / usable | 5 | 1007 / 1065 and 1978 / 2014 | 2500 / 4000 |
| Cached jump | 90 | 6.9 / 7.0 | 50 |
| Cached hover | 480 | 4.849 / 7.829 | 16 |
| Cached cross-page drag | 480 | 8.039 / 15.713 | 33 |

Word peak working set reached 369.3 MiB. Browser tree RSS sampled every 150 ms rose from 384.65 to 657.30 MiB, with possible shared-page double counting. Budget 512 MiB per owned Word process and 350 MiB growth over idle for the desktop UI tree excluding Word. Measure comparable phases separately and record visible desktop paint. Repeat on both layouts with resource release checks.

**Deferred performance baseline.** The original targets remain comparison points for `E15-T01` (formerly E14-T22). Only the 75-page case has a 416 MiB incremental UI allowance. The five-page case retains 350 MiB. See that task's measurements and decision. These timing and memory budgets do not gate the four-document MVP. Safe, fresh targeting still applies.

**Coverage gates for T06 and T08.** Per layout require at least 95% body and 99% table non-space candidate coverage. Require 100% correct on the labeled ordinary centers, 4 pt cell insets, supported picture centers and 2 pt picture insets, split and repeated endpoints and the 80-pair gesture matrix. Require at least 97% confirmed paragraph and empty-paragraph structure separately, all supported breaks, tabs, cell ends and section properties, and at least 25% correct on the combined independent space controls with successes on both sets. Track all unresolved classes and distance bins. Refuse unsafe edge, collision and stale cases, show an explicit adjustment or focused editor, and require zero wrong accepted targets. Recheck on new controls before broadening support.

The same five-page input rendered one day apart changed two digits of a native time field, 250 pixels on the first page. The new same-run double reference was stable. Bind the map to the actual render and rerun double references for comparisons. No masking, timestamp rewriting or E14 export-equality claim.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 feasibility
- **Claimed At** — `2026-12-20T15:35:51+08:00`
- **Branch / Base SHA / Worktree** — `main` / `d81e860` / main checkout
- **Modified / Uncommitted** — Task records only. Private measurements remain local.
- **Last Green Command** — `npm run verify` and the focused `compare:word` double reference
- **Blocker** — None for the investigation.
- **Next First Action** — Use the control classes and budgets in the architecture review.
- **Decisions** — Go for qualified targets. Reject unguarded edges, unverified marks and stale pages.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T01.
- `2026-12-20` — Measured both layouts, 480 drags, stale refusals and actual repagination. Independent review checked the raw totals. Tier 0 `npm run verify` passed. Updated T03, T05, T06, T08, T09, T22 and T24.
- `2026-12-27` — Moved the performance reference to E15-T01. Kept the targeting results and earlier measurements.

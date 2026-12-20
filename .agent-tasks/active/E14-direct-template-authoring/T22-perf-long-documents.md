# E14-T22 · [perf] Keep long-document navigation and editing responsive

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T09`, `E14-T16`, `E14-T18`, `E14-T19` · `task/E14-T22-long-documents`

## Outcome and scope

Measure the desktop path against the T01 budgets. Prioritize visible pages and nearby selections, bound page and geometry caches, deduplicate in-flight requests and cancel obsolete work. Keep local pointer events independent of Word and avoid a whole-document scan before the first usable page.

Refresh affected mappings after a committed edit, including all downstream pagination changes. Preserve stable visible pages, reject obsolete selection events and release resources on close or switch. Avoid changing layout, target coverage or protection semantics to improve timing.

### Baseline from T06

In the Windows development build, the inspector requested a fresh Word export for each new map. In three warm first, middle and last page checks per file, nearest-rank p50 / p95 from the page jump through the next frame and verified hit was 7,928 / 8,082 ms for the 75-page tender and 1,242 / 1,700 ms for the five-page layout. Thirty cached jumps per layout took 10.5 / 22.0 ms and 6.9 / 10.3 ms respectively. In the combined instrumented run, peak Word working set was 519.8 MiB and summed desktop tree working sets excluding Word grew 668.8 MiB over idle. This includes the earlier comparison views, the inspector and capture overhead. It can double-count shared pages.

The tender warm selection and recorded memory peaks exceed the original budgets. Prioritize eliminating redundant full exports for nearby selections while preserving same-generation evidence, bound resident page buffers and release inactive comparison views. Repeat measurements with a single surface, separately for each layout, and sample idle and post-close memory. Keep the original ceilings. Local measurements are under `.agent-acceptance/2026-12-20-E14-T06/head/`.

## Acceptance

- Use the [T01 p95 and memory ceilings](./T01-spike-page-targets.md#measurements-and-release-budgets) on each layout. Include the actual visible frame and usable hit, warm Word work versus cached navigation, and peak Word versus incremental UI working sets. Report nearest-rank quantiles with sample counts and prewarm conditions.
- Use the long tender and a contrasting case. Report separate cold first-page display and first usable selection, warm jumps to first/middle/last, scroll, hover, cross-page drag, edit-to-fresh-proof, cancellation and peak memory. Record machine, sample counts and p50/p95 where applicable.
- Add deterministic regression tests for cache eviction, stale completions and request counts. Re-run independent target checks and full-page comparisons. Require no wrong accepted target, no blank flash and no regressions against the approved timing and coverage budgets.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Instrument the existing page and mapping lifecycle using the T01 start and stop definitions before changing scheduling.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T22.

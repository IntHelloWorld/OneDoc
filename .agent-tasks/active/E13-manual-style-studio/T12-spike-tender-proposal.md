# E13-T12 · [spike] Validate the tender and research proposal through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T11`, `E13-T48`, `E13-T49`, `E13-T50`, `E13-T51` · Non-PR investigation

## Outcome and scope

Time-box both documents to two working days. Exercise the complete long document in Studio. Inspect the intended clauses, fixed identifier or date, repeated references, content controls, bookmarks and section boundaries with the local recipe. Verify accurate navigation on remounted PDF pages and use the tree when a visual anchor is ambiguous.

Compare list restarts, spacing and wrapping, orientation, margins, first-page behavior, inherited headers and footers, page totals and alternate content across all sections. Distinguish document length from the need for separately editable regions. Record an E12 decision only if the real authoring task requires separated writable regions.

For the research proposal, check the narrative writing region, nested and merged tables, cell padding, landscape transitions, section-specific numbering and footer text boxes. Resolve the intended form cell explicitly. Check entering a distinct value and clearing it when the source cell is blank.

## Checks

Trace legal cut diagnostics through the shell and validate references in the exported document. Check for clipping, duplicate page breaks, wrong-section stories, broken links and stale preview revisions. Keep protected bookmarks intact. Never discard a required section to make the result pass.

## Acceptance

Run the [Word and reuse checks](./EPIC.md) separately for both documents through the last page. Change a fixed value and grow a clause or narrative section sufficiently to move downstream content. Verify numbering and inherited stories through section changes and that reopening retains the clean master. Confirm earlier cases remain valid after common fixes.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T12/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

Record the tested revision, environment, observed result, first failure if any, Go/No-Go decision and follow-up task IDs here. Omit document contents, filenames, hashes and machine-specific paths.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / long documents`
- **Claimed At** — `2026-12-19T20:25:10+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a252deb` / main checkout
- **Modified / Uncommitted** — Private acceptance only.
- **Last Green Command** — `npm run verify` on `a252deb` and protected-structure checks on both masters.
- **Blocker** — The proposal and tender both have stable sources and equal page counts but differ on export.
- **Next First Action** — Restore native section links and solid page color. Give authors a way to leave a field blank and identify the remaining glyph differences.
- **Decisions** — One continuous editable region per template still covers the intended writing. Retain all original pages and check every pixel.

## 进度日志（追加写）

- `2026-12-18` — Added tender and proposal acceptance across protected structures and section transitions.
- `2026-12-19` — No-Go on the first detached comparison. The proposal replaces linked stories and restarts numbering, and its page color is lost. An empty fixed field can be expressed in ODXML but the form only restores the placeholder. The tender differs by 15 pixels on four pages. Both changed documents and all masters are saved locally.

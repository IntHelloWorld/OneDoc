# E14-T02 · [spike] Trace real authoring jobs and decide the E12 boundary

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E13` · Non-PR investigation

## Outcome and scope

Time box this study to one working day. Inspect the six approved local DOCX cases with the current Studio. Rehearse a simple unmarked letter, a cover with a repeated field, a sample chapter, an existing form with expanding data and a new table defined by style. Label synthetic controls explicitly. Preserve source and master bytes.

Map each action to retained, writable or example-only content. Record where current authoring depends on manual XML, copying measurements, a block number or hand zoning. For each suspected interior lock, identify the two independent edits required on either side and why an ordinary single body, field or section cannot express them.

## Acceptance

- Record a sanitized workflow and the exact pass conditions for ordinary save, both previews, table creation and detached writing. Disclose untested cases. Keep source names, package contents and local evidence private.
- Decide T21 before closing this spike. If a real separated writing case exists, document it and retain the E12 dependency. Before expanding E12, align its scope, dependency graph and exit criteria with the required storage, compatibility, writing, Agent and export contracts. Replace the old manual zoning and naming requirements with end-to-end contract checks that E12 can pass independently of T21. Keep the dedicated ADR as the first E12 step and require its approval before code. T21 owns the paragraph-strip integration.
- Otherwise document the scope supported by the current model and explicitly revise T21 and the board after scope review. No silent downgrade, no new regions inferred from layout. Identify specific expression gaps for E05 only when reproduced.

Tier 0. Run `npm run verify` and record the results. Keep any private test inputs and evidence local.

## 实测结论与裁决

**Decision, 2026-12-20.** Go for ordinary editable content, separately disclosed examples and two distinct table operations. Keep the E12 dependency on T21. No-Go for representing a protected interior statement as an exclusion inside the current single slot. The dedicated E12 ADR must be approved before multi-body implementation. No new E05 expression gap was established.

### What was exercised

On Windows 11 with Word 16.0.20813, ran the current `npm run tauri dev` build in an isolated WebView2 profile and workspace. Opened the six inventory-checked copies and two synthetic controls through the file tree and template action. All eight had empty body boundaries and disabled primary save. Checked the six originals, working copies and six archived masters for unchanged bytes. Discarded the test drafts and closed the owned desktop session. Local observations and screenshots remain in `.agent-acceptance/2026-12-20-E14-T02/`. Cross-checked the prior detached A/B documents, packages and replay steps in the local E13 delivery evidence. Those are historical controls. This investigation did not recreate the six templates or claim new export equality.

| Case | Intended treatment and observed friction |
| --- | --- |
| Meeting minutes | Retain official framing, bind a changing value and edit the body. One contiguous body suffices. An ordinary letter still required zoning. |
| Academic report | Keep cover illustrations, table and page setup. Choose whether chapter headings and text start editable or remain examples. Rebuild contents links for each view. |
| Course paper | Fix the cover, link the author's name, capture heading and caption styles, keep the selected chapter only in the master. Manual block boundaries and a generic preview cannot express this choice. |
| Technical report | Capture a reusable grid style and generate independent tables. Historical recreation used measured layout values and structured source entry. Reusing design must grant no rights to edit a fixed form. |
| Research proposal | The fixed form supports choosing a specific blank cell after explicit zoning. The personnel table needs new data before merged summaries. A separate narrative case below requires independent edits on both sides. |
| Long tender | Expand a quotation grid before the protected total rows. Preserve merges, header and fixed columns. A landscape section or a table spanning pages alone needs no additional body. |

On a **synthetic** letter, unmarked save failed at the disabled control. On a **synthetic** cover, set the body manually, selected both occurrences in the fixed panel, named a field and explicitly confirmed reuse. The UI grouped two locations under one key. Undo removed just the second link. In the real proposal, manually chose the body endpoints, navigated by block, picked a specific table cell and created a field. No master was overwritten.

Current model checks accepted one continuous range and rejected an interior fixed gap or exclusion. The compact preview gave a blank paragraph, the generic specimen thirteen blocks with one table and no image. The heading-only skeleton cannot store a sample chapter. A two-column absolute layout accepted a new six-row grid and rejected three columns. A layout without fixed columns accepted three. The existing regression suites also exercised manual layout entry. Historical detached replay inserted hand-authored ODXML and supplied formatting measurements. These checks do not establish direct capture, row permissions, new-table generation from the page, source-free example retention, linked writer updates or Agent isolation. Those remain live acceptance work.

### Decision on protected interior writing

In two real detached exports, the same numbered prompt and directions occur once in the same section. Before them, the second export replaces two blank paragraphs with four paragraphs explaining relationships among work packages. After them it changes all ten non-empty paragraphs describing individual packages. The template author needs to preserve the directions and permit a diagram, table or narrative before them and additional multi-paragraph entries after them. The previous replay re-entered the directions as editable text. It did not protect them.

The fixed material is an explicit author choice. A shared writable slot exposes the directions. An outer lock sacrifices one side. Neither a scalar field, repeat row nor section change provides two independently growing block sequences. E12 owns the engine and its independent tests. T21 consumes it in the strip. Until then explain the conflict and prevent the unsupported save.

### Workflow exit checks

- Save an unmarked letter with ordinary prose intact. Remove source access, reopen the master, create two documents, edit one and check the other, original and master bytes. No XML entry, copy of raw measurements, block index or explicit slot selection.
- Render the complete proof with both linked occurrences, chapter, picture, table and representative values. Render the starting proof from exactly the detached creation input with fixed material, empty or chosen defaults, recomputed contents and an editable start. Filling once must change both linked occurrences, leaving a same-label independent field alone. Retain live assets only. Check recovery, search, diff, Agent, both exports and embedded template for sample sentinels.
- Append to approved blank data rows before the protected summaries with fresh identities and values. Reject cross-boundary merges and unauthorized writes atomically. Separately create a fresh table from a captured style, different headings, row counts and compatible widths. Reject an incompatible fixed grid before changing the document. Recheck both jobs after undo, reopen and Word reflow.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 feasibility
- **Claimed At** — `2026-12-20T15:35:51+08:00`
- **Branch / Base SHA / Worktree** — `main` / `d81e860` / main checkout
- **Modified / Uncommitted** — Task records only. Private evidence remains local.
- **Last Green Command** — `npm run verify`, `compare:word -- --all --check-inputs` and isolated Studio checks
- **Blocker** — None for this study. E12 requires its own approved ADR before code.
- **Next First Action** — Use the protected directions case in T03 and the independent E12 contract.
- **Decisions** — Go for single-body authoring. Retain E12 as a prerequisite for T21.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T02.
- `2026-12-20` — Reviewed all six workflows and two synthetic controls, checked the linked pair and undo and verified source and master integrity. Tier 0 `npm run verify` passed. Updated E12, the dependency graph and T03, T04, T18 and T21 after independent fact-checking.

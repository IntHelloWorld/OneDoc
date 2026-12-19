# E13-T02 · [spike] Measure the initial Studio workflow on the original inventory

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T01` · Non-PR investigation

## Outcome and scope

Time-box this baseline to one working day. Use the unmodified current app before T03. Establish what a user can do through the Studio and ordinary editor for each required document. Capture the revision and environment. Use the government letter to rehearse the procedure, then attempt every remaining case even if the first fails.

Review each local selection hint in the tree and original Word pages. Record a meaningful editable range, representative style roles, exact field occurrences, retained fixed areas, content-only replay and a changed-content exercise. Check legal cuts, linked headers and referenced bookmarks before freezing the recipe. Keep recipes private. Do not narrow the intended writing task to fit current limitations.

Follow the [Word acceptance contract](./EPIC.md) wherever possible. If a step is unavailable, record its first blocker. Distinguish unsupported author actions, loss during import, template cleanup, export drift, rendering instability and missing environment prerequisites. A successful structure scan, style-only import or A/B preview is insufficient.

## Checks

Trace the Studio entry, source analysis, `template_pkg` zoning, `docx_inspector` conversion diagnostics, save, new-document flow and native-shell export. Use the comparator from T01 for actual deliverables. Inspect differences by fixed or editable region before assigning ownership.

## Acceptance

Produce one local record per original input with the first failed action or measured page result, affected feature and reproduction steps. Include one changed-content check per completed path. Map concrete gaps to T03–T08 or new focused work. Decide which paths to retain and which require changes before the first letter acceptance. A documented product failure is valid baseline evidence. Missing files or an invalid environment require a rerun.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T02/`. Record the decision and revise downstream specs before closing.

## Findings and decision

Tested `37e100a` on Windows using the live Tauri WebView2 at 1600 by 940 CSS pixels and Microsoft Word 16.0.20813.20006. Seven pairs of fresh reference renders were stable at 144 DPI. The seven disposable DOCX copies and originals retained their initial hashes. The private run directory has one result and recipe per input, rendered page anchors, both endpoints, field context, native story and bookmark checks, replay and reflow plans and lossless captures.

**Go for T03. No-Go for fidelity acceptance.** The first failed action was the same in all seven journeys. After opening a DOCX and choosing Make template, the author could not start with an unassigned body and a chosen, unchanged base. The interface already showed a range and 7 to 11 applied style matches with an Undo action. Selecting a body segment exposed no effective source formatting alongside the template. The field inventory was nested in the segment panel, with no dedicated inspector tab. These are product gaps before delivery.

The rehearsal continued through explicit start/end choices, selection and global settings, field attempts and the save or numbering confirmation. All seven intended continuous ranges could be selected. Wait for both PDF surfaces and the field result, especially on the long cases. Six journeys reached save confirmation and one reached the native numbering decision. Cancelled those prompts and discarded the drafts. No path produced an eligible manually authored template. Detached reopen, same-content export, changed-content reflow and pixel comparisons of final deliverables remain unmeasured. No preview or original was substituted.

| Case | Additional observation | Follow-up |
| --- | --- | --- |
| Letter | A single trailing date could be marked while retaining the tables. Directly formatted title and body values were unavailable for comparison. | T05, T06, T09 |
| Academic outline | Cover text could be marked. Conversion warned about TOC rebuilding and save exposed the double-numbering gate. Retained links target editable headings. | T04, T06, T10 |
| Academic form | The underlined space selection produced no field draft. Conversion also warned about table merges. | T07, T10 |
| Illustrated paper | Extended the short hint through substantive content. A field could be marked. Image degradation and TOC warnings require verification on the delivered document. | T04, T08, T10 |
| Technical report | The same value appeared in separate rows. Matching by row context allowed a single occurrence to be marked. Check native merges and shading. | T07, T11 |
| Proposal | The chosen merged cell is genuinely empty. There is no text span to select. A section warning accompanied the broader range. | T04, T07, T12 |
| Tender | The broader clause range crossed a section boundary. A fixed occurrence could be marked after the operation settled. Verify page totals and story inheritance. | T04, T07, T12 |

Keep the legal-cut controls, Word reference mapping, explicit occurrence editing, numbering checks and export audit. The current save route separates local persistence from export audit. New-document creation and native-shell compilation remain downstream of a verified template. Treat conversion diagnostics as leads, not measured export loss. No evidence yet calls for an independent second body or an E05 expansion.

After the journeys the isolated app window failed to close normally. WebView2 reported a failed message during teardown. The disposable app process was stopped after restoring the temporary preferences. The pre-existing Word instance remained and no test processes were left. Recheck clean window exit in Tier 1.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 Studio baseline`
- **Claimed At** — `2026-12-18T12:27:12.333Z`
- **Branch / Base SHA / Worktree** — `main` / `37e100a` / main checkout
- **Modified / Uncommitted** — None. Seven private results retained locally.
- **Last Green Command** — `npm run verify` and seven verified Studio baseline records.
- **Blocker** — None for the investigation. Product gaps prevent delivery comparisons.
- **Next First Action** — Implement manual unassigned entry and the workbench in T03.
- **Decisions** — Go for T03. No-Go for fidelity acceptance. Keep all input-specific evidence local.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T02 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved workbench design to T03 and added a baseline before behavior changes.
- `2026-12-18` — Exercised all seven journeys on `37e100a`. Five field marks succeeded. Underlined spaces and an empty merged cell need T07. Documented the first unsupported action, updated T03 through T08 and recorded a teardown error. Independent evidence review and `npm run verify` passed.
- `2026-12-19` — The original baseline predates T36. Match local recipes by original case identity, even when the current inventory order changes.

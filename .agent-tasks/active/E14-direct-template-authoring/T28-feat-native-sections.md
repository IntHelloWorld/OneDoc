# E14-T28 · [feat] Deliver the first two reusable templates and qualify the other two inputs

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T33` · `task/E14-T28-native-sections`

## Outcome and scope

Use the section and story support delivered in `d807365` and `79c0681`. First demonstrate the existing one-span path on the letter and thesis. Then qualify the report and proposal inputs for T35. Limit implementation to a specific preservation defect needed by one of these four journeys. Reuse the landed code if the inputs already work.

## Acceptance

1. **MVP-1.** From the original letter and thesis, choose a meaningful paragraph, confirm the fixed material and save a master. Set the working source aside. Reopen, create a document, edit its body, save, reopen and export. Inspect both tables and the letter footer, then the thesis picture, sections and number restart. Record a runnable revision with repeatable user steps before preparing cases 4 and 5.
2. **Hunan report.** Follow the [object decision](./T32-spike-native-safety.md). Use a reviewed passive representation or a separately prepared, confirmed copy with an equivalent static image. Verify placement, size, labels and the absence of embedded payloads and dangling links. Disclose loss of object editing. A WMF relationship alone proves nothing. Never open, activate or carry the OLE payload.
3. **PKU proposal.** Check the internal styles, two floating tables, section carriers and tracking settings. If needed use a reviewed copy detached from the external template. Never fetch that template or silently alter revisions. Confirm the copy works offline with the intended table and writing positions intact.
4. For both additional cases confirm safe intake and a viable editing location. Keep a local record of input identity, approved preparation, differences and baseline. If a case cannot be prepared safely, name the exact gap and keep that case open. T35 checks the combined multi-region workflow.

Tier 1. Run focused checks and a fresh `npm run verify`. Exercise the affected workflow in `npm run tauri dev` with an isolated profile, screenshots, transition frames and console and IPC checks. Keep evidence local.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — npm run verify on 79c0681 for the earlier single-span subset. New case acceptance remains open.
- **Blocker** — -
- **Next First Action** — Rehearse the two original one-span journeys on current main and capture the MVP-1 handoff. Then check the two additional inputs without modifying the originals.
- **Decisions** — Earlier section work remains landed. The previous cases 2 and 6 gate is retired for the MVP. Keep the safety decision on case 4. T29 can proceed independently.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.
- `2026-12-27` — T27 follow-up measured the retained children containing an element name outside its supported vocabulary for the six T32 intervals. Lower bounds in source order were 35/51, 23/49, 60/83, 280/297, 189/332 and 1190/1190. The scan reads only document XML, checks the pinned inputs and makes no rendering or admission claim. Two runs matched. See `.agent-acceptance/2026-12-27-E14-T28/` for the local breakdown. Hold the embedded object in case 4 for a safe explicit decision.
- `2026-12-27` — Moved the single-section example to T33. Keep the two- and eight-section cases and cross-boundary checks here.
- `2026-12-27` — Landed `d807365 [feat] Preserve Word sections and their native dependencies around one writing span` as a partial delivery.
- `2026-12-27` — Landed `79c0681 [fix] Validate implicit styles, allocation bounds and native role ownership before replay`. The final incremental checks passed after closing the application. Full verification passed with six Vitest workers after timeouts at the default concurrency. No deadline or comparison tolerance changed.
- `2026-12-27` — Original 3 matched the stable Word reference on all eight pages at 144 DPI. The 64-character paragraph grew to 2,704 characters and the export grew to eleven pages, retaining the last section's 1, 2, 3 page labels and all 83 fixed children. Generated two- and eight-section fixtures separately verified orientation, linked footers, a restart at 7 and story replacement.
- `2026-12-27` — In an empty library with only two independent document copies, used Replace, Undo, Redo, Save, file switching and export. Embedded templates stayed byte-identical. The two changed exports matched the equal-content library versions on seven and eleven pages with zero pixel differences. See `.agent-acceptance/2026-12-27-E14-T28/evidence.md`. Cases 2 and 6 still require independent admission and verification.
- `2026-12-27` — Reopened the remaining scope for four MVP inputs. Preserve the original 1 and 3 evidence and allow disclosed, approved passive copies for 4 and 5. No new case has been accepted by this planning change.

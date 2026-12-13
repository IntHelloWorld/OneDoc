# E13-T01 · [feat] Start a manual draft without inferred styles or ranges

[E13-manual-style-studio](./EPIC.md) · Depends on `E11` · `task/E13-T01-manual-intake`

## Outcome and scope

Audit the Word viewer entry, studio context and saved-template initialization. A fresh complete template starts unassigned, with a deliberate existing base profile and no fields inferred from the exemplar. A saved template starts from its explicit profile, slot, labels, keys, mappings and locks. Resetting the draft is reversible and never overwrites the base.

Bypass automatic style analysis, pool creation/application, quick and batch claim paths and shortcut entry points in the manual workflow. Address backend and frontend together. Hiding the banner alone leaves import-side effects. Suppress proposed ranges and field candidates at their producers for this workflow, including reattachment. Keep required parsing of real structure, literal field tokens, safety diagnostics and double-numbering checks. Preserve non-studio conversion behavior.

Represent unassigned as an editing state distinct from `autoCompat`, `autoStrict`, `styleOnly` and an explicit range. Until assigned, show the source as context and block full-template save/create with an actionable instruction. Avoid constructing a destructive shell from implicit defaults. Reject stale async results after switch, close or reset. Remove unused entry points and any resulting orphan code in the owning change.

## Integration points

Inspect `DocxPreviewPane`, `studioDraftInit`, `useStyleStudioDraft`, `useStudioStyleClaim`, `studioZoningModel`, Rust `render_service/studio_session.rs`, `template_pkg/fixed_zone_view.rs` and attachment analysis. Coordinate types in `src/types/`, `src/lib/tauri/studioApi.ts` and Rust DTOs if required. Review frontend, style and IPC specs.

## Acceptance

Open a file with misleading Word styles, a plausible body and repeated date blanks. Assert zero inferred draft edits, claims, candidates and source writes. Switch to a saved template with previously configured mappings, reopen, then switch back. Check that a late open cannot repopulate the wrong draft. Keep existing numbering safety and import coverage.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T01/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Trace one Word open through the viewer, session initialization and draft hooks. Record which paths currently infer a profile, choose a range or write a role map.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T01 from design 08 and the manual authoring brief.

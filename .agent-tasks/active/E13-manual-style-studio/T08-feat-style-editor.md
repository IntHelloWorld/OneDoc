# E13-T08 · [feat] Edit layout and type by hand across existing modes

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T05` · `task/E13-T08-style-editor`

## Outcome and scope

Make `全局样式` a manual settings surface. Match 08's primary controls for heading and body font, size, emphasis, spacing, reset and explicit sample refresh. Keep the existing supported heading levels, text roles, page setup, margins, header/footer, numbering and table controls reachable in grouped sections. Do not add a new formatting engine or claim interaction.

For full templates, render changes on writable content while preserving fixed layout and locked scopes. For `配置排版样式`, show a standard sample, omit zoning requirements and persist only intended style settings. For `微调当前文档`, compare the actual document before and after and keep local overrides separate from master-template changes. Switching a role only changes focus. It must never apply a source style.

Keep manual values through preview and undo. Explicitly handle shared native styles, role splits, numbering conflicts and migration prompts without routing back to a claim modal. Cancel must not change the original document or library. Make save destination and affected content visible in each mode.

## Integration points

Review `StudioInspectorPanel`, `TypographyTab`, `PageAndHeaderTab`, `NumberingAndTableTab`, `NumberingConfigCard`, `studioDraftInit`, `useStyleStudioDraft`, `StudioModeBConfirmModal` and numbering dialogs. Preserve validated style overrides and the current preset inventory. Update frontend and style specs.

## Acceptance

Verify changes and resets in all three intents, including existing mapped templates, a shared native style, locked headers, numbering cancel/confirm and an active document with overrides. Check actual B output after refresh, no premature writes and no shifted fixed typography from a body-only change.

Add targeted automated tests in this change. Pass `npm run verify` and Tier 1 with `npm run tauri dev` in WebView2. Capture the changed path, check console and IPC errors, and keep PNGs and transition frames under `.agent-acceptance/<YYYY-MM-DD>-E13-T08/`. Follow [the task workflow](../../README.md) for review, landing and evidence.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Trace a manual heading and paragraph edit from the existing controls to the effective profile, B request and saved role definition. Compare all three entry intents.
- **Decisions** — Follow the manual-only [E13 contract](./EPIC.md). No trial workflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T08 from design 08 and the manual authoring brief.

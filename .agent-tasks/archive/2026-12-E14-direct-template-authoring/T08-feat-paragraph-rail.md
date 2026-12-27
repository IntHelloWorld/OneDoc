# E14-T08 · [feat] Select logical ranges using a paragraph strip

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T07` · `task/E14-T08-paragraph-rail`

## Outcome and scope

Place a narrow interval beside each paragraph, including empty ones, and one per table. Highlight content and intervals in both directions. Show the full selection for split paragraphs and anchored pictures. Keep the strip visually separate from page ink and formatting marks.

Support click, drag, reverse drag, Shift-click, cross-page extension, automatic scrolling and Escape. Preview inclusive endpoints before applying any purpose. Do not expose internal IDs or require entering a range. Toggle nonprinting marks independently of purpose highlights.

## Acceptance

- Verify every included page and map in one generation. Reject a replaced middle page, a missing participant or a view change before commit. A reference or proof cannot grant authority to edit.
- Repeat [the 80-pair matrix](./T01-spike-page-targets.md#measurements-and-release-budgets) with real automatic scrolling and pointer capture. Freeze or cancel on a missing page, transform or render change. Record exact endpoint identities and cancellation results separately from timing.
- Test selection across paragraphs and pages at the T01 zooms, including empty paragraphs, long tables, multi-page paragraphs and unsupported boundaries. Confirm exact logical members, cancellation and preserved scroll position. No accepted wrong target.
- Verify hover, zoom and selection never dirty the draft, add history, invoke Word per pointer move or change printable output. Check the interaction budget on the long document.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-20T18:40:51+08:00`
- **Branch / Base SHA / Worktree** — `main` / `613408a` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `613408a`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Measure up to five consecutive pages in one Word generation. Verify complete story spans, ordered members and attached pictures. Allow a one-position gap only after a confirmed compiler table spacer. Keep references read-only and reject incomplete selections.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T08.
- `2026-12-20` — Landed `613408a [feat] Select verified cross-page paragraphs and tables on the Word canvas`. Independent review and both full Windows checks passed. On the 75-page reference all 480 real edge-scroll drags and 480 scripted-scroll controls matched both endpoints and every logical member, with zero extra Word requests. Authoring and reopen verified one blank, split paragraphs, a multi-page table, the following paragraph and independent nonprinting marks. Escape, capture loss, missing middle page, translation, zoom and preview cancelled. See T22 for the latency split. Local evidence in `.agent-acceptance/2026-12-20-E14-T08/head/`.

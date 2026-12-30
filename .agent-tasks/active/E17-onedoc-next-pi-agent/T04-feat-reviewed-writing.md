# E17-T04 · [feat] Stage writing and review one atomic change

[E17](./EPIC.md) · [Design](../../../onedoc-next/WRITING_AGENT.md) · Depends on `E17-T03`

## Deliverable

Introduce the write scope and register `insert_blocks` and `edit_text`. A writer can request a structured report, inspect the complete candidate and apply or reject it as one unit. A later request can edit multiple non-adjacent passages in the accepted document.

## Scope

- Create a host-owned candidate from the authorized snapshot. Bind each reference to a block revision. Make staged insertions and edits available to later authorized reads. Support append-only generation into an empty or existing document, including headings, paragraphs, lists and captioned rectangular tables. Enforce permitted boundaries and assign each new ID once.
- Share the existing content rules, block schema, document limits and numbering. Use separate typed tool schemas. An exact replacement requires a unique, nonempty old string within one identified field, plus an explicit new string. No whole-document text patch or execution of markup.
- Show additions, old and new values, unaffected gaps and recomputed numbering. Review the final difference by stable identity. Extend the writer beyond its current single-range `applyReviewed` entry point with a guarded single history transition for the complete candidate. Preserve the direct assistant's original replacement limits.

## Acceptance

- Generate a report and a table using the configured Pi provider. Confirm no new blocks enter the live editor, save, preview or export until accepted. One undo removes all additions. Redo restores the same IDs. Edit two separated paragraphs around a protected image and verify its bytes, caption and all untouched fields.
- With deterministic fixtures, try ambiguous text, missing `newText`, malformed input, extra fields, changed role, oversized document, scope escape, empty diff, double acceptance, late cancellation and a failed final call after a successful insertion. No partial proposal can apply.
- Edit then undo while review is open. Switch selection, template, provider or document. Old results must be unusable even if the displayed words match. Exercise review rejection during a pending save and verify typing never merges with agent history.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E17
- **Claimed At** — 2026-12-30T22:42:23.5888912+08:00
- **Branch / Base SHA / Worktree** — main / a73fbb9 / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and the required acceptance checks.
- **Blocker** — None
- **Next First Action** — Claim T05 from main and test exact cell edits and bounded deletion with the report fixture.
- **Decisions** — Keep every proposal in a private draft. Only earlier turns may authorize dependent changes. Apply one final diff against the same writer, selection and connection. Preserve the direct assistant limits.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T04. Planning only.
- `2026-12-29` — Released the claim at the boundary after T03 (`b6588cd`). No T04 implementation, provider call or code commit was made.
- `2026-12-30` — `a73fbb9 [feat] Review Pi insertions and text edits in one writer transaction`. Independent review, clean root and Next verification and isolated Tier 1 passed. Four earlier desktop generations stopped before a tool. The adapter now strips verified reasoning markers, including empty ones, without replay. In the isolated live run, read_blocks and insert_blocks generated seven blocks in three turns (15.9 s, 6994 input and 641 output tokens). A read and two edit_text calls changed two separated paragraphs (13.6 s, 6851 and 315). Undo and redo preserved IDs, the image, caption and template. A staged appendix (6.3 s, 4047 and 90) stayed out of the save, preview and byte-matched Word export. A development window previously lost its native event target at teardown. The separate rerun closed normally with no residual host. A transient legacy CLI lock assertion passed on the targeted and full reruns.

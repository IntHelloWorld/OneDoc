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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — main / b6588cd / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. The empty T04 branch was retired. The task and both isolated author worktrees are clean and detached.
- **Last Green Command** — T03 passed both clean verification suites, isolated verification, independent review and Tier 1 at `cab82a2`. The ledger passed `npm run check:docs` at `b6588cd`.
- **Blocker** — Paused at the user's request after T03. Resume on request.
- **Next First Action** — Claim T04 from current main. Specify the before and after documents for an insertion plus edits at two non-adjacent positions, with stable IDs. Bind read and write scopes through the prompt acknowledgement and test permission reset.
- **Decisions** — Reuse the existing plain text and numbering rules. Only the writer can commit a complete candidate in one history entry. Keep the read-only scopes available and make writing explicit.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T04. Planning only.
- `2026-12-29` — Released the claim at the boundary after T03 (`b6588cd`). No T04 implementation, provider call or code commit was made.

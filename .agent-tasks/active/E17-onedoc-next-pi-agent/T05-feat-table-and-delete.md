# E17-T05 · [feat] Edit table structure and remove reviewed content

[E17](./EPIC.md) · [Design](../../../onedoc-next/WRITING_AGENT.md) · Depends on `E17-T04`

## Deliverable

Complete the seven-tool registry with `edit_table` and `delete_blocks`. Review exact cells, affected rows or columns and removed blocks in context. Support one Agent request that updates a table and its separate conclusion in the same candidate.

## Scope

- Enforce the [tool contracts](../../../onedoc-next/WRITING_AGENT.md#seven-document-tools) including one-based row and column coordinates, header protection, exact prior values and fresh references. Group both payment updates into one `set_cells` call. Validate every old value against one revision before staging the changes. Apply a structural edit only against a sufficiently observed table. Return new references and require fresh reads after shape changes.
- Reject duplicate targets, stale table revisions and cross-image ranges. Require full observation of every deleted block. Highlight all removed content and the remaining neighbors. Keep table captions, unaffected text, generated labels and the active template consistent.
- Exercise the real Pi chain. Use a table with columns `Module`, `Passed`, `Executed` and `Rate`. Header is row 1. Rows 2 and 3 both contain `40`, `50` and `80%`. Only row 3 is payment. Separate the conclusion with an image. Independently check `43 / 50 = 86%`. The model may propose text, but the host and reviewer must show the actual changes.

## Acceptance

- The reviewed diff contains just row 3's passed count and rate, and the related conclusion. The control row, another occurrence of `40`, an intervening image and template remain identical. Reject and retry, then accept, undo and redo exactly once each.
- Cover insertion and deletion on both axes, first and last positions, leading zeros, empty cells, dimensions at and over limits, header deletion, stale coordinates and two dependent edits using one obsolete reference. Reject an attempted second mutation on the obsolete reference and discard the entire run.
- Test block deletion at both scope boundaries and forbidden removal of an unseen or excluded block. A late invalid deletion cancels all earlier staged edits. The seven schemas, tool declarations and executors must agree exactly.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Build the repeated-value report and list the exact permitted changes for the payment count, rate and conclusion.
- **Decisions** — A model supplies changes and observed references. Local checks enforce identity, shape and scope. An invalid step cancels the batch.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T05. Planning only.

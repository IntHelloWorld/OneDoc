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

- **Claimant / Session** — Codex / E17
- **Claimed At** — 2026-12-30T23:25:55.8752884+08:00
- **Branch / Base SHA / Worktree** — main / 8285dce / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and the required acceptance checks.
- **Blocker** — None
- **Next First Action** — Wait for an explicit request to resume. T06 is still TODO. Its offline assembled integration suite and full desktop delivery acceptance remain outstanding.
- **Decisions** — Keep exact strings and one-based positions. Only earlier turns establish read permissions. A structural change requires a fresh read. The host checks actual adjacent document positions for deletion and presents the complete candidate before one history transition.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T05. Planning only.
- `2026-12-30` — `8285dce [feat] Review Pi table edits and scoped block deletions in OneDoc Next`. Independent review, clean full verification of both applications, isolated build and Tier 1 passed. The live Pi exercise used a synthetic report. Read, edit_table and edit_text staged the rejected proposal in 13.8 s (9072 input, 384 output tokens). The retry also requested the outline and took 22.9 s (12012 and 504). One grouped edit changed only payment row 3 to 43 of 50 and 86 percent, with one separate conclusion edit. Control, unrelated 40, intervening image, caption and template were unchanged. Outline, read, edit_table, re-read and delete_blocks staged an ID column with leading zeros and a list removal in 17.3 s (17863 and 319). Both approvals, single-step undo and redo matched the expected saved documents. Malformed, stale, partially observed, out-of-scope and late invalid mutations were rejected offline. The local desktop build staged all seven tools and passed launcher preflight without opening the user library. Paused after T05 at the user's request. T06 remains unclaimed.

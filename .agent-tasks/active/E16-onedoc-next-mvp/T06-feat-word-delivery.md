# E16-T06 · [feat] Deliver editable Word files and formatted clipboard selections

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A6 · Depends on `E16-T05`

## Scope

Expose standalone DOCX export and formatted copy of complete selected blocks. Deliver authored content in the effective template. Check the preview revision, confirm replacement of existing output and report failures safely. Keep the two delivery routes separately testable.

Run the full product journey across the prior milestones. Verify the new directory in isolation and both applications side by side. Capture the actual limits of Word paste separately from the fidelity of exported files. Leave any legacy retirement decision for a later request.

## Acceptance

- Open both exports in Word without repair and compare each unchanged document with its matching preview. On separate copies, edit a heading and a table cell, save and reopen to verify the edits. Cover both the offline and reviewed AI journeys. Simulate a failed write without altering an existing file.
- Paste the second numbered heading, body paragraphs and a regular table into a Word document with conflicting styles and existing numbering using Keep Source Formatting. Inspect numbering, fonts, indentation, cell structure and values after reopening. Verify that the original destination text keeps its formatting. Explain unsupported selections before copying.
- Repeat A1 through A6, including isolated installation and independent saves with both versions open. Record the baseline Word environment, WPS compatibility results and any remaining limits. Complete the Epic desktop checks before archival.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Prepare an empty Word file and a destination with conflicting styles for separate export and clipboard checks.
- **Decisions** — See the [product boundaries](../../../onedoc-next/MVP.md#8-boundaries).

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A6. Planning only.

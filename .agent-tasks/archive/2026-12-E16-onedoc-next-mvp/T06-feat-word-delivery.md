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

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T19:13:02.5410543+08:00
- **Branch / Base SHA / Worktree** — main / e17b17d / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Archive E16 after the clean main verification. Keep the existing application available independently.
- **Decisions** — Deliver only a current Word preview. Replace an intact Next export with consent and avoid concurrent writers. Use Keep Source Formatting for text and tables with editable literal labels. Use DOCX for pictures and full page layout.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A6. Planning only.
- `2026-12-28` — `e17b17d [feat] Export the reviewed Word document and copy formatted passages in OneDoc Next`. A1 through A6 and all 12 existing desktop journeys passed. Six editable files matched all eight Word preview pages at 144 dpi. Four pastes into conflicting styles preserved 870 checked values and the original destination formatting. Cancellations and failed replacements preserved prior bytes. WPS retained the page counts and content with up to 0.60 pt of picture size variation. The isolated build, both full verification gates and independent review passed. A transient Word exit check succeeded on retry. An unrelated recovery window shown after the existing app opened a test file was left untouched.

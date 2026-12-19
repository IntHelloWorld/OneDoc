# E13-T10 · [spike] Validate the academic report and course paper through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09`, `E13-T14`, `E13-T15`, `E13-T16`, `E13-T17`, `E13-T25`, `E13-T36` · Non-PR investigation

## Outcome and scope

Time-box the two academic cases to two working days. Make two independent templates using the original documents and their local T02 recipes. Record which heading levels, paragraphs and cover fields the user must be able to edit.

- For the academic report, check the shaded cover table, heading hierarchy, contents page, page references, dynamic time field and section transition. Diagnose source instability before comparing.
- For the course paper, check title and underlined fields, first-page and inherited stories, VML, table position and spacing around section breaks.

## Checks

Inspect cross-referenced bookmarks and TOC behavior before accepting boundaries. Distinguish a missing fixed asset from an editable figure that failed to import. If safe layout reproduction is unavailable, identify the exact unsupported case and route it to a dedicated decision.

## Acceptance

Require separate [Word and reuse verdicts](./EPIC.md) for both templates. Change cover values, add a heading and extend the body. Verify intended styles, page sequence, header/footer inheritance and references under the chosen field policy. Recheck the letter after any shared repair.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T10/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Decision for the retained cases

**Go for the academic report and course paper.** The two retained source fingerprints match the verified Word inputs from `ff3ca2e`. The five-page academic report and eight-page course paper matched exactly. Their changed-content documents grew to six pages with six working links for the report and ten pages with the intended changes for the course paper. T25 and the course paper findings below record the reuse evidence. The three-page control letter remained exact.

The withdrawn case contributes no pass or failure. Its last comparison remains a historical failure in T29. T13 still requires all six cases on a single final revision.

## Historical findings under the original inventory

**No-Go for E13-T11 on `1499f2c`.** The three source references were independently stable in Microsoft Word 16.0.20813 at 144 dpi on Windows. Used distinct Studio and detached import profiles, real editor fields, semantic content and native save dialogs. Each template was created from its own source. No exclusions or manual package edits. The full automated gate passed.

- **Academic report, equality failed and reuse failed.** The proposed split invalidated retained TOC links. Included the TOC, blank and page break with the six writable blocks. Retained the shaded cover title as one field, the second title and the cover table. Set native heading numbering on levels one through three. Both renders had five pages. Pages one and two matched. The first difference was 70 pixels at the page-three footer. The exporter inserted blank footers over inherited page numbers on pages three through five (T14). Page four lost a retained outline entry and live links, used different tabs and title formatting and printed wrong references (T15, T16). Four numbered heading bands moved on page five (T17). Total difference was 45,323 pixels. The second document changed one cover occurrence, added a heading and 46 paragraphs and grew to six pages. Its links, references and footers still failed.
- **Course paper, equality and reuse passed.** Kept the bookmarked title and marked only 21 underlined spaces for the name. Replayed six writable blocks including three literal heading levels. The initial direct-spacing recipe differed on pages six and seven, starting at the second-level heading. Reauthored from source with 8 pt after body and level-two and level-three headings, leaving level one at 11 pt before and after. Repeated detached creation and replay. All eight pages and boxes matched with zero changed pixels. A different name, an additional heading and 46 paragraphs grew the second document to ten pages. The figure and table moved forward two pages, with the section stories, underline and independent original intact. Reopened the clean master. No product change for this case.
- **Illustrated paper, equality and reuse blocked.** The 18-page reference was stable. A retained TOC at block 58 pointed into block 95. Studio correctly rejected the proposed split. Expanding the diagnostic range through the TOC crossed a section restart and included a chapter heading. The second author occurrence could be marked separately. The resulting package lost a fixed EMF drawing on the first page. The two ordinary body images, table and inline equation were inside the cleared range. The equation uses a WMF appearance inside an OLE object. The alternate stories and footer text boxes survived in the package. An abbreviated diagnostic export does not qualify as an equality or reuse run. Resolve link handling and repeat the graphics and equation work from T18 through T20 before retrying. No object activation or asset policy exception.

T14 through T18 depend on the last satisfied prerequisite, T09. T19 and T20 follow the T18 artwork investigation. Repeat all affected journeys and the letter after shared changes. Keep T11 through T13 gated on T10.

### Recheck after T26 on `26208d6`

The course paper, academic report and letter now pass unchanged-content comparison (16 pages in total). Word verified 43 native links in the first illustrated document and 45 after the author, header title, heading text and body length changed. The second document repaginated from 20 to 23 pages. The four headers used the new value. The selected author field, two figures, table, inline native equation and numbering survived a fresh reopen.

**No-Go.** The author approved an independent reference for this case alone. It changes only the original table of contents and legacy equation. Word refreshed 43 items from the current outline and verified every printed page and target. The single Office Math structure was independently transcribed against both original encodings and the rendered marks. A package review verified the scope, including unchanged sections, comments and other fields. The reference and manifest stay local under `.agent-acceptance/2026-12-19-E13-T26/reference/`.

The same 20-page export was compared against both stable 18-page references. The unmodified report records 2,546,663 changed pixels in common pages, and the approved reference records 2,578,541. There are also two extra pages. Both reports first differ on the cover in 5,654 pixels in the title area. Pages two through four match. The updated contents starts 2.5 points too high. The semantic import retained 94 blocks but omitted blank paragraphs. The approved comparison is `.agent-acceptance/2026-12-19-E13-T10/word-Xz8w2y/report.json`. See T26 for the unmodified report. Keep both verdicts. T27, T28 and T29 cover the remaining work.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / academic acceptance`
- **Claimed At** — `2026-12-19T11:11:58+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a980d85` / main checkout
- **Modified / Uncommitted** — None outside task records. Previous Word evidence retained locally.
- **Last Green Command** — `npm run verify` on `a980d85`. Both retained case fingerprints match the verified Word reports from `ff3ca2e`.
- **Blocker** — None for the two retained cases.
- **Next First Action** — Proceed to T11 with the technical DOCX. Confirm its original recipe identity before selecting the editable range.
- **Decisions** — Go for T11 under the revised scope. Keep the illustrated paper failure as historical evidence. Repeat both retained cases in T13.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T10 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved workflow regression to T13 and grouped the three academic acceptance cases.
- `2026-12-19` — Validated three stable references. The course paper passed after manual spacing adjustment. Split the measured remaining gaps into T14 through T18. See private evidence at `.agent-acceptance/2026-12-19-E13-T10/`.
- `2026-12-19` — Follow the T18 decision with targeted Word-native vector and equation work in T19 and T20.
- `2026-12-19` — T14 restored inherited page fields on all five pages. The first remaining difference is now on page four. The report still has 45,099 changed pixels.
- `2026-12-19` — T15 fixed printed numbers in the existing editable entries. Misaligned tabs and missing linked entries remain. The new comparison counts 45,122 changed pixels. The letter and calibrated course paper remain exact.
- `2026-12-19` — T19 restored the native fixed drawing in both reopened documents. A matched all first four pages. B differed there only in the intended author rectangle. Both contained shortened diagnostic bodies.
- `2026-12-19` — T20 proved Word can edit a bounded conversion, but OneDoc loses the formula and the native appearance differs. Keep the full comparison and reuse gates.
- `2026-12-19` — T21 through T24 landed. The desktop preserved an editable radical, superscript and number in both exports, and Word reopened both edits. Conversion changes typography. The isolated diagnostic differs by 1,236 aligned ink pixels. It does not satisfy the full-document gate.
- `2026-12-19` — T17 restored list inheritance. The report still differs by 36,024 pixels in total. T25 tracks the two remaining heading bands. Both control documents stayed exact.
- `2026-12-19` — T16 restored the complete report contents page. The remaining difference is 3,454 pixels on page five. The author chose a live contents rebuild and change notices for the illustrated case. T26 covers its separate multi-paragraph field.
- `2026-12-19` — T25 eliminated the final academic report heading and label drift. Word compared every pixel of the five-page report, three-page letter and eight-page course paper with zero differences. Six updated links resolved in the longer report. See `.agent-acceptance/2026-12-19-E13-T25/report.md`.
- `2026-12-19` — Verified T26 and prepared an independent reference from the original with only Word contents and native math updated. Both strict reports are still No-Go. Split cover, contents geometry and complete body replay into T27 through T29.
- `2026-12-19` — T27 matched all four opening pages. T28 matched every contents baseline and right edge. T29 retained both full comparisons and ruled out a new T28 regression in the extended document. No-Go. Follow T30 through T35, keeping T11 through T13 gated.
- `2026-12-19` — The author withdrew the illustrated paper. Its historical failure is excluded from the two retained verdicts. T36 updates the runner.
- `2026-12-19` — Verified the retained source identities against T28 and reviewed T10 and T25 reuse evidence. Both cases pass. Formal closure awaits publication of T36.
- `2026-12-19` — Verified the two retained source identities against T28 and reviewed their detached reuse evidence from T10 and T25. T36 passed the revised input checks. Go for T11.

# Direct template authoring on Word pages

**Current scope.** Studio can save a supported unmarked Word document as a [reusable master](./STYLE_AND_OOXML.md#direct-authoring-masters). Ordinary text, blank paragraphs, supported tables and pictures become editable starting content in each [new document](./OD_FORMAT_AND_ODXML.md#15-writing-from-an-authoring-master). Removing the original file or editing one instance leaves the other instances independent. The exported master contains this material, so review it before sharing. Unsupported structures block direct saving. Existing templates keep their explicit body and field choices.

A new Word draft leaves the open document’s paragraph, heading, picture and table layouts behind. Choosing a base template explicitly keeps that template’s layouts. A fresh direct DOCX draft starts with the original document's default body style. A paragraph or text run can still have its own formatting. Capturing a replacement body style takes precedence over the initial default. Reopening a saved template uses its saved settings.

Studio checks each source section's headers and footers separately. You can inspect a supported Word reference with multiple sections. A source section break still prevents direct saving because Studio cannot yet reproduce all of its settings in an independent template. The error may identify an earlier unsupported table or text format.

Opening an unmarked Word source or a saved direct master shows one Word page. Change the template name or description, undo or redo, inspect the page, switch between two Word proofs and save without assigning a body zone. Choose `完整示例` to review the examples and `新建文档效果` to inspect the starting document. Return to `编辑` to change the draft. A fresh source also offers its original Word view under `原稿`. An existing direct master has no link back to that file. Saving leaves the writing session alone. Creating a document from a saved template is a separate action. Legacy templates retain their range and field controls.

Select a contiguous range from the beginning or end using the page margin. The selection toolbar offers to fix the cover or closing material, extend or shrink an existing edge or release it. Selecting text or a cell requires explicit expansion to its complete host. The confirmation lists every affected unit, including blank paragraphs, page breaks, whole tables and anchored graphics. A lock in the page margin indicates protection in new documents. An author may still revise this material in Studio. The writable middle stays contiguous. An internal selection cannot absorb intervening paragraphs, and fixing the entire body is unavailable.

Choose `仅作示例` for a range of whole paragraphs, standalone captions, pictures or tables. Review the complete objects, locks and field positions that would be released. Any affected linked value starts blank. A teal marker in the margin identifies examples, which remain editable in the master. Select them to choose `恢复为正文`, `替换为通用示例` or `删除示例`. A restored range has ordinary writing permissions. Undo reinstates the previous bindings and purpose. Before sharing, save the revised master and check the retained sample count during export. A new document omits examples and retains a writable start even when all body material was illustrative.

Choose `设为填写项` on a verified ordinary paragraph or grid cell. Select the original words or place the caret in the dialog. Give the value a label and, optionally, an initial value. Choose an existing item to repeat its value. Reusing a label alone creates another independent value. Use `填写项` to locate each occurrence, rename a value or remove a binding. A range change lists the affected fields. Deleting a host requires confirmation of all its occurrences. Undo restores the previous scope and bindings together.

For a fixed form, select the entire table in the margin or choose `单元格` and click inside the desired origin. Use `允许填写单元格` to check one or more measured body cells. Only the top-left origin of a merge is listed. A table selection starts with the current permissions. A click on a single unbound, one-paragraph cell preselects that cell for review. Select individual paragraphs to keep labels and blank paragraphs fixed. The header row, unselected material and grid remain protected.

Choose independent values, one shared new value or an existing linked value. Confirm with `应用权限`. The entire batch is one undo step. In the editing view, `用途` outlines cells containing fields. Clear a checkbox to restore the original fixed paragraph. Use `填写项` to manage partial spans and remove their bindings. Remove all bindings from multi-paragraph cells before releasing the fixed table.

To let writers add rows, first allow filling in the representative data row. Select the fixed table or a data cell and choose `设置重复行`. Review the row, its editable positions and the insertion point. Insert before the first total to keep successive totals together, or choose the end of the table. A table has one approved pattern. Its row may contain horizontal merges. A vertical merge touching the pattern or crossing the insertion point prevents confirmation. Use `取消重复行设置` before changing the pattern's permissions or releasing the table. This keeps the original fields intact.

In a new document, choose `添加一行` in the form. The row appears immediately before the selected boundary, after all previous additions. Fixed labels, merged cells and formatting follow the representative row. All new inputs start blank, including fields whose original entry has a default. Linked positions share a value within one added row only. The form shows six additions per group. Use undo to retract an addition or redo to restore it. The original row, header and totals keep their own permissions.

The editing page and the shared master keep the original words. A new document replaces only the selected spans with the initial values or empty fields. The writer fills the document form, including the allowed values inside fixed material. Each cell value accepts up to 4096 UTF-16 units. Word wraps long values and repaginates. The writer can fill each permitted paragraph separately. The form rejects pasted rows, tabs and line breaks, preserving the template's paragraph structure. See [inline writing fields](./OD_FORMAT_AND_ODXML.md#17-inline-writing-fields).

The [Word page viewer](./IPC_AND_SIDECAR_RPC.md#studio-word-pages) supports inspection of text, paragraphs, tables, cells, pictures and verified spaces. In the direct workspace, choose `选择段落和文字` to load up to five consecutive pages from the current page. Click or drag in the strip, use Shift-click to extend, or press Escape to clear the selection. An incomplete paragraph, table or picture group requires a new window containing the entire group. The reference allows inspection only. The sections below describe the broader design, including protected ranges, examples and separate proofs. [ADR-0015](../adr/0015-direct-template-authoring.md) defines their ownership and compatibility rules.

## 1. Start on the document

A template author opens a DOCX, selects familiar material on the page and tells OneDoc how to use it. The first screen should answer “Where do I start?” with a usable document and one short hint, `选中内容，设置用途`. Ordinary content starts editable. An author can save a supported document without marking a body range, deleting the example text or completing a wizard.

A typical course paper illustrates the whole flow.

1. Open a copy in `制作模板`. Hover over the narrow strip next to the cover, drag through its last paragraph and choose `固定区域`.
2. Select the author's name inside that cover and choose `设为填写项`. Name it `姓名`. Link a second occurrence to the same value if needed.
3. Select a chapter heading and choose `提取样式 → 一级标题`. Repeat for body text, a caption and a table. Review the effect before applying it.
4. Select the sample chapter in the strip and choose `仅作示例`. Keep its headings, paragraphs, illustration and table visible while designing.
5. Inspect the complete Word proof, then switch to `新建文档效果`. Confirm the fixed cover, empty name field and a place to start writing. Save and reopen the template without the source.
6. Create a document, fill the name once and write a different chapter. The heading, caption and table styles are available. The sample chapter contributes no text or images to the new file or the writing Agent.

These are independent actions. For example, an author who only needs a letterhead can stop after fixing it and saving. Editing a template always uses its own draft and undo history. Import, cancel and save leave the source DOCX, the open writing document and other templates untouched.

### Choose writing regions on the original

[Hybrid authoring](../adr/0019-hybrid-template-authoring.md) defines the complete workflow below. Studio supports one confirmed writing span between checked section boundaries with native material on at least one side. Leave each paragraph carrying a section break in the fixed area. The section containing the selection supplies the writing page geometry. Fixed sections keep their orientation, borders, linked headers and footers, and page-number restarts. Only selected children enter the ordinary converter. The fixed table appearance, paragraph borders, indentation and supported headers and footers stay in the Word package. Live page numbers in supported simple and complex `PAGE` fields follow Word pagination after a text edit. A checked legacy picture may retain its internal PNG. Move the boundary to keep both ends of a supported navigation bookmark together. The ordinary header and footer text settings do not receive copies of fixed story text. The complete and starting views, save, independent reopen, text changes and detached writing reuse the same checked boundaries. A selection containing an unsupported structure must be moved or narrowed. More complex native dependencies, multiple spans and exceptions inside fixed material remain separate work. Supported unmarked documents still open for ordinary editing. Existing library templates retain their saved rules.

Consider a proposal with a detailed cost table, an editable summary and a signed-off declaration. The author wants writers to change only the summary. The proposed flow keeps all three on one work surface.

1. Choose to select writing material on the original when opening the DOCX. Show the checked Word reference without first requiring conversion of the entire document. A conversion error must never assign a lock.
2. Drag over the summary in the margin, in either direction. Show the whole range in reading order, including blank paragraphs and any continuation on the next page. Expand a partial table selection to the whole table only with consent. If a cut splits a field, bookmark or anchor group, explain why and offer a valid boundary where one exists.
3. Review the exact result before applying it. The summary starts with its current text and is editable. The table and declaration stay fixed in Word and will appear in new documents. Explicitly confirm both fixed sides. Cancelling leaves the prior draft and its history intact. Switching sources or views invalidates a pending choice.
4. Once native validation succeeds, open the draft on the same canvas. Only the summary enters the ordinary editor. Keep the fixed content visible and identify it in the margin. Change the summary, undo and redo, and inspect the newly printed page. Changing a boundary requires another review. Explain any content that cannot safely become editable.
5. Review the complete and starting proofs. Save the template, close the source and reopen the saved copy. Create two documents. Lengthening the summary in one may push the declaration to another page. Its wording and order, the table and any linked footer must survive. The other document and the master stay unchanged.

Select one complete span to use a single writing slot. For separate regions, add each selection in the margin and keep the same original open while moving between pages. Review the regions in document order with the intervening fixed items. Remove a mistaken selection before confirmation. Merge adjacent selections or leave a fixed item between them. A single confirmation creates the draft and one undo returns to the read-only original. Selection alone cannot enable save. Refuse unsupported sections or dependencies before applying the change. A page break or a change of section never creates writing permission. Multiple native regions use the [versioned native master](./STYLE_AND_OOXML.md) and independent writing owners. In a multi-region draft, select a short value in a fixed paragraph or use the cell tool to select an existing origin cell. Assign a separate name to each field. Check the example in the complete view and the initial value in the new-document view. A writer can fill or clear the declared value while the surrounding material stays fixed. Use independent values in existing cells. Linked values and generated rows are unavailable in this workflow.

A hybrid master keeps writable content as the initial text by default. Select whole items in one writing region and choose `仅作示例` to keep them only in the master. Choose `恢复为初始内容` on those same items to include them again in new documents. Exporting the template includes the examples. Compare the complete example and the new-document view before saving. A shared image stays available wherever a retained block still uses it. The original fixed instructions appear in both views. The starting proof must show exactly what creation retains, including any blank writing starts. If removing an example would break a live link or remove a required section boundary, explain the conflict without publishing a partial result. The option adds no general-purpose editor for retained Word content.

In the desktop Studio, `从原稿划区` opens a DOCX or DOTX directly for structural review. Embedded objects are refused at this entry. Choose `选择可写区` and click a paragraph on the page. Use `整表` for a whole table or drag in the margin to include consecutive items. A single region supports writing only. To add fields, leave their paragraphs or tables fixed and select at least two separate writing regions with a fixed gap. Add each region before moving on to the next. Check the count and remove any mistaken selections. Use `检查可写区` to see the proposed boundaries and the amount of material on either side. The reference stays read-only. A positive check establishes the physical extent only. It cannot guarantee that the fixed dependencies are safe to retain or that the selected content will convert.

After confirmation, choose `选择正文` for one writing region or `选择正文和填写位置` for several. With `用途` visible, the blue margin marks writable items, the lock identifies fixed material and teal marks examples. Select fixed text to allow a value to be filled. To fill a table cell, switch `定位` to `单元格` and click its origin. Check `新建文档效果` before saving. If a save fails, choose `返回草稿` to correct it without losing edits.

## 2. One work surface

Use the main document workbench in a distinct template mode. Give the page most of the width. Keep navigation and detailed settings collapsed until requested. The top bar identifies the template draft, save state and rendering engine. Keep undo, redo, preview and save within reach. Show an original comparison on demand when the reference is available.

| Selection | Primary actions in context |
| --- | --- |
| Text or an insertion point | Edit the text, insert content, define or reuse a field |
| One paragraph | Edit it, capture or apply a built-in style, inspect formatting |
| Paragraph range in the margin | Fix, mark as examples or return to ordinary content |
| Picture | Inspect placement, replace the picture or select its owning paragraph |
| Table, row or cell | Choose a reusable table style, allow filling, or define a repeating row |

Enable the actions valid for the selection. A short contextual toolbar handles common actions. A single properties panel shows details for the current object, including page and section settings when requested. The author can insert, change or remove text, paragraphs, pictures and tables in the draft. A focused editor can temporarily cover the selected content. Commit a local change as one undoable operation, then refresh the Word page. Cancel restores the previous selection and content.

### Focused content editing

On an authoring page, select a verified target to open its editor. A precise text hit selects the confirmed character range. For an uncertain space or insertion point, select the owning paragraph in the strip and place the caret explicitly. A cell needs its own verified origin. Select the entire table to remove it. A paragraph, picture or simple table can be inserted beside an existing unit, or as the first item in an empty master.

The editor holds input locally until confirmation. A confirmed operation becomes one undo step and requests a new Word print. Undo and redo also discard old page targets. Restore only a surviving identity with fresh evidence. A canceled operation, hover, or change of view does not modify the master.

### Paragraph selection in the margin

- Show a light interval alongside each logical paragraph, including blank paragraphs. A table occupies one interval. Within the page the author can still select individual cells. A picture follows its anchor paragraph when a range is fixed.
- Hovering an interval highlights the content immediately. Hovering the content identifies its interval. Show the current purpose on hover and persistent, subdued markers for assigned ranges. Hover and selection never change content, create history or call Word.
- Click to select one interval. Drag or use Shift-click to extend to an inclusive range, including across pages and in reverse. Highlight both endpoints and all included content before applying. Escape cancels. Undo restores the previous assignment and any affected exceptions together.
- A paragraph split by pagination has one identity and a visible fragment on each page. Selecting one fragment selects the paragraph. Expose the full scope when a selected anchor owns a floating object. Never split a table, field, section boundary or linked structure silently. Explain an unsafe selection and offer a valid adjustment for the author to confirm.

A range follows the document as it reflows. It has no fixed page number or screen coordinates. Authors can change or release a range by selecting it again. The first version needs no nested locks, arbitrary rectangles, start/end handles, block IDs or named body regions.

To keep directions fixed between a narrative and a series of entries, select the directions in the margin. Review the [affected content and linked fields](./IPC_AND_SIDECAR_RPC.md#reviewing-an-interior-fixed-range) before confirming. Leave writable content on both sides. The author can resize or release the selection and undo the change. Save a new master so existing documents keep their original rules. A new document lets the writer grow each side independently while the directions stay in order.

## 3. What a template contains

| Purpose | Authoring and complete proof | New document and writing |
| --- | --- | --- |
| Ordinary content (default) | Retain the text, objects and formatting. | Start with this content. The writer and Agent may edit it. |
| Fixed range | Retain the selected content, structure, spacing and anchored objects. The template author can revise it. | Protect it against editing, restyling, removal and movement. Allow normal Word reflow and declared exceptions. |
| Fillable value | Show the label and a representative value. Keep the surrounding runs or cell structure intact. | Start empty or with an explicitly chosen default. Change only the value. Bound occurrences update together. |
| Example only | Keep the full sample in its original context, including illustrations, table data and headings. | Omit the sample and its private assets. Preserve the reusable styles and a writable start when needed. |

Decide content purpose separately from style. Extracting a heading style leaves the source paragraph's purpose unchanged. Fixing a range keeps its explicitly allowed fields. Switching to examples removes conflicting live bindings only after showing what would change. Releasing a fixed range returns it to ordinary content. Make the result and any dependent changes reversible in one step.

**Fields.** Select the exact text, blank position or cell, then give it a human-readable label. OneDoc manages stable identities. Authors explicitly link existing values or create independent ones, even if the visible labels match. They can find all occurrences and remove a binding without deleting adjacent labels.

**Examples.** Implement the “virtual paragraphs” concept as authoring content with a separate lifetime. Authors can reuse selected source material, edit it or insert neutral examples for missing roles. Provide examples for headings, body paragraphs, a picture with caption and a table even after source details have been removed. Real Word layout needs full sample content in the proof. Keep that content isolated from writing data. Show which source samples and assets a saved master retains and allow removal or replacement before sharing it.

**Protection.** Apply the same validation to typing, paste, deletion, replacement, source edits, Agent edits and accepting a proposed diff. Reject a mixed operation that would cross a protected boundary atomically. Identify the affected range. Revalidate after intervening edits. Writers can fill permitted values and add allowed rows. Changing the rules requires opening the template for authoring.

A fixed cover and an appendix can surround a single writing area. A mandatory statement **between** two independently editable sections also needs stable write targets on both sides. Verify this case on real material and approve the necessary document, Agent and export contracts before enabling it. Section breaks and changes of page layout alone never create writing areas. Users always select what to protect.

## 4. Styles, tables and page layout

### Capture by example

Select a representative paragraph or object. Show its effective Word formatting, the proposed built-in destination and any differences or unsupported properties. The author explicitly chooses the role and confirms the scope. Use the existing role vocabulary for titles, heading levels, body, quotations, captions and table text. Preserve local exceptions, and distinguish changing one occurrence from updating the reusable style. A picture example supplies layout and caption treatment independently of its image bytes.

In the direct editor, use the margin to select a whole numbered heading. Review the compiled paragraph and, where necessary, select a single run to resolve a mixed value. Updating a template style changes the selected built-in role. Applying a style once changes only the selected paragraph or heading to body or heading level 1–4. The latter action may renumber later headings. A caption can take its reusable typography from an ordinary paragraph. Capture the placement from a standalone picture with explicit dimensions, then opt in on another picture from Studio or the writing editor. See [role capture](./STYLE_AND_OOXML.md#capturing-a-built-in-role) for restrictions.

### Page settings and linked contents

Open page settings from the editable print's properties. The whole-template controls own paper size, margins and default stories. Choose the starting content for a section or a page break. Leaving a setting inherited preserves the preceding value. Empty header text clears that default story. A section may change orientation, start type, first-page treatment or page numbering. A single-span v3 master with fixed edges or inline fields requires one continuous writing body and still supports page breaks. A [multi-body master](./STYLE_AND_OOXML.md#multi-body-masters-and-snapshots) can contain sections. A new section alone never creates a writing target.

Review numbering changes against the actual heading list. The author can extend automatic numbering to imported headings and decide how to handle existing textual prefixes. Review old contents rows next to current headings, choose the depth and title, then rebuild the links. Apply refreshes Word pages and records a single undo step. Cancelling preserves the current print. Compare a saved, unchanged master separately from a fresh import whose source margins replace a preset-derived contents width.

Keep page size, margins, section starts, headers, footers, page numbers and heading numbering available in context. Preserve inherited settings until edited. Build a live table of contents from the headings in the selected view, report stale or changed entries for review, and verify links and printed page numbers after reflow. A generated label is distinct from editable text.

### Two table jobs

| Author's intent | Authoring action | Writer or Agent action |
| --- | --- | --- |
| Fill an existing form | Keep the table, fix its structure and labels, select cells for short values or longer editable content. Mark a representative data row as repeatable when needed. | Fill allowed cells and add rows from the approved pattern. Preserve headers, fixed columns, merges, widths and footer rows outside that pattern. |
| Generate a new table | Select a whole example and save its table style. Review header, body, borders, widths, alignment and caption. Several styles can coexist. The source table can be example-only. | Choose a saved style and supply new headings, dimensions and data. Create a fresh editable table without copying the example's data. |

A form can also supply a reusable style. Capturing a style does not grant permission to change the form. For incompatible dimensions or a merge spanning a repeat boundary, explain the conflict before changing anything. An inserted row receives new identities and no previous writer's values. A reusable style must work with new data and supported changes in row and column counts.

In the editor, select the complete table from the page strip and choose `保存表格版式`. Review its first-row header, cell alignment, borders, widths and caption behavior. Give it a distinct name. Marking the original table as example-only leaves the saved layout available in new documents. Saving the layout alone keeps the original table in its current role.

In a new `.od` document, use `按版式建表` on the insert toolbar. Choose a style, enter an optional new caption and paste tab-separated rows, including a header and at least one data row. The preview explains incompatible column counts before insertion. Changing the input or layout rechecks the proposed dimensions. See [captured table styles](./STYLE_AND_OOXML.md#captured-table-styles) for the exact adaptation rules.

The writing Agent can propose a linked value, an allowed cell, additional rows and independent tables together. Identify duplicate labels by their position. Review the proposed values and tables in the canvas. Choose `全部接受` to apply the batch in one undo step or `全部拒绝` to keep the original document. If the file or template changed during review, dismiss the suggestion and ask for a fresh proposal.

## 5. What will Word actually print?

Use the same canvas for editing and preview. **Show marks** changes only the overlays. **Preview content** determines which content goes through the real export and rendering pipeline.

| View | Content and purpose |
| --- | --- |
| `编辑` | The editable draft with full examples, a paragraph strip and contextual controls. |
| `完整示例` | Word renders the draft with examples, representative fields and sample tables. Hide the editing overlays to inspect actual pages. |
| `新建文档效果` | Word renders exactly the starting content a writer will receive. Recompute numbering, contents and pagination after excluding examples. |

Each proof independently computes heading numbers, linked contents, section pagination and field results. The starting proof uses the new document path without opening a writing session. Neither proof carries a selection map. Switching views preserves the draft, history and zoom. If the current page disappears, Studio shows the last available page.

After selecting `选择段落和文字`, toggle `用途` for fixed and example ranges or `标记` for Word formatting. Each switch changes its overlay independently and keeps the current print. Show paragraph ends, empty paragraphs, spaces, tabs, manual line and page breaks, section boundaries and cell ends. Distinguish page-break-before formatting from a manual break. Automatic wraps and page changes have no inserted character. Derive nonprinting marks from structure. Use a margin indication when their precise position is unknown. No overlay appears in print or export.

The toolbar identifies the engine, the requested view and its status. A committed content or layout change requests new Word pages. Choose `重新排版` to refresh manually. While Word works, the last page of the same draft stays visible with its previous view clearly identified. It cannot target edits. Choose `取消排版` to stop or switch views immediately. After a failure or cancellation, `重试` uses the current draft. A missing Word installation, a substitute engine or an approximate preview cannot establish Word appearance. Only a verified Microsoft Word result for the current request shows `最新`.

### Interaction on a long document

Pair each rendered page with a mapping from its visible elements to the same document revision. Combine logical ranges with actual rendered glyphs and object geometry. Screen pixels, repeated strings and raw Word insertion coordinates alone cannot establish identity. Reject uncertain hits near borders or overlapping elements. Offer a larger valid target or a retry instead of guessing.

Load visible pages first. Prepare nearby pages on demand and bound the cache. Scrolling, hovering and dragging within prepared pages use local geometry. Ignore obsolete replies after edits, zoom changes, view switches and cancellation. Remap affected pages and downstream pagination before restoring an editable target. Keep typing responsive without starting a full Word export per keystroke.

## 6. Delivery and acceptance

Save an independent, validated template. Reopen, revise and use it in a clean workspace without the original DOCX. The writing document includes only the data and assets needed for writing and output. Its embedded template, history, recovery, search, word count, outline, Agent context and tool responses must exclude example-only material. Show the writing Agent available styles, permitted targets and structured operations. Review proposed changes through the usual document diff. A source sample or an old revision must never become a write target by accident.

Evaluate these outcomes independently.

1. **Usability.** Complete the course-paper flow through desktop controls. Also save a simple unmarked template. No hand-authored markup, internal identifiers, coordinate entry or copying formatting values from Word.
2. **Selection and latency.** Test text, empty and split paragraphs, cells, graphics and formatting marks against independent targets at several zoom levels. Count correct, wrong and unresolved hits separately. A wrong accepted target fails. Track coverage so refusing everything cannot pass. Report cold display, first selectable page, warm interaction, scrolling and post-edit refresh separately on a long document.
3. **Writing.** Exercise allowed and forbidden human and Agent operations, repeated fields, both table jobs, sample isolation and a real change in pagination. Confirm the source and master remain intact.
4. **Fidelity.** Recreate the six agreed DOCX cases through the desktop flow. Compare independently exported documents with matching content against stable, twice-rendered originals under the [Word comparison procedure](../guides/DEVELOPMENT_AND_TESTING.md#15-local-word-comparisons). Require identical page geometry and zero changed pixels on every page. Test different content and detached reuse separately.
5. **Hybrid authoring.** Test both fixing a selection and opening only selected writing material. Verify the native structures, assets, section links, numbering and permissions after reflow and recovery without the original. Measure real edits on the long document and the contrasting layout. Record every safety refusal separately. A read-only reference, an unsupported active object or an unchanged source replay cannot satisfy the detached comparison.

The first version defers custom style categories, template-specific writing instructions for the Agent, a separate trial-fill workflow, fine-grained permission editors and continuous live Word editing. Existing [file safety](./OD_FORMAT_AND_ODXML.md), [Agent contracts](./AGENT_TOOLS_AND_LINTER.md) and [desktop acceptance](../guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev) remain in force.

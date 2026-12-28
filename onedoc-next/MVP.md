# OneDoc Next MVP requirements

## 1. Product goal

A writer defines a format once and reuses it for every report. They can start with a prompt, paste an existing draft or write by hand. OneDoc produces an editable Word document whose headings, paragraphs, tables and captions follow the selected style template. The writer can change the format without asking the model to rewrite a sentence.

The first release serves Chinese-language technical and academic writers on Windows with desktop Microsoft Word. It covers the **body of a document**, including an optional title. A user can submit that body as a standalone DOCX or copy a passage into an existing Word file.

**Decisive demonstration.** Use the same research summary for a technical report and a work brief. Switch templates, preview both results and open both exports in Word. The wording, heading levels, table values, image and caption text must match. Typography, numbering and page layout must follow each template. Switching back must restore the first format without an AI request.

## 2. User journeys

| Entry | User action | Successful outcome |
| --- | --- | --- |
| Style templates | Start with a preset, change a few roles against a standard sample and save under a new name. | Reopen the template and see the same settings, confirmation progress and preview. |
| My documents | Create a document, select a template and paste Markdown or plain text. Correct the outline, add an image and edit a table. | Save, close and reopen with all content and formatting intact, even without AI access. |
| AI assistant | Supply a brief and source text. Request a section with headings and a comparison table, then revise one paragraph. | Review changes, accept only the intended edit and retain the rest of the draft. |
| Word delivery | Refresh the preview, export a DOCX and copy selected blocks into another Word document. | Edit the exported content in Word and reuse the selected passage without retyping or manual renumbering. |

The desktop app has three entry points. **My documents** opens the writing workspace. **Style templates** opens the template editor. **Settings** holds model connection settings and application preferences. A local document and a built-in template are enough to begin.

## 3. Content and style

**Document** holds an ordered sequence of content with semantic roles. Support a document title, three heading levels, paragraphs, simple lists, rectangular tables with a header row, and local images. A caption belongs to its table or image. Keep source images available after save and reopen. Generated labels and numbering stay separate from authored text.

**Style template** holds the appearance of those roles, numbering rules and page settings. Manual edits, pasted content and AI proposals use the same roles. Applying a different template changes formatting and calculated labels while preserving authored content, order, hierarchy and assets. Changing the library copy must not silently restyle saved documents. The writer explicitly reapplies a revised template.

### Eight style groups

| Group | Controls in the first release |
| --- | --- |
| Document title | Chinese and Latin fonts, size, bold and alignment |
| Heading 1 | Title controls plus indentation, space before and space after |
| Heading 2 | Same controls, independently configurable |
| Heading 3 | Same controls, independently configurable |
| Body | Chinese and Latin fonts, size, alignment, line spacing, first-line indent and paragraph spacing |
| Table | Separate header and data-cell fonts, sizes, bold and alignment, with a simple border choice |
| Figure caption | Font, size and alignment, below its image |
| Table caption | Independent font, size and alignment, above its table |

**Numbering.** Offer unnumbered, decimal outline and Chinese outline choices for headings. Recompute visible numbers after moves, insertions and changes of level. Support separate automatic figure and table sequences, each starting at one, and an option to suppress the labels. A list uses the body style with list indentation. The author should never have to type numbering into a heading.

**Page setup.** Provide paper size and four margins for one continuous document. Start with A4. Validate values before preview and save. Identify unavailable fonts so the author can resolve substitutions before delivery.

## 4. Template editor

Show a collapsible list of the eight groups beside a Word preview. Keep numbering and page setup separate from the group count. Use a built-in sample containing every role, a list, two figures and two tables. Its content is for inspection only. A new document starts empty.

1. Start from a preset or a saved custom template. Offer at least two visibly distinct presets, such as `研究报告` and `工作简报`. These are examples, with no claim of institutional compliance.
2. Show each group's current format summary while collapsed. Expand one group to edit its values, restore defaults or confirm the existing values.
3. Track **Pending**, **Confirmed** and **Unused** per group. Count confirmed groups among applicable groups. If all are unused, show that no groups require review. Editing a confirmed group returns it to pending until confirmed. Unused groups retain a valid default if their content appears.
4. Mark a preview stale on change. An explicit refresh is sufficient. Show whether rendering is in progress or failed. A previous result must never appear to represent newer settings.
5. Save, reopen and update named templates. Allow saving valid defaults with pending groups. Editing a built-in preset creates a user copy. Prevent accidental replacement of a different template with the same name.

## 5. Writing and AI

### Editing without AI

Show a navigable outline, the body editor and an optional assistant panel. Allow the writer to insert, update, reorder and remove supported blocks, change a paragraph's role, undo and redo. Recompute the outline and numbering from the current content. Preserve work on failed saves and warn before discarding unsaved edits.

Plain text paste preserves paragraph order and line breaks. Recognize a small Markdown subset covering headings through level three, paragraphs, simple lists and pipe tables. Preserve unsupported material as visible text or flag it for correction. Do not silently discard content or fetch remote images. A writer can correct a misclassified heading without asking AI.

### AI generation and revision

Support one configurable model connection. Let the writer supply instructions and text, then request a draft, a continuation or a revision of a selected passage. Show what content the request will use. Keep credentials and unrelated documents out of prompts, saved document files and logs.

The model proposes content and roles. OneDoc validates the structure, restricts changes to the requested scope and applies the active template. The model cannot override typography, inject executable markup, change the template or edit files directly. Images come from the writer's chosen assets.

Show a proposed insertion or replacement before applying it. Acceptance is one undoable edit. Rejection, cancellation, a failed request, an invalid response or an edit that has gone stale must leave the current draft intact. A changed target requires a fresh review. Manual editing, template changes and export remain available without a model.

## 6. Word delivery

- **Preview.** Use the same content revision, style settings and numbering as the DOCX export. Render the result with Word. Make stale or failed previews explicit and keep the draft editable.
- **Export.** Produce a standalone `.docx` with editable paragraphs, heading levels, native tables, embedded images and captions. Open it in Word without a repair prompt. Require confirmation before replacing a file. Report failures without truncating an existing export.
- **Formatted copy.** Copy a selection of complete blocks. The minimum Word paste case includes a numbered heading, body paragraphs and a simple table. With Word's Keep Source Formatting option, preserve text, visible numbering, typography, indentation and table structure without duplicating labels. Test in a destination with conflicting styles. Explain destination-controlled changes and point to DOCX export for unsupported selections. Never silently omit part of a selection.

## 7. Release acceptance

Use one small, distributable example about water quality monitoring and two contrasting templates. For example, use a centered bold title, decimal headings and indented body text in the report. Choose a left-aligned title, Chinese outline and different paragraph spacing in the brief. Include three heading levels, mixed Chinese and Latin text, a list, two captioned figures and two captioned tables. Include enough text to check pagination. No private Word original is required.

| ID | Exercise | Pass condition |
| --- | --- | --- |
| A1 | Install, build and run from the new directory alone. Also run both desktop versions side by side. | Each starts independently. Ports, application identity, user data, template library and recovery data remain separate. Existing files are untouched. |
| A2 | Render the example with both templates, then return to the first. | Word shows the chosen formatting and numbering, including distinct captions. Authored content is identical. The first result is reproducible. |
| A3 | Edit defaults, mark an unused group, refresh and reopen a saved template. | Settings and progress survive restart. Presets stay intact. No sample content appears in a new document. |
| A4 | With AI off, paste both input formats, fix a heading level, edit a table, insert an image and switch templates. Save, change the library template and reopen the document. | Outline, numbers, text, assets and the saved format survive. Explicitly reapplying the changed template updates the format and preserves the content. |
| A5 | Generate headings at two requested levels, paragraphs and a table. Revise one paragraph. Exercise rejection, stale edits, malformed responses and connection loss. | Only reviewed changes apply. Undo restores the original. Other passages and template settings stay unchanged. Both templates can format the result without another model call or duplicate numbering. |
| A6 | Compare both exports of the reviewed draft with their Word previews. Copy a passage starting at the second numbered heading, including text and a table, into a document with its own numbering and matching style names. | Check page breaks, fonts, spacing, numbering, tables, figures and captions in the exports. With Keep Source Formatting, the pasted blocks remain editable and retain their visible numbers and format. Existing destination content retains its formatting. |

Verify content and role order independently of visual inspection. Use the same Word installation and fonts for preview and export comparisons. Test actual Word paste and editing in addition to inspecting generated files.

## 8. Boundaries

OneDoc Next lives under `onedoc-next/` in the same repository. It may reuse selected, tested algorithms from the existing application. Its build and runtime must work without the old source tree, installed dependencies, model process or generated artifacts. Keep independent launch, build and verification instructions. Migration or removal of the existing application is a separate future decision.

Defer arbitrary DOCX intake, round-trip preservation of Word originals, region marking, form fields, multiple writable regions, PDF hit testing, repeating or merged table design, custom style roles, complex sections, headers, footers, tracked changes, Word add-ins, cloud libraries, collaboration and dedicated long-document optimization. Opening every legacy document or template is outside the MVP. Never overwrite an unsupported file.

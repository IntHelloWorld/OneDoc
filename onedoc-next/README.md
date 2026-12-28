# OneDoc Next

OneDoc Next is an independent Tauri application for Windows. Start with an empty draft, paste existing text or inspect a synthetic water monitoring brief. Select a heading in the outline to jump to its content. Create and review custom templates beside the same Word example. Switch between the two presets to compare their Word layouts without changing the text. Settings shows the three local storage directories. See the [product requirements](./MVP.md) for the scope and acceptance cases.

## Run a standalone copy

Install Node.js 22.19 or newer (24 recommended), npm, Rust 1.92 or newer with rustfmt and Clippy, MSVC Build Tools with the Windows SDK, and WebView2. Use Windows PowerShell or PowerShell 7. Start in a fresh directory containing this project's source, resources, tests and lockfiles. Exclude `node_modules`, `dist`, `src-tauri/target` and `src-tauri/gen` from the copy. Choose a location without parent npm dependencies and clear inherited module search paths or Cargo target overrides.

```powershell
npm ci
npm run verify
npm run desktop:build
npm run tauri dev
```

- `verify` type-checks the frontend and tests, builds with Vite, runs Vitest and the locked Rust tests, and checks rustfmt and Clippy with warnings denied. Run this gate inside this directory even when repository checks pass.
- `desktop:build` produces `src-tauri/target/release/onedoc-next.exe` without an installer. It builds its frontend from this directory.
- `tauri dev` uses the local desktop bridge. The development server binds to `http://localhost:1520` with strict port selection. The application can run alongside OneDoc on port 1420. Launch each from its own directory.
- Check the empty sheet, open `查看示例`, navigate its outline and inspect `样式模板`. Return to the draft and verify that no example text was inserted. Open `设置` to compare the local paths with those of the other app.

## Runtime boundary

The bundle identifier is `com.onedoc.next`. Tauri uses the corresponding application data root, normally `%APPDATA%\com.onedoc.next` on Windows, with `documents`, `templates` and `recovery` subdirectories. The WebView profile also uses this distinct app identity. Workspace initialization creates these directories without importing old data or launching a model process. The app then reads the local template library and validates saved documents to populate the lists.

The async [open_workspace](./src-tauri/src/workspace.rs) command accepts no parameters. A blocking worker decodes the embedded [preset](./resources/report.json) and [example](./resources/water.json), validates separate snapshots and prepares the storage paths. The [desktop bridge](./src/desktop.ts) checks the reply `{ paths, document, sample }` before displaying it. A startup error is visible and retryable. Only the sample contains example blocks.

## Local style library

Open `样式模板` and select a preset or your own saved template. Expand a group to edit, restore the original preset values or confirm its current settings. `标为未使用` excludes a group from the count and keeps its format available if the role occurs. Editing a confirmed or unused group returns it to pending. Numbering and page setup have no review state. A validation warning blocks preview and save until the affected group is valid.

Choose `保存副本` for a preset. For a custom template, `另存为` creates another copy and `保存更改` updates the same entry, including its name. The editor keeps unsaved settings while you navigate. Switching away from a modified template, reloading the library or closing the app requires a decision before discarding changes. Library updates leave the document snapshot untouched. Select the revised entry explicitly to apply it.

The [template commands](./src-tauri/src/templates/mod.rs) run on blocking workers. `list_templates()` returns `{ entries, issues }`. Each entry contains a checked custom template and a lowercase SHA-256 revision of its file bytes. The list is sorted by lowercase name and ID. Issues identify corrupt, unsupported, mismatched or inaccessible files without hiding valid entries.

`save_template({ templateJson, expectedRevision? })` returns the saved `{ template, revision }`. A new copy uses an ID consisting of `tpl_` and 32 lowercase hexadecimal digits. Omit the revision to create without replacing. Supply the last loaded revision to update that exact ID. Built-in names are reserved and custom names must be unique under Unicode lowercase comparison. The complete snapshot includes review progress and can have pending or unused groups.

The app derives `templates/<id>.odnt` internally and limits a library template to 128 KiB. A [local write lock](./src-tauri/src/storage.rs) serializes competing app writers. Windows directory handles guard against redirection and the app rejects links and reparse points. A save syncs a temporary file in the same directory, rechecks the destination before an update and publishes by atomic rename. An inaccessible file that prevents a complete name check blocks a save until it can be read again.

## Writing offline

Open `我的文档` to return to the working draft. Enter a name in the top left of the editor. `开始写作` starts a paragraph. Use the toolbar to insert after the active block or `添加段落` at the bottom to append. Text blocks have role selectors. The arrows move blocks and the trash button removes them. Clicking an outline heading focuses the corresponding text. Click one block number and then another to select a contiguous passage.

Enter splits a paragraph or list item. Shift+Enter inserts a line break. Table controls append rows and columns or remove the indicated row or column. The first row remains a header. Use `图片` to choose a local PNG or JPEG. `替换图片` keeps the caption. The editor shows document structure. Choose `Word 预览` for final layout.

Use `粘贴` to choose plain text or Markdown, inspect the detected roles and insert them together. A paste outside a text field opens this dialog. A paste into a text field inserts literal text there. Plain text preserves each line as a paragraph including blank and final lines. Markdown accepts headings through level three, bullet and decimal lists and rectangular pipe tables. A table needs a header, a divider with three or more dashes per cell and a data row. One marker separator and one padding space beside a pipe are syntax. Ordered lists restart at one. Unsupported syntax such as code fences, nested lists, malformed tables or image links remains visible. No link is fetched. More than 10,000 lines stay in one multiline paragraph with a warning.

Ctrl+S saves locally. `另存为` creates another document. Ctrl+Z and Ctrl+Y undo and redo up to 80 edits. Consecutive typing in one field coalesces for 800 ms. Applying a template is one edit. Viewing a sample, template settings or application settings keeps the working draft. A failed save keeps the draft and its history. Opening another document, starting a new one or closing the window prompts before discarding changes. Undo history is session-local.

## Saved documents and local images

The [document commands](./src-tauri/src/documents/mod.rs) use the same [guarded storage](./src-tauri/src/storage.rs) as the template library. `list_documents()` returns `{ entries, issues }` sorted by lowercase name and ID. Each entry contains only `{ id, name, revision }`. A scan validates one document at a time, releases each decoded image after checking it and reports damaged, incompatible or inaccessible files separately.

`open_document({ id })` reads one complete `{ document, revision }` from `documents/<id>.odn`. A stored document ID consists of `doc_` and 32 lowercase hexadecimal digits. The file owns every image and a complete template snapshot. Reopening never looks up the source image or the current library template. Reapply a revised template explicitly to change a saved document’s format.

`save_document({ documentJson, expectedRevision? })` returns `{ id, name, revision }`. Omit the revision to create a new ID without replacing a file. To update, supply the lowercase SHA-256 digest returned by the last open or save. A changed, missing or unreadable destination blocks the update. Document names must be unique under Unicode lowercase comparison. For both documents and templates, a Windows sharing, lock or access denial during replacement allows three brief retries under the same library lock. Each retry checks the original revision again. A changed, unreadable or persistently locked destination fails the save. The app checks the body and template, syncs a staging file beside the destination and publishes atomically under the document library lock.

`validate_image({ mime, data })` takes `image/png` or `image/jpeg` and standard base64 bytes from the selected local file. It decodes the pixels before insertion and returns `{ width, height }`. The same image checks run during save, reopen and DOCX creation. The commands accept no file paths.

## Word preview

The [report](./resources/report.json) uses a centered title, decimal headings, a two-character first-line indent and 25 mm margins. The [brief](./resources/brief.json) uses a left-aligned title, a Chinese outline, flush body text and wider text area. Neither preset claims institutional compliance. The synthetic sample includes three heading levels, a list, two charts and two tables.

Choose `水质监测简报`, then `Word 预览`. The first visit starts a render. Switch templates and choose `刷新预览` to repaginate. Use the arrows below the page to navigate, `整页` to check a complete page and `100%` to inspect its type at 96 CSS pixels per inch. The [viewer](./src/WordPreview.tsx) labels the last successful result while the source has changes or the latest refresh is pending or failed. Changing the source invalidates in-flight work. `正文结构` returns to the semantic view.

The [render_word](./src-tauri/src/render/mod.rs) command accepts one `documentJson` string containing a complete version 1 snapshot. A blocking worker validates the input, [builds one editable DOCX](./src-tauri/src/docx/mod.rs) and gives those exact bytes to Microsoft Word for PDF pagination. The reply includes the base64 `docx` and `pdf` pair plus `missingFonts`, the requested families absent from Word's font list. Common localized and English names for the same family are matched. The warning indicates possible substitution. It cannot identify the font Word chose for each glyph.

Headings use native outline levels. Calculated heading, list and caption labels occupy separate editable runs in the DOCX. They are recalculated by OneDoc when the body changes. Figure and table counters advance independently, including objects without authored captions. A table caption precedes the grid and a figure caption follows its inline picture. The package embeds its images and has no external relationships.

Desktop Word and Windows PowerShell 5.1 are required for live pagination. The bundled [STA worker](./src-tauri/src/render/word.ps1) opens only the app's private temporary DOCX, read-only, with macros disabled and no recent-file entry. Requests are serialized within the app. The worker verifies a new hidden Word process, checks ownership before quitting and leaves global Word options unchanged. Its 45-second watchdog holds the verified process handle. The app limits the worker to 75 seconds and removes the temporary job directory on completion or failure. Unavailable Word errors start with `[WORD_UNAVAILABLE]`. Automated tests use a controlled print callback. Live verification must compare the returned pair on the same Word installation.

## Native version 1

The [TypeScript schemas](./src/model.ts) and native [document](./src-tauri/src/document.rs), [template](./src-tauri/src/template.rs) and [validation](./src-tauri/src/validation.rs) modules define the wire contract. Use UTF-8 JSON. Decode native bytes with `validation::decode`, then validate the complete typed value before use. Reject other formats and versions, unexpected fields, duplicate members, positional records, nulls and invalid content. Keep unsupported files untouched.

| Kind | Extension | Format | Contents |
| --- | --- | --- | --- |
| Document | `.odn` | `onedoc-next.document` | `version: 1`, ID, name, ordered blocks and a complete template snapshot |
| Style template | `.odnt` | `onedoc-next.template` | `version: 1`, ID, name, base preset, eight groups, review states, numbering and page setup |

The caption lives on the image or table. An empty string means no authored caption text. The first table row is the header. Images carry their own base64-encoded bytes and MIME type. Never persist paths, external links or generated numbers in place of this content. Restyling replaces the snapshot independently of the blocks. A template contains no sample content or media.

- Use 1–64 ASCII letters, digits, underscores or hyphens for IDs. Block IDs are unique within a document. Names including font families contain 1–80 Unicode scalar values, without control characters or surrounding whitespace.
- A document allows one optional title, three heading levels and up to 10,000 blocks. Lists contain 1–1,000 items. Rectangular tables contain 2–1,000 rows and 1–63 columns. The combined count of blocks, list items and table cells cannot exceed 100,000.
- Limit UTF-8 text and encoded image data together to 32 MiB, with an 80 MiB JSON input ceiling. Each still PNG or JPEG is limited to 8 MiB of binary data and 16,777,216 pixels. Rust checks the image type, dimensions and pixel decoding.
- Fonts use 5–72 pt in half-point steps. Heading indentation is 0–72 pt. Paragraph spacing is 0–144 pt per side. Body first-line indentation uses 0–8 characters and line spacing uses a multiplier of 1–3. A4 and Letter accept whole millimeter margins from 0 to 100, leaving at least 50 mm per axis for content.

# OneDoc Next

OneDoc Next is an independent Tauri application for Windows. Start with an empty draft, paste existing text or inspect a synthetic water monitoring brief. Select a heading in the outline to jump to its content. Create and review custom templates beside the same Word example. Switch between the two presets to compare their Word layouts without changing the text. Settings shows local storage locations and the optional model connection. See the [product requirements](./MVP.md) for the scope and acceptance cases.

## Run a standalone copy

Install Node.js 22.19 or newer (24 recommended), npm, Rust 1.92 or newer with rustfmt and Clippy, MSVC Build Tools with the Windows SDK, and WebView2. Use Windows PowerShell or PowerShell 7. Start in a fresh directory containing this project's source, resources, tests and lockfiles. Exclude `node_modules`, `dist`, `src-tauri/target` and `src-tauri/gen` from the copy. Choose a location without parent npm dependencies and clear inherited module search paths or Cargo target overrides.

```powershell
npm ci
npm --prefix agent-sidecar ci
npm run verify
npm run desktop:build
npm run tauri dev
```

- `verify` builds and type-checks the Next Pi sidecar, type-checks the frontend and tests, builds with Vite, runs the sidecar tests and RPC smoke, Vitest and the locked Rust tests, and checks rustfmt and Clippy with warnings denied. Run this gate inside this directory even when repository checks pass. The tests use local doubles. Run them without provider credentials.
- `desktop:build` produces `src-tauri/target/release/onedoc-next.exe` without an installer. Copy that executable and its adjacent `agent-sidecar/` directory together. The [staging script](./scripts/stage-agent.mjs) uses the package cache populated by the second install to deploy the compiled modules, manifests and pinned production dependencies offline. Use the default Cargo target directory. No original OneDoc installation is required.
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

## Pi Agent connection

The optional [Pi Agent](./WRITING_AGENT.md) uses a separate connection. Install a trusted Node.js 22.19 or newer on the Windows executable search path. In a trusted launcher, supply the following environment to the **app** at startup. Keep credentials out of build tools, project files and command arguments.

| Variable | Value |
| --- | --- |
| `ONEDOC_NEXT_PI_BASE_URL` | The exact approved HTTPS base, for example `https://provider.example/v1`. Use a canonical lowercase DNS host and an explicit path without a final slash, user information, escaping, query or fragment. |
| `ONEDOC_NEXT_PI_MODEL` | `deepseek-v4.1-flash` |
| `OPENAI_API_KEY` | A credential for that exact service and model. An unrelated default provider key must never be used. |

For example, if the trusted launcher has already set the correct credential, set the other two variables there and run the executable. Replace the example address with the approved base before launch.

```powershell
$env:ONEDOC_NEXT_PI_BASE_URL = 'https://provider.example/v1'
$env:ONEDOC_NEXT_PI_MODEL = 'deepseek-v4.1-flash'
& '.\src-tauri\target\release\onedoc-next.exe'
```

In `设置`, choose `读取本机配置` to display the local model and destination without a network request. Confirm both before choosing `测试连接`. This sends fixed synthetic messages asking for `OK` with no tools or document data. `取消测试` or leaving settings during a test cancels it. `断开连接` stops the process. Rebind outside the application and restart to change the profile. If Node, the sidecar or the binding is unavailable, manual editing, Word delivery and the three existing assistant actions remain available.

The [supervisor](./src-tauri/src/pi_sidecar/mod.rs) captures and clears the binding before creating the WebView. It resolves `agent-sidecar/dist/server.js` under this project in development or beside the executable in release builds. The [sidecar](./agent-sidecar/src/server.ts) has private pipes, an allowlisted environment, an empty credential store and package-local imports. Its adapter appends only `/chat/completions`, rejects redirects and disables retries. It checks stream framing, model identity when supplied, credential echoes and the final stop reason. The [stream validator](./agent-sidecar/src/response.ts) strips validated encrypted reasoning metadata before Pi can retain or replay it. Connection tests allow 45 seconds, a 64 KiB serialized request and a 1 MiB response. Failures expose fixed codes.

The [session](./src/agent/session.ts) uses `pi_profile({})`, `pi_start({})`, `pi_send({ instanceId, command })` and `pi_stop({ instanceId })`. Only the first two return the destination and model. The start reply also names the process instance. The [protocol](./agent-sidecar/src/protocol.ts) limits each UTF-8 JSONL payload to 512 KiB. Configuration, check and abort acknowledgements on `next-pi-event` must match the instance, request, command, revision and applicable run ID. Only a validated `agent_end` can complete a run. `next-pi-exit` invalidates the connection.

## Read a scoped draft with Pi

After a successful connection check, return to an editable draft and choose `Agent` in the toolbar. `仅选区` starts with no permission when nothing is selected. Click the first and last block numbers for a contiguous selection of at most 80 blocks. Choose `当前文档` explicitly to authorize the full draft. Both options exclude images and captions belonging to images. Expand `查看可读内容` to inspect the eligible text, headings, list items and table rows. The panel shows original positions locally. The provider sees positions within the eligible scope only.

Enter a question and optional reference material of up to 8 KiB each. `发送提问` starts a fresh Pi transcript. The initial user message contains the question, material and scope choice. The model can request the authorized content through the following [tools](./agent-sidecar/src/tools.ts). The [host](./src/agent/host.ts) independently validates each request and services it against a private snapshot. It assigns short handles starting at `b1`. It never returns stored block IDs, a file name, template, generated label or image.

| Tool | Disclosure |
| --- | --- |
| `get_outline` | Eligible title and headings in order, including levels and local handles. |
| `search` | Literal matches with a short excerpt, handle and one-based UTF-16 offset in the field. Item numbers and table coordinates start at one. |
| `read_blocks` | Authored fields with revision references such as `b1@1`. Read at most 80 blocks at a time, 20 by default. A row window addresses one table. Row 1 is the header. |

Each page fits 12 KiB. Table pages split between rows. Continue with the single-use cursor returned by that tool and repeat the same query for search. Reduce scope when a single item or the accumulated conversation cannot fit. The host rejects duplicate calls, extra properties and coerced arguments. The [bridge](./agent-sidecar/src/bridge.ts) checks the original streamed arguments before Pi parses or schedules calls and checks the allowed result fields before sending them back to the model.

The panel lists tool names and the corresponding local positions during execution. It reveals exact result details only after a successful run. `停止` cancels pending work. It cannot recall already disclosed data. Switching mode, leaving the editing screen, changing the document, selection or authorization, disconnecting or losing the process invalidates pending work. A read-only answer changes neither the draft nor its history. The next question receives a new scope decision and no previous conversation. Switching documents or disconnecting clears the displayed conversation. Check the answer against the original text.

One run allows 8 model turns, 16 sequential host calls, 180 seconds in total and 60 seconds per host call within that deadline. One tool argument or result is limited to 128 KiB, one serialized provider request to 64 KiB, one response to 1 MiB and a displayed answer to 32 KiB. Each model call requests at most 2,048 output tokens. A `prompt` acknowledgement confirms delivery. A `tool_request` and its `tool_result` carry the same fresh call ID, name, run, instance and revision. `turn_end` advances progress only. Completion requires a matching successful terminal, an error-free history and no unfinished calls. The displayed token counts are aggregate provider usage when supplied.

## Stage and review Pi changes

The panel starts in `只读问答`. Choose `文末新增` to generate from the instruction and optional material alone, including in an empty draft. The model can see only what it inserts in this run. Choose `修改正文` to work on a selection, or explicitly choose `当前文档` for this request. Inspect the eligible blocks and destination before choosing `生成提案`. Photos, illustrations and their captions always stay local.

The native relay, sidecar and [document host](./src/agent/host.ts) restrict tools to the active permission. The two read permissions expose only the three reading tools. Each writing permission exposes all seven tools. The additional four operate only on the authorized draft.

| Tool | Contract |
| --- | --- |
| `insert_blocks` | Add 1–80 plain semantic blocks after `start`, `end` or an eligible handle. Append mode allows only `end`. Only the host assigns identities. A new title must be first and unique. |
| `edit_text` | Replace one nonempty literal exactly once within a paragraph, title, heading, table caption or one list item by index. Supply the current reference and explicit replacement. A literal edit preserves the role and structure. |
| `edit_table` | Use the current table reference and one of `set_cells`, `insert_row`, `delete_row`, `insert_column` or `delete_column`. The reply includes the new reference, operation and affected coordinates. |
| `delete_blocks` | Supply 1–80 unique, fully read references in document order. They must be consecutive in the actual document. Neither a skipped block nor an image may lie between them. Removed handles are retired. |

A [private draft](./src/agent/draft.ts) holds changes in memory. The model must receive a read result in an earlier turn before requesting an edit, even for a new block. A change expires the old reference and all page cursors. After a scalar edit the next turn can use the returned reference for previously observed fields. Independent edits to different observed blocks may share a turn. A malformed call, failure, cancellation, missing acknowledgement or incomplete response discards the batch. The model's final text cannot authorize or implement a change.

[Table edits](./src/agent/table.ts) use one-based coordinates. Group distinct cell changes in one `set_cells` call against a single revision. Every target row must have been returned by `read_blocks`. The host checks each old string before staging any change. For example, ask to update the Payment count to 43 of 50, recalculate its rate and revise the conclusion. Check that only the intended row and conclusion change, even if another row also shows 40 of 50.

Pi is instructed to read the full table before a structural change. The host requires the header and target row for a row operation, or the header and last row for append. A column operation or removal of an entire table requires every row. Page through larger tables. Insert before a coordinate or append at the current size plus one. Supply one string per column for a row, or one string per row including the header for a column. Keep at least one data row and one column. Never delete or insert above the header. Read the table again after changing its shape.

The [review](./src/agent/ReviewPanel.tsx) compares the initial and final documents by block ID. It shows unchanged gaps, additions, previous and proposed text and recomputed labels. Check the exact old and new cells, entire affected rows or columns and removed blocks with their remaining neighbors. Expand `对照完整表格` to see both tables. Use the location selector or arrows to inspect each change. Check facts yourself. `全部放弃` dismisses the proposal. `全部应用` checks the document, history, selection, permission and live connection again, then publishes the entire document in one undoable step. Editing and undoing, changing the selection, template, document or connection, or leaving the editor invalidates an open proposal. Saving uses only the accepted document. Word preview, export and formatted copy never consume the staged draft.

## Reviewed writing with a model

The assistant starts disabled. In `设置`, enter the API base URL, model ID and an optional bearer key for a trusted OpenAI-compatible Chat Completions service with JSON mode. Select `启用并返回文档`. Enablement checks the settings locally. The first explicit generation contacts the service. To switch providers, disable the active one first. All connection settings are session-only. The application stores no prompts, responses or credentials in its libraries or logs. Only accepted blocks become document content. Use a trusted provider and review its retention policy before sharing text.

Open `AI 助手` in an editable document. Supply an instruction and optional source material. Expand `查看发送内容` to check the user message and the structural instructions. The user message includes the selected writing mode. No template, sample, image, filename, block ID or other document is read into a prompt.

- `起草` sends the instruction and supplied material. The proposal appends to the document.
- `续写` also sends the selected complete blocks, or the final block if nothing is selected. New blocks follow that passage.
- `改写选区` requires a contiguous selection. Click the first and last block numbers. Review each original beside the proposed replacement. Each block keeps its ID, role, heading level, list type and item count or table dimensions. Choose a range without images for continuation or revision.

`生成提案` requests a single JSON object with a `blocks` array. The [validator](./src/assistant/proposals.ts) accepts 1–80 blocks in at most 128 KiB of UTF-8 JSON. It checks the document role shapes without IDs and rejects extra properties, duplicate keys, markup, control characters, generated prefixes and images. Use strings for table cells. The [request builder](./src/assistant/request.ts) checks the combined document before review. Check all facts and figures yourself. Accepting inserts or replaces the displayed range in one undoable edit. Dismissing a proposal keeps the draft. An edit, a changed selection, switching documents, disabling the provider or undoing a change invalidates the corresponding review. Cancellation stops the local request and discards late output. It cannot recall data already received by the service.

The [native commands](./src-tauri/src/provider/mod.rs) accept `model_complete({ request: { requestId, endpoint, model, apiKey?, system, user } })` and `cancel_model({ requestId })`. Use a fresh lowercase hyphenated UUID and omit an absent key. The endpoint must use HTTPS except for the literal loopback hosts `127.0.0.1`, `localhost` and `[::1]`. Supply the base path, such as `http://127.0.0.1:8080/v1`, without user information, query parameters or a fragment. The app appends `/chat/completions`.

One request runs at a time with a 90-second timeout. A private Windows PowerShell 5.1 worker reads request data through stdin and uses .NET HttpClient with TLS 1.2 for HTTPS. It disables redirects, proxies, cookies and automatic credentials. The optional token goes in the Authorization header. The service receives the model ID, one system message (up to 32 KiB), one user message (up to 512 KiB), `stream: false`, temperature 0.15 and the `json_object` response format. The response must fit 1 MiB and contain a single completed assistant choice with a JSON object in its content string. The app rejects tool calls, incomplete responses and detected credential echoes. The UI translates fixed error codes locally. Automated tests use loopback fixtures and require no configured model.

## Word preview

The [report](./resources/report.json) uses a centered title, decimal headings, a two-character first-line indent and 25 mm margins. The [brief](./resources/brief.json) uses a left-aligned title, a Chinese outline, flush body text and wider text area. Neither preset claims institutional compliance. The synthetic sample includes three heading levels, a list, two charts and two tables.

Choose `水质监测简报`, then `Word 预览`. The first visit starts a render. Switch templates and choose `刷新预览` to repaginate. Use the arrows below the page to navigate, `整页` to check a complete page and `100%` to inspect its type at 96 CSS pixels per inch. The [viewer](./src/WordPreview.tsx) labels the last successful result while the source has changes or the latest refresh is pending or failed. Changing the source invalidates in-flight work. `正文结构` returns to the semantic view.

The [render_word](./src-tauri/src/render/mod.rs) command accepts one `documentJson` string containing a complete version 1 snapshot. A blocking worker validates the input, [builds one editable DOCX](./src-tauri/src/docx/mod.rs) and gives those exact bytes to Microsoft Word for PDF pagination. The reply includes the base64 `docx` and `pdf` pair plus `missingFonts`, the requested families absent from Word's font list. Common localized and English names for the same family are matched. The warning indicates possible substitution. It cannot identify the font Word chose for each glyph.

Headings use native outline levels. Calculated heading, list and caption labels occupy separate editable runs in the DOCX. They are recalculated by OneDoc when the body changes. Figure and table counters advance independently, including objects without authored captions. A table caption precedes the grid and a figure caption follows its inline picture. The package embeds its images and has no external relationships.

Desktop Word and Windows PowerShell 5.1 are required for live pagination. The bundled [STA worker](./src-tauri/src/render/word.ps1) opens only the app's private temporary DOCX, read-only, with macros disabled and no recent-file entry. Requests are serialized within the app. The worker verifies a new hidden Word process, checks ownership before quitting and leaves global Word options unchanged. Its 45-second watchdog holds the verified process handle. The app limits the worker to 75 seconds and removes the temporary job directory on completion or failure. Unavailable Word errors start with `[WORD_UNAVAILABLE]`. Automated tests use a controlled print callback. Live verification must compare the returned pair on the same Word installation.

## Delivering work to Word

Open an editable draft with at least one block. Choose `预览并导出` or `Word 预览`. After a change, choose `刷新预览` and check the updated page. [Delivery controls](./src/WordDelivery.tsx) require a current, successfully displayed Word preview. The built-in sample and template editor are for review only. Saving the editable source in the local library remains a separate action.

### Export a complete document

Choose `导出 DOCX`, then select a local drive and filename in the Windows dialog. The [native export command](./src-tauri/src/export/mod.rs) accepts `export_docx({ documentJson, previewDocx })` and returns `{ status: "saved", path }` or `{ status: "cancelled" }`. It validates the snapshot, compiles the full DOCX again and requires byte equality with the base64 preview package before asking for a destination. The WebView cannot supply a path.

Use a new filename for an existing Word original, a file edited in Word or any unrecognized file. Replacement requires a separate confirmation naming the destination. The [file writer](./src-tauri/src/export/destination.rs) checks for a regular, unlinked file, a matching v1 ZIP inventory and an intact package checksum. The checksum detects accidental changes and does not authenticate the author. Network paths, reparse points and packages over 128 MiB are unsupported.

The writer syncs a temporary file beside the destination, then publishes it by rename. New files use a no-clobber operation. For replacement the writer rechecks the original file identity and digest after confirmation. Windows requires releasing the destination handle before replacement, so avoid concurrent changes during that final step. An export error leaves the draft editable. Close programs holding the file or choose a new name and retry.

### Copy a passage

Click the first and last block numbers in the editor. Choose `预览并复制`, then `带格式复制`. Verify the range and labels and choose `复制到剪贴板`. Wait for confirmation before using the clipboard. Paste into a blank paragraph in Word with **Keep Source Formatting**. Use DOCX export for pictures and their captions, or to preserve the entire page layout.

The [copy command](./src-tauri/src/render/mod.rs) takes `copy_word({ documentJson, previewDocx, first, last })` with inclusive zero-based block indices. It checks the complete source and print, rejects unsupported selections in full and builds a temporary Word fragment. The compiler computes visible labels in the original document context and applies direct formatting with separate style names. The worker copies the range without the closing section mark. It checks for clipboard changes before copying and verifies RTF and Unicode text availability across Word shutdown before returning `{ blocks }`.

Visible labels are editable text. Reorder content in OneDoc to recalculate them. The receiving document controls section geometry, available fonts and paste options. Word can map paragraph styles to the destination's Normal style while preserving direct formatting. Check line breaks, table spacing and style names in the destination.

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

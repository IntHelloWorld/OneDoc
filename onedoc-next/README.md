# OneDoc Next

OneDoc Next is an independent Tauri application for Windows. Start with an empty document or inspect a synthetic water monitoring brief. Select a heading in the outline to jump to its content. Switch between the two presets to compare their Word layouts without changing the text. Settings shows the three local storage directories. See the [product requirements](./MVP.md) for the scope and acceptance cases.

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

The bundle identifier is `com.onedoc.next`. Tauri uses the corresponding application data root, normally `%APPDATA%\com.onedoc.next` on Windows, with `documents`, `templates` and `recovery` subdirectories. The WebView profile also uses this distinct app identity. Startup creates these directories without reading existing user documents, importing old data or launching a model process.

The async [open_workspace](./src-tauri/src/workspace.rs) command accepts no parameters. A blocking worker decodes the embedded [preset](./resources/report.json) and [example](./resources/water.json), validates separate snapshots and prepares the storage paths. The [desktop bridge](./src/desktop.ts) checks the reply `{ paths, document, sample }` before displaying it. A startup error is visible and retryable. Only the sample contains example blocks.

## Word preview

The [report](./resources/report.json) uses a centered title, decimal headings, a two-character first-line indent and 25 mm margins. The [brief](./resources/brief.json) uses a left-aligned title, a Chinese outline, flush body text and wider text area. Neither preset claims institutional compliance. The synthetic sample includes three heading levels, a list, two charts and two tables.

Choose `水质监测简报`, then `Word 预览`. The first visit starts a render. Switch templates and choose `刷新预览` to repaginate. Use the arrows below the page to navigate and `整页` to check a complete page. The [viewer](./src/WordPreview.tsx) labels the last successful result while the source has changes or the latest refresh is pending or failed. Changing the source invalidates in-flight work. `正文结构` returns to the semantic view.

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

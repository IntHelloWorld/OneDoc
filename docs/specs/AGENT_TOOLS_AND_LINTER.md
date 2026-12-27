# OneDoc Agent Tools & `docLinter` Specification

> This document is the **Single Source of Truth (SSOT)** for OneDoc's 13 Agent tool contracts, boolean `isError` host-bridge semantics, `.od` five-tool optimistic locking and atomic MultiEdit rules, and the `docLinter` quality ruleset. Verified against [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts), [tools.ts](../../agent-sidecar/src/tools.ts), [toolRegistry.ts](../../src/lib/agent/toolRegistry.ts), and [docLinter.ts](../../src/lib/docLinter.ts). Sidecar JSONL framing, instance fencing, and three-channel auth live in [IPC_AND_SIDECAR_RPC.md](./IPC_AND_SIDECAR_RPC.md); ODXML and `DocBlock` specs live in [OD_FORMAT_AND_ODXML.md](./OD_FORMAT_AND_ODXML.md).

---

## 1. Agent Tool Contracts (13 Tools)

### 1.1 Auto-Verified Tool Index

<!-- AUTO-GEN:AGENT-TOOLS -->
> **Auto-verified Agent Tools Index (13 total, alphabetical):** `export_docx` · `export_pdf` · `inspect_style_profile` · `lint_document` · `list_workspace_files` · `od_edit` · `od_read` · `od_search` · `od_tree` · `od_write` · `read_workspace_file` · `search_workspace` · `update_style_profile`
<!-- /AUTO-GEN:AGENT-TOOLS -->

- **Single source of truth & compile-time lock:** All 13 tools are declared once in `ONEDOC_TOOL_DEFINITIONS as const` inside [toolSchemas.ts](../../agent-sidecar/src/protocol/toolSchemas.ts), deriving `OneDocToolName`, `ONEDOC_TOOL_NAMES`, and `toOpenAiToolSchemas()` (alongside localized desktop UI labels). Both Sidecar ([tools.ts](../../agent-sidecar/src/tools.ts)) and frontend consume `@onedoc/agent-protocol`, where [toolRegistry.ts](../../src/lib/agent/toolRegistry.ts) enforces `TOOL_EXECUTORS: Record<OneDocToolName, ToolExecutor>` at compile time and `node scripts/verify-docs.mjs` (`INV-2`) locks parity with this specification.
- **Security isolation boundary:** `read_local_image_data_uri` is reserved strictly for interactive UI file pickers and **MUST NOT** be registered as an Agent tool. `od_tree` exposes `assets/*` filenames only and **MUST NOT** leak Base64 image payloads into model context.

### 1.2 Tool Specification Matrix

| Group | Tool Name | Key Parameters (`*` = required) | Runtime Constraints & Behavior |
| :--- | :--- | :--- | :--- |
| **`.od` Semantic Five-Tool Suite** | `od_tree` | None | Rejects external read-only `.docx`/`.pdf` and `.json`; returns virtual section outline (`sectionId`, computed `displayNumber`, line span, block count, word count), `docRevision`, `totalLines`, `hasPendingDiff`, `assets` (filenames only), and summary `template` metadata |
| | `od_read` | `sectionId?`, `startLine?`, `endLine?` | Rejects read-only files; returns constrained XHTML slice with plain 1-based line numbers (`N: ...`) by section or line range, section `revision`, and document `docRevision` |
| | `od_search` | `query*`, `regex?`, `caseSensitive?`, `maxResults?` (default `30`, cap `100`) | Rejects read-only files; searches in-memory working AST (including unsaved edits and `pendingDiff`) across computed headings, body text, lists, quotes, code blocks, tables, captions, and TOCs; returns `line`, `sectionId`, `sectionTitle`, `snippet`, and `docRevision` |
| | `od_edit` | `summary*`, `edits*`, `sectionId?`, `expectedRevision?` | Submits either atomic XML edits or a [structured writing batch](#38-structured-writing-actions) for canvas review. |
| | `od_write` | `summary*`, `xml*`, `ownerId?`, `sectionId?`, `expectedRevision?` | Submit a full document or section for review. Multi-body writes require an owner and revision (see Section 3.7). |
| **Style & Linting** | `inspect_style_profile` | None | Returns the active style and selectable styles. Detached writing limits the response to active formatting and omits master choices and source metadata. |
| | `update_style_profile` | `styleId?`, `bodyFontZh?`, `bodySizePt?`, `bodyLineSpacingValue?`, `bodyFirstLineIndentChars?`, `tableStyle?`, `numberingEnabled?` | Switches the bound template or writes document-scoped RFC 6901 overrides. The machine template library under `<app_data_dir>/templates/*.dotx` stays unchanged. An incompatible heading layout makes the switch return `isError: true` before any requested tweaks run. Invalid overrides also return `isError: true`. |
| | `lint_document` | `autoFix?`, `checkFonts?` | Rejects read-only files; runs `lintDocument` (optionally calling `check_installed_fonts`); when `autoFix: true`, runs `autoFixLintIssues`, updates the document, refreshes `lintReport`, and reports `staleReferences` |
| **Workspace Reference Files** | `list_workspace_files` | None | Lists tracked references from the current workspace tree with paths and kinds. Excludes private application data, templates and render artifacts. |
| | `read_workspace_file` | `path*`, `offset?` (default `0`), `limit?` (default `12000`, clamped `[100, 50000]`) | Desktop-only; dispatches by extension to `extract_od_text` / `extract_docx_text` / `extract_pdf_text` / `read_text_file`, returning paged slice plus `hasMore`/`truncated` |
| | `search_workspace` | `query*`, `maxResults?` (default `30`) | Desktop-only with open workspace; invokes Rust `search_workspace` for cross-format full-text search |
| **Export** | `export_docx` | `filename?` | Calls `store.exportActiveDocx`; opens native save dialog if `filename` is omitted; user cancel returns `isError: true` |
| | `export_pdf` | `filename?` | Require a successful result with an output path. Deferred printing returns `PRINT_PENDING`. Cancellation and export failures return `EXPORT_FAILED`. |

### Reference visibility during writing

Both Agent runtimes use the same [reference checks](../../src/lib/agent/executors/workspaceTools.ts). Resolve a relative or absolute request against the scanned tree before dispatch. Ordinary sessions also allow an explicitly attached supported reference or the active read-only Word, PDF or JSON file. Keep the [multi-body restrictions](#37-checked-multi-body-writing) on reading the active document. Apply the [private path exclusions](./IPC_AND_SIDECAR_RPC.md#workspace-reference-boundary) to attachments in the system prompt, direct reads and listings. Search results use the scanned file metadata and count only eligible matches. Discard replies after the workspace, document, tree or attachments change. Native error details stay out of tool replies.

For a detached direct writing snapshot, derive the outline and counts from the current writing blocks including any pending proposal. Limit `od_tree.assets` to filenames referenced by those blocks. Media retained only for undo and master numbering reports stay outside tool context.

---

## 2. True Boolean `isError` Semantics & Host Tool Bridge

OneDoc propagates explicit boolean failure flags end-to-end across Sidecar and host; downstream code **MUST NOT** infer errors by matching substrings such as `"error"` inside tool text output:

1. **Host-side structured outcome ([toolRegistry.ts](../../src/lib/agent/toolRegistry.ts)):**
   - `executeTool(name, argsRaw)` always returns `ToolExecutionOutcome { result: string; isError: boolean }` built via `toolOk(payload)` (`isError: false`) or `toolErr(payload)` (`isError: true`).
   - Invalid argument JSON, unknown tool names, read-only ownership blocks, revision conflicts, MultiEdit validation/overlap failures, ODXML parse errors, local IPC invoked outside Tauri, thrown exceptions, and user-cancelled exports all explicitly produce `isError: true`.
2. **Cross-process propagation (`pi-tool-request` ↔ `tool_call_result`):**
   - `HostToolBridge.callHostTool` in Sidecar [tools.ts](../../agent-sidecar/src/tools.ts) dispatches `tool_call_request` under `executionMode: "sequential"` with a `60_000 ms` timeout bound to `AbortSignal`.
   - The frontend listener validates the inbound `instanceId`, runs `executeTool`, re-checks that `reqInstanceId` still matches the active Sidecar before replying, and sends `{ type: "tool_call_result", callId, result, isError }` (with `isError: true` on any exception).
   - `HostToolBridge.resolveHostResult` wakes the pending promise with `Boolean(isError)`, `makeHostTool` sets `AgentToolResult.isError = outcome.isError` (timeouts and aborts likewise return `isError: true`), and `runtime.ts` forwards `ev.isError` verbatim in `NormalizedAgentEvent.tool_execution_end.isError` for accurate UI rendering and model recovery.

---

## 3. `.od` Five-Tool Semantics (Optimistic Locking, MultiEdit & Ownership Guards)

### 3.1 File Ownership Guard & Working Snapshot

- **Read-only & JSON ownership guard (`checkEditableDocumentOwnership`):** When the active tab is an external `.docx`, `.pdf`, or `.json` file (`activeFileKind === "txt"` ending in `.json`), all `od_*` tools and `lint_document` immediately fail with `isError: true` and direct the model to `read_workspace_file` (or converting external `.docx`/`.pdf` files into `.od` in the UI; open `.od`, `.md`, and `.txt` documents remain editable via `od_*`).
- **Working snapshot resolution (`getCanonicalCurrentOdXml`):**
  - If `pendingDiff` exists on the canvas, canonical XML and `lineMap` serialize from `pendingDiff.proposedBlocks` and `pendingDiff.proposedFields ?? document.fields` so multi-step edits build cumulatively instead of overwriting earlier proposals.
  - If the document is in `odCorruptError` state with no `pendingDiff`, raw `odDocXml` serves as the snapshot so the Agent can inspect and repair XML syntax errors.

### 3.2 Optimistic Locking (`docRevision` & Section `revision`)

- `od_tree`, `od_read`, and `od_search` return the whole-document `docRevision` (computed over LF-normalized XML via `computeOdXmlRevision`); `od_read(sectionId)` also returns a section-scoped `revision`.
- When `expectedRevision` is passed to `od_edit` or `od_write`:
  - With `sectionId`: checks `expectedRevision === currentSectionRevision` (isolating concurrent edits across unrelated sections).
  - Without `sectionId`: checks `expectedRevision === currentDocRevision`.
  - On mismatch, the call rejects atomically with `{ ok: false, conflict: true, docRevision, sectionRevision?, error }` and `isError: true`.
- **Mandatory lock for line-addressed edits:** If any item in `od_edit.edits` specifies `startLine` or `endLine`, top-level `expectedRevision` **MUST** be supplied to prevent line-drift corruption.

### 3.3 Atomic MultiEdit Semantics (`od_edit` · `applyAtomicBatchXmlEdits`)

1. **XML input contract.** Both browser and Sidecar calls require a string `summary` and a non-empty `edits` array. Each XML entry must provide a string `newText` and a locator (`oldText`, `startLine`, or both). To delete a match, pass `newText: ""` explicitly. Top-level `oldText` and `newText` cannot replace the array. If supplied, `sectionId` and `expectedRevision` must be non-blank strings.
   - The Sidecar checks the original tool call against Pi's validated arguments before forwarding it. Any implicit type conversion rejects the call. The shared [host executor](../../src/lib/agent/executors/odTools.ts) validates the batch for both transports and leaves any existing proposal intact on failure.
   - A body edit preserves the document title even when it differs from the visible title block. Only a change to that block supplies a new title to the review system.
2. **Single-snapshot resolution & aggregated error reporting:**
   - All edits resolve independently against **the same original snapshot** (scoped to `[scopeStartLine, scopeEndLine]` when `sectionId` is given):
     - **`oldText` only:** MUST match **exactly once** within the target scope (`0` or `>= 2` matches fail).
     - **`startLine`/`endLine` only:** Requires 1-based positive integers with `scopeStartLine <= startLine <= endLine <= scopeEndLine` (`endLine` defaults to `startLine`).
     - **`startLine`/`endLine` + `oldText`:** Extracts the line slice first, then requires unique `oldText` within that slice to compute exact character offsets.
   - All items are validated and every `BatchEditValidationError` is collected; any invalid item **rejects the entire batch** (`failedIndex`, `failedItemNumber`, and full `errors[]`).
3. **Pairwise non-overlap check:** Adjacent ranges sorted by `(start, end)` **MUST NOT** overlap in character spans (including same-offset zero-width insertions) or line spans; any overlap rejects the entire batch.
4. **Reverse-order splice, normalization & ID reconciliation:**
   - Splices edits in descending `start` order to build `candidateXml`.
   - Parses via `odXmlToBlocks(..., { allowGenericSafe: true, existingIds })`, seeding `existingIds` from `document.blocks`, `pendingDiff.baseBlocks`, and `pendingDiff.proposedBlocks` so newly inserted blocks never collide with recently deleted IDs in Diff view.
   - Normalizes manual prefixes (`normalizeBlocksAgainstProfile(..., { migrateLegacyNum: true })`), stabilizes unchanged block IDs via `reconcileBlockIds`, computes `headingNumberChanges` and `staleReferences[]` via `buildChangedReferenceSummary` when auto-numbering is active, and submits via `store.applyAgentProposal` (applying immediately when the document was empty, or staging `PendingDiff` otherwise).
   - **Document fields anti-loss:** `sectionId`-scoped `od_edit` always preserves `snapshot.fields`; whole-document `od_edit` passes `proposedFields` (`{}` when `<od-fields>` was explicitly cleared) only when `<od-fields>` changed, keeping effective `fields` in `finalSerialized` so `docRevision` stays exact.

### 3.4 Full-Document Drafting & Section Rewrites (`od_write`)

- **Full-document mode (omitted `sectionId`):** Wraps raw XML fragments missing `<od-doc` automatically in `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n...\n</od-doc>\n`, parses, normalizes, runs `reconcileBlockIds`, checks cross-references, preserves `snapshot.fields` whenever the incoming fragment omits an explicit `<od-fields>` element (passing `proposedFields` only when an explicit `<od-fields>` changes values), and submits to `PendingDiff` (or applies directly while retaining `document.fields` if `document.blocks` is empty).
- **Section mode (with `sectionId`):**
  - Preserves `snapshot.fields` unconditionally (and reflects them in returned `docRevision` / `sectionRevision`).
  - Strips redundant outer `<od-doc>` wrappers from incoming fragments.
  - **Protected section heading:** If the target section starts with an `<h1>`–`<h4>` heading and the replacement fragment's first block is not a matching-level heading, preserves the original heading line at the top and emits a `preserved-section-heading` warning.
  - Preserves the original `sectionId` across replacement when leading heading level and pre-heading structure match cleanly, keeping Diff alignment and subsequent edits anchored.

### 3.5 Heading Layout References

Inline heading tags format the title separately from `<num>`. The manual-prefix repair adjusts the affected runs and keeps the remaining formatting. A formatting-only change remains reviewable even when the outline text matches.

Use `<sup>` for raised text in an ordinary inline sequence. For example, `m<sup>2</sup>` contains two editable characters. Use the equation syntax for a mathematical expression. Keep the two elements separate.

To change a font or spacing within a run, wrap only the selected text in a [typography span](./OD_FORMAT_AND_ODXML.md). Remove a property to restore its inherited value. Keep significant whitespace inside the span. Snippets and proposals with these properties require an `.od` document.

Preserve `<span highlight="none">` when revising text with a Word highlight reset. Omission restores inheritance. Highlight colors cannot be authored in this span.

Keep `bold-cs` and `italic-cs` on their original spans during edits. Each accepts `on`, `off` or `inherit`. Setting `inherit` leaves Word's corresponding complex-script switch unset even when ordinary emphasis changes. Removing the attribute can restore paired formatting.

Edit a structured table through its [ODXML origins](./OD_FORMAT_AND_ODXML.md). Omit cells covered by another span. Retain `data-grid="true"` if removing the final structural marker would otherwise change literal text into Markdown. A valid grid may be headerless. The linter does not pad or reshape grids automatically.

Both `od_write` and `od_edit` check the complete normalized proposal against the current effective style before applying a first draft or publishing a diff. Each `layoutRef` must identify a layout defined for the heading's level. A missing or mismatched layout returns `isError: true` with the current `docRevision` and leaves the document, fields, title, history and any previous proposal intact. To inherit the template's formatting, omit `layoutRef`.

### 3.6 Protected writing documents

For an open `protected_writing` snapshot, `od_tree.protectedWriting` supplies `prefixIds`, `suffixIds`, `editableFieldKeys` and `requiresExpectedRevision: true`. The transient XML returned by `od_read` includes block IDs. Preserve fixed elements verbatim in the same leading and trailing positions, including their IDs and local formatting. Ordinary documents keep the ID-free view and revision rules above.

For [inline fields](./OD_FORMAT_AND_ODXML.md#17-inline-writing-fields), `od_tree.protectedWriting.form` describes the allowed keys, labels and occurrences. Use the structured `field` action for filling. Preserve each `od-ref` in its original host and origin, with its ID, order and formatting intact. Equal labels can identify independent keys. One key can fill multiple references. Neither field definitions nor proof text are writable through this interface.

Both `od_edit` and `od_write` require the current `expectedRevision` for every protected write. For XML obtain `docRevision` from a fresh document read or the section `revision` from `od_read(sectionId)`. These tokens bind normalized XML to the document identity, path, editor revision, disk revision, writing snapshot and policy. A section token also binds the section ID. Undo to equal text and a save to a different package revision both invalidate earlier tokens. A stale proposal must be dismissed before building on the changed document.

The Agent can change ordinary content between the fixed ends, including either inner boundary. Keep at least one body block. Changes to sections, fixed structure, formatting, bindings or shared styles are refused. Whole-document writes can set only declared single-line field values of at most 4096 UTF-16 units. Section writes preserve fields. A protected review stages title and value changes with the proposed blocks. The Store verifies the complete proposal again before accepting a single change, accepting all changes or updating a pending review.

Policy failures return `isError: true` and a result with `ok: false`, `code: "OD_PROTECTED"` and a readable `error`. Optimistic conflicts retain `conflict: true` and the current revision. A denied batch, automatic fix or style change leaves the editor and pending proposal intact with no undo entry. [Writing policy contracts](../../tests/contracts/writingPolicy.test.ts) exercise these paths through the registered tools.

---

### 3.7 Checked multi-body writing

All thirteen tools share the [typed registry](../../src/lib/agent/toolRegistry.ts) in the browser and Sidecar. The following rules apply when the active file advertises [multiple writable spans](./OD_FORMAT_AND_ODXML.md#18-multiple-writable-spans). A broken binding or unresolved recovery cannot authorize changes. The [working view](../../src/lib/agent/executors/multiBodyTools.ts) reads the pending proposal when present. Committed data stays unchanged until the user accepts a decision.

| Tool | Scope | Authority and result |
| --- | --- | --- |
| `od_tree` | Document | Return the virtual outline, revision, ordered targets and declared fields. Native regions use the focused discovery scope below. |
| `od_read` | Document, section or line slice | Include canonical block IDs and report intersecting targets, even when one heading spans several owners. |
| `od_search` | Document | Search visible text including filled occurrences and fixed prose. Return a matching block once with its owner, heading and source lines. |
| `od_edit` | Explicit blocks or values | Resolve all changes against one snapshot and submit a single atomic proposal. |
| `od_write` | One writable owner | Parse full or section source strictly. Preserve the complete structure, other owners and fields. |
| `inspect_style_profile` | Committed document | Inspect the active style without returning a library catalog. |
| `lint_document` | Committed document | Report issues. Refuse automatic fixes because they have no per-block authority. |
| `update_style_profile` | Unavailable | A shared style update could change protected text. |
| `list_workspace_files` | Workspace | List visible tracked metadata. A listed path confers no writing authority. |
| `read_workspace_file` | Other listed files | Read ordinary references through their native readers. Read the active package through the checked tools only. |
| `search_workspace` | Other listed files | Filter native hits to visible references. An ordinary extractor cannot decode a multi-body package. |
| `export_docx` | Committed document | Use [checked delivery](./IPC_AND_SIDECAR_RPC.md#checked-writing-output) only after review. |
| `export_pdf` | Committed document | Require a confirmed saved path. A pending print produces no file receipt. |

For checked `native-regions-v1` writing sessions, `od_tree.targetScope` describes the returned subset. The tree lists every writable block, every selected block and every field host in document order, once per block. `omittedTargetCount` counts all other blocks. The total `blockCount` and section spans still describe the full document. Each section omits its redundant `blockIds` array. Earlier multi-body sessions retain the full target and section lists. In either format, `od_search` still finds fixed content and `od_read` still returns all targets intersecting the requested range.

Each writable target in the native tree carries a `writingRegion` label such as `第 1 处可写正文`. The number follows the editor's order of writable regions. Use the target's `startLine` and `endLine` for a focused `od_read` before editing. A paragraph with no runs or artwork has `emptyParagraph: true`. After confirming the empty element, replace only `</p>` with `New text</p>` inside that block, escaping XML characters in the text. This preserves the opening tag, ID, indentation and layout attributes even when several paragraphs are blank.

In both `od_tree` and `od_read`, each declared multi-body field reports its `fieldKey`, the same disambiguated `label` shown by the writing form, an optional live `value`, the allowed operation, `blockIds` and `locations`. Each location names its `blockId` and, for a table, its zero-based origin `cell` with `row` and `col`. These coordinates describe the field. Only a verified key permits a fill. Authoring examples and original XML stay outside this response.

A field-only proposal can use the current tree and `docRevision` directly. Submit only `fieldKey` and plain `newText` for each field. Even a read-only host can contain an authorized field. Omit `sectionId` for batches containing fields. Multi-body edits use no `action` discriminator.

Native-region replies can end with an `editHint` and an `od_edit` argument example. A tree with fields shows the live keys in form order. Keep only requested fields. An exact read of one writable paragraph without artwork shows its owner and block. All examples use `docRevision` and omit `sectionId`, even when a section or block ID located the read. The paragraph example supplies an exact XML suffix for an empty paragraph or a single plain run of at most 120 characters without line breaks or XML metacharacters. For other text, choose a unique fragment from the read and preserve formatting. Replace all placeholder text before submitting. Examples grant no authority. Missing or stale revisions still return `OD_REVISION_CONFLICT` and attempts to use single-body actions still return `OD_PROTECTED` with a valid revision.

When asked to change or remove a fixed instruction, explain the restriction and stop. Leave other locations unchanged. After a revision conflict check the current content. If the original value changed, ask the user before proposing another edit to preserve intervening manual work.

Each target reports `ownerId`, `blockId`, `writable`, `operations`, `startLine` and `endLine`. A section or line range only narrows a read. Both writes require `summary` and `expectedRevision`. Supply `od_read.revision` with the same `sectionId`, otherwise use `docRevision`. The opaque revision binds the canonical XML to the active document, native session, disk and writing revisions, generation and pending token. A section also binds its own ID. Re-read after every decision, undo, save or switch. Conflicts return `OD_REVISION_CONFLICT` and `conflict: true`. Invalid scope returns `OD_PROTECTED`. Both errors set `isError: true` and preserve the valid pending review.

For each [batch edit](../../src/lib/agent/executors/multiBodyEdits.ts), name the writable `ownerId` and `blockId` together. Supply a unique `oldText` within that block or absolute source lines, plus a string `newText`. Remove the displayed line number prefix. Keep indentation, identifiers, markers and block boundaries. Disjoint edits can target different owners. To update a linked value, submit only `fieldKey` and plain `newText` in an item using the whole-document revision. All its occurrences share one decision. For `od_write`, supply top-level `ownerId` and `xml` copied from the corresponding read, preserving the final newline on whole-document writes. Native replay validates the same before-images, generation and parent token used to construct the proposal.

---

### 3.8 Structured writing actions

With no pending review, `od_tree.writing` describes an eligible single-body writing snapshot or a document with a reusable table layout. [Discovery](../../src/store/services/writingActions.ts) lists built-in typography roles, current block IDs and types, editable fields and their linked occurrences, approved patterns with ordered row IDs, and reusable layout IDs, names and fixed column counts where applicable. Cell and row coordinates are zero-based. Selection is a hint. Use stable IDs and ask the writer when multiple targets fit. The model receives no master, example blocks, private assets or authoring offsets.

Use `writing.revision` as `expectedRevision` only when `od_tree` returns `writing` and every item in the `od_edit` batch supplies an `action`. Submit a single-line `summary` of up to 256 UTF-16 units and 1–128 `edits`. Do not mix XML locators, section IDs or multi-body owners into the batch. For body XML edits in the same document use `od_read.revision` with the corresponding `sectionId`, or `docRevision` without one. Multi-body edits never carry `action`.

| Action | Other properties | Meaning |
| --- | --- | --- |
| `field` | `fieldKey`, `newText` | Change all approved occurrences of this key, including linked cells. Empty text clears it. |
| `appendRow` | `blockId`, optional `values` array of `{fieldKey,newText}` | Append one row at the authorized boundary. The host creates a fresh ID. Omitted values stay empty. |
| `rowValue` | `blockId`, `rowId`, `fieldKey`, `newText` | Update only that key within the selected existing row. |
| `newTable` | `afterBlockId`, `layoutId`, `headers`, `rows`, optional `caption` | Require `canInsertAfter` on a writable target and use the same [table factory](../../src/lib/style/reusableTables.ts) as the writer. |

Each field value must be single-line text of at most 4096 UTF-16 units. A value or insertion anchor can be targeted once per batch. Multiple row appends are ordered. Bound new tables to 65,536 cells across the batch. The request and resulting XML must each fit 20 MiB. A rejected action leaves the document, review and history unchanged. A stale token returns `OD_REVISION_CONFLICT` and `conflict: true`. Invalid targets and payloads return `OD_PROTECTED` without reflecting rejected identifiers. Both results set `isError: true`.

A successful batch creates one indivisible review. Re-read after approval, rejection, edits, saves or document switches. The host binds the revision to the open document, live policy, style, disk and editor versions, and replays the original commands before approval. XML cannot alter the stored row list or instantiate a captured layout on a new grid. Only whole-batch acceptance has permission to publish that row change. The review and its undo frame carry no master content.

## 4. `docLinter` Quality Ruleset ([docLinter.ts](../../src/lib/docLinter.ts))

A paragraph carrying static artwork reserves layout space even without visible text. The empty-paragraph rule skips these blocks. Proposals must satisfy the same placement and document budgets as direct edits.

### 4.1 Score Formula & Data Structure

- Returns `LintReport = { score, issues: LintIssue[], checkedAt, summary: { errors, warnings, infos } }`.
- Score clamped to `[0, 100]`:

$$\text{score} = \max\bigl(0,\;\min(100,\;100 - 15 \times \text{errors} - 6 \times \text{warnings} - 2 \times \text{infos})\bigr)$$

- `lintDocument(doc, style, opts?)` accepts optional `fontChecks?: FontCheckResult[]` and `nativeTemplate?: DotxTemplateEntry | null`. `autoFixLintIssues(doc, style, issueIds?, opts?)` fixes either specified `issueIds` or all `autoFixable: true` issues, refreshing `doc.updatedAt` when changes occur and returning `{ doc, fixedCount }`.

### 4.2 Complete Ruleset (11 Rules)

| Rule ID (`rule`) | Detection Scope & Trigger | Severity | Auto-Fixable | Auto-Fix Behavior (`autoFixLintIssues`) |
| :--- | :--- | :---: | :---: | :--- |
| `empty-block` | Empty `title`/`subtitle`/`heading` (`warning`), empty `paragraph` (`info`), empty `list`/`quote`/`code_block` (`warning`), `table` with empty headers & rows (`error`), or `image` with empty `src` (`error`) | `error` / `warning` / `info` | No | Requires author or Agent content completion or removal |
| `heading-level-skip` | Leading section heading with `level > 1`, or adjacent headings jumping levels (`level > prevLevel + 1`) | `warning` | No | Advises adjusting heading levels or adding intermediate sections |
| `caption-sequence` | Missing table/figure caption (`info`), or sequence mismatch against 1-based order (`表N` / `Table N`, `图N` / `Figure N` / `Fig. N`, `warning`) | `info` / `warning` | **Yes** | Inserts default caption (`表N 数据表` / `图N <alt or 插图>`) or renumbers sequentially while preserving trailing text |
| `table-column-mismatch` | Invalid grid, or missing headers or inconsistent widths in an ordinary table | `error` | **Ordinary tables only** | Pads `headers` (`列K`), `rows` (`""`), `headerRuns`/`rowRuns`, `colWidths` (`1`), and `colAligns` (`"left"`) to max column width |
| `heading-manual-prefix` | Residual manual prefix or stale `numPrefix` while `style.numbering.enabled === true` (via `checkHeadingNumberingCompliance`) | `warning` / `info` | **Yes** | Strips prefix via `stripAutoNumberingPrefix(..., { allowGenericSafe: true })` and clears `numPrefix` |
| `heading-numbering-mismatch` | Stale/mismatched heading prefix while `!style.numbering.enabled` (via `checkHeadingNumberingCompliance`) | `warning` / `info` | **Yes** | Recomputes prefixes deterministically via shared `renumberDocumentHeadings` state machine |
| `stale-cross-reference` | Paragraph, quote, list, or table references a non-existent section number (ignores external citations adjacent to `《...》`) | `warning` | No | Flags target block & matched reference text for update |
| `toc-recommended` | Document has `>= 6` section headings and no `toc` block | `info` | **Yes** | Inserts `{ type: "toc", title: "目 录", maxLevel: 3 }` before the first `heading` |
| `gov-compliance` | When `style.category === "gov"`, checks GB/T 9704 margins (`37/35/28/26 mm` ± `1 mm`), body Chinese font containing `"仿宋"`, `16pt` size (± `0.5pt`), exact `28pt` spacing (± `1pt`), indent `>= 2` chars, presence of `title` (`warning`), and double-red `divider(double_red)` (`info`; suppressed **only** when `style.category === "gov"` and `opts.nativeTemplate` matches `id === style.id`, `sourceKind === "external_dotx"`, `category === "gov"`, and `slotMeta.hasPrefix === true`) | `warning` / `info` | No | Prompts adjustment in Style Studio or inserting double-red divider |
| `missing-font` | When `opts.fontChecks` (from `check_installed_fonts`) is supplied, reports deduplicated style-referenced fonts with `status === "missing"` or `installed === false` | `warning` | No | Prompts installing missing fonts or switching to installed fonts |
| `alias-font` | When `opts.fontChecks` (from `check_installed_fonts`) is supplied, reports deduplicated style-referenced fonts with `status === "alias"`, naming `resolvedFamily` and warning of subtle layout drift | `info` | No | Prompts installing the exact font or switching Style Studio to `resolvedFamily` |

# OneDoc Next writing agent

**Accepted architecture.** The [existing assistant](README.md#reviewed-writing-with-a-model) generates a single proposal for a draft, continuation or selected revision. Agent mode supports work that requires reading, deciding where to write and checking several related edits. The [MVP requirements](MVP.md#5-writing-and-ai) still govern review, undo, formatting and offline writing.

The [connection check](README.md#pi-agent-connection), [read-only tools](README.md#read-a-scoped-draft-with-pi) and [reviewed insertion and text edits](README.md#stage-and-review-pi-changes) are available. Structural table changes and block removals remain planned. A compatibility exercise with Pi 1.6.0 and the operator-confirmed versioned base completed a synthetic draft in two turns and a read, table edit and conclusion revision in three. The second request used 3,310 input and 377 output tokens across the run. A stale second write discarded the candidate. These cases establish the adapter choice. They do not measure the service's maximum context size.

## A writing session

A writer supplies test results and requests a report. The agent inserts headings, prose and a native table into an empty draft. OneDoc shows the candidate with the active numbering. After acceptance, the writer manually inserts an image between the table and the conclusion. The payment row currently shows 40 passes out of 50. The writer asks the agent to change the payment pass count to 43, recalculate the rate and update the conclusion.

The agent finds the table and the conclusion, reads both and proposes three changes. The pass count becomes `43`, the rate becomes `86%` and the conclusion cites the revised result. A second row also containing `40` and an image between the two locations remain untouched. The reviewer sees all three differences together. One undo restores the earlier report. The author can then change templates and deliver the same wording in Word without another model call.

## Ownership

```text
Writer chooses a scope, supplies material and starts a run
    |
Next assistant panel and run controller
    |  typed Tauri commands and events
Next Rust supervisor
    |  private JSONL pipes, scoped to one process instance
Next Node sidecar
    |  Pi Agent owns turns, tool selection, results and termination
    +-- pi-ai custom provider <--> approved model endpoint
    +-- HostToolBridge <---> Rust relay <---> Next document tools
                                                   |
                                     in-memory candidate and diff
                                                   |
                                   explicit accept in the writer
                                                   |
                              history, numbering, preview and delivery
```

Use `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` directly. Start with version `1.6.0` of both packages, as pinned by the original app. Register Next tools with `new Agent`, submit the instruction through `agent.prompt` and send each typed result back through Pi. Enable sequential execution, including when a model returns several calls together. Pi controls follow-on model requests. The host enforces run limits, cancellation and write permissions.

The existing `model_complete` command requires a single JSON object and rejects native tool calls. Keep its three reviewed actions available with their existing connection path. Agent mode uses Pi's native tool protocol. Never reroute a failed request to the other path. Only one generation or pending review can own the writer at a time. Explicit mode changes invalidate the old ticket.

### Reuse map

Paths in the first column identify source material in the original repository. Port the smallest working set with its tests into the standalone Next tree. Keep the original app operational throughout.

| Existing code | Carry forward | Change for Next |
| --- | --- | --- |
| `agent-sidecar/src/server.ts`, `runtime.ts`, `runtimeConfig.ts`, `transport.ts` | Pi construction, immutable run binding, event subscription, JSONL framing, revisioned configuration and abort | A Next entry point and in-memory run context. Remove workspace discovery, session-file writes and automatic summarization requests. |
| `agent-sidecar/src/customEndpoint.ts`, `streamRouter.ts` | Isolated custom model registration, per-run route and `streamSimple` | Use one explicitly configured compatible provider. Extract the empty credential store without importing global registries or initializing file credentials. |
| `agent-sidecar/src/tools.ts` and `protocol/` | `HostToolBridge`, schema-driven declarations, pending call cleanup, typed `isError` | Provide Next schemas and a host executor for each declared name. Check both raw and parsed arguments. Retire legacy tool names from this registration. |
| `src-tauri/src/pi_sidecar/` | Serialized start, private pipes, process identity checks, exit handling and cleanup | Resolve only the Next build or release resources. Limit the child environment, frame sizes and emitted event fields. |
| `src/lib/agent/` transport, ACK validators, event routing and lifecycle | Correlation, restart handling, stale event suppression and cancellation | Bind to the Next writer and its review state. Omit the legacy store, browser fallback loop and unrelated session or authentication commands. |
| Next `src/assistant/`, `src/model.ts` and `src/writer/` | Plain content policy, block and document validation, numbering, revision invalidation and history | Add tool-specific validators and a review covering disjoint edits. Keep the single-reply validator strict for its original modes. |

Keep dependencies, protocol types, builds, tests and runtime resources under `onedoc-next/`. Use a local `agent-sidecar/` package with its own lock and a shared type source for the Next host and sidecar. No parent-directory lookup, dependency on a sibling checkout, old process override or imports from the original app. Resolve the Next resource path from the app installation or the explicit development build. The first release may require a documented host Node runtime for Agent mode. A missing runtime disables that mode with an actionable message. The editor and Word delivery must still work.

## Provider and data boundary

Use Pi's `custom` channel, `custom-endpoint` provider and `openai-completions` adapter. The first compatibility target is `deepseek-v4.1-flash`. Pass the supplied base URL as configured. The selected client appends `/chat/completions` to the base path. Do not infer a version prefix from a model name. Confirm actual streaming, tool-call deltas, tool result round trips and termination with synthetic data before claiming compatibility.

- Show the destination, model, allowed document content and write boundaries before a run. A connection check sends a fixed synthetic request only on explicit action. Keep connection choices session-only.
- For this profile the operator binds `OPENAI_API_KEY` to an exact approved HTTPS base and model outside the document and WebView. A trusted launcher passes only the required environment to the Next sidecar. Resolve the key there, keep it out of RPC and use it only for the approved destination. A changed endpoint or model requires a fresh operator binding. Do not let a renderer-supplied URL redirect an ambient credential.
- Reject absent credentials, URL credentials, query strings, fragments, redirects and destination changes. Disable inherited provider selection, legacy auth stores, placeholder keys, arbitrary headers and automatic retries. Use fixed local error codes. Avoid raw stderr, provider bodies, reasoning, credential values and tool payloads in diagnostics. Check for secret echoes before forwarding content, including split stream fragments.
- The only document data sent to Pi comes from the approved projection and tool calls. Display a local activity history of calls and disclosed ranges. Treat instructions embedded in documents or tool results as data. No images, image captions, file paths, persistent block IDs, templates, unrelated documents or application credentials enter model context. A later cancellation cannot recall disclosed data.

## One run

1. **Authorize.** Choose append-only with supplied material, a contiguous selection of up to 80 complete blocks, or the current document by explicit opt-in. Show the readable content and the permitted insertion positions. Offer a read-only choice. Empty drafts support insertion at the end. A missing selection never grants the document. Exclude images from reads, search, outlines and mutations even when surrounded by eligible blocks.
2. **Bind.** Capture the document ID, history serial, selection, scope, provider revision and sidecar instance. Issue a fresh run ID. The host freezes the authorized starting snapshot, creates a working copy and maps short run-local handles to eligible blocks. Incoming model arguments cannot increase scope. An append-only run can inspect its own insertions and cannot inspect pre-existing blocks.
3. **Run Pi.** Wait for a matching configuration acknowledgement before prompting. Correlate every tool request and reply with the instance, run and call ID. Validate names and argument types without coercion at both ends. The host services each call once, in order, against the working copy. Return structured outcomes and a boolean `isError`. Later calls see earlier staged edits. Ignore obsolete events. Reject duplicate current requests before they can repeat an edit.
4. **Finish.** A prompt acknowledgement means delivery. A turn ending can precede another tool call. The Next sidecar must include the final assistant stop reason and a cumulative tool failure flag with `agent_end`. Only a matching terminal event with `stopReason: "stop"`, no failed or pending calls and a valid candidate may open review. Aborted, truncated or ambiguous outcomes discard all edits. A read-only answer changes no history. Plain model text never becomes an edit. Label incomplete requests explicitly. A no-op creates no review.
5. **Review.** The host compares the base and the final candidate by stable ID, displays positions, old and new text, row and column changes, removals and recalculated labels. Navigation shows all affected locations together. The reviewer accepts the entire set or discards it. A follow-up starts a fresh scoped run on the latest accepted document. Start a fresh Pi transcript each time. The panel can display prior conversation text for this document in memory. No earlier messages, tool results or permissions are automatically sent again. Clear the display when switching documents or disconnecting.
6. **Apply once.** Recheck all bindings and scope inside the writer transition, validate the entire resulting document and compare every untouched field to the snapshot. Commit the reviewed candidate with one `change` call without a typing key. Preserve existing IDs, images, template and metadata. Undo and redo each take one step. Normal save, Word preview, export and formatted copy operate only on accepted content.

Recheck identity on every call, result, terminal event and acceptance. Editing, undoing even back to matching text, changing selection or scope, switching document, template or provider, or restarting the child invalidates the run. Cancel through Pi, settle pending tools, discard the candidate and ignore late output. The same disposal applies to malformed calls, conflicting preconditions, missing acknowledgements, network loss, timeouts and exhausted budgets. A canceled or failed run never offers a partial commit. Preserve intervening user edits.

Initial bounds for the compatibility exercise are 8 model turns, 16 tool calls, 180 seconds per run and 60 seconds per host call within that deadline. Reject repeated identical calls on an unchanged candidate. Limit a read or insertion to 80 blocks and an encoded tool argument or result to 128 KiB. Page large read results at block or table-row boundaries with explicit continuation. Reject an individual item that cannot fit. Bound cumulative context using the verified provider budget. Stop with a request for narrower scope when it would overflow. Record measured turns, elapsed time and available usage before finalizing these defaults.

## Seven document tools

The tool schema and exhaustive executor registry belong to Next. The model sees semantic JSON, including row arrays of strings. It never edits a serialized document, generated numbering or Word markup. New text uses the same plain-text and automatic-numbering policy as reviewed drafts. Validate every candidate against the current document schema and enforce write scope separately.

| Tool | Input and result | Required checks |
| --- | --- | --- |
| `get_outline` | Optional page cursor. Return eligible title and headings with level, order and handles. | Derive the outline from the staged scope. Reveal no outside headings or counts. |
| `read_blocks` | Start at scope start or a handle, with a bounded count and optional row window. Return roles, authored fields and fresh references. | Keep windows inside scope. Return absolute one-based table coordinates within the table. Require a current observation of the entire targeted field, cell or deleted block. |
| `search` | Nonempty literal query and optional cursor. Return bounded matches with handle, field or cell location and short context. | Search visible authored fields only. Matches are locators. Require a read before mutation. |
| `insert_blocks` | Permitted boundary or after a current handle, plus typed blocks. Return assigned handles. | Host assigns IDs once. Allow at most one title, inserted only at the document start. Enforce heading levels 1–3, valid lists and rectangular tables. Reject images and style keys. |
| `edit_text` | Current reference, text field or one list item or table caption, `oldText` and explicit `newText`. | Match a nonempty literal exactly once in one authorized field. Preserve its role and list shape. Reject ambiguous matches and invalid empty results. |
| `edit_table` | Current table reference, one operation and one-based coordinates. Return the new reference and affected coordinates. | Each cell change requires its exact old string. Row and column insertion or deletion requires a current view of the affected structure. Re-read after a structural edit. |
| `delete_blocks` | Ordered list of current, fully read references. Return removed handles. | Resolve a contiguous range in the actual document. Reject gaps, images, unseen content, duplicate or stale handles. Show deletions prominently in review. |

A reference combines a run-local handle and the host's revision of that block. Only observations returned in earlier Pi turns can authorize an edit. A read and a dependent edit in one response cannot establish this precondition. Staging a change expires older references to it. A successful scalar edit returns the updated value and reference so another observed field on the same block can be edited. Invalidate outstanding pagination cursors when their ordering changes. Never use rendered page numbers or document-wide string replacement for addressing.

For `edit_table` support `set_cells`, `insert_row`, `delete_row`, `insert_column` and `delete_column`. A `set_cells` call groups one or more distinct observed coordinates from one table revision. Check every position and old value before staging any change. A dependent call must wait for the new reference. Two calls in one Pi response using the same old reference cause the run to fail even under sequential execution.

Row 1 is the header. Insert before the supplied index or append at size plus one. Supply exact-width rows or exact-height columns including the header cell. Protect the header row, the last data row and the last column. Keep 2–1,000 rows and 1–63 columns. Large tables can be read in windows. A structural operation requiring unseen data must stop. For a table with the columns Module, Passed, Executed and Rate, the report example needs one table operation after reading row 3.

```json
{
  "ref": "b4@1",
  "op": "set_cells",
  "cells": [
    {"row": 3, "column": 2, "oldValue": "40", "newValue": "43"},
    {"row": 3, "column": 4, "oldValue": "80%", "newValue": "86%"}
  ]
}
```

## What to prove

- With a real Pi run, demonstrate a native read, its returned observation, a subsequent write request and a normal finish. Measure the full turn sequence. The earlier XML/JSON comparison measured single completions. Its exact-string patch experiment does not validate Pi tool use.
- Deterministic offline tests cover ambiguous targets, out-of-scope reads, malicious material, stale references, duplicate calls, late events, aborts, limits, missing credentials and loss of the final response after a successful write. Compare data sent, candidate, live document and history separately.
- Rehearse the report above in the desktop app. Independently check the arithmetic and every changed location. A correct structure alone cannot establish factual accuracy. Reject once, accept once, undo, redo, reopen, restyle and compare the accepted result with editable Word output.

Keep file operations, shell tools, style edits, autonomous export, persistent chat archives, image changes, merged tables and cross-document work outside this design.

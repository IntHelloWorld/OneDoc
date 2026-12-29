# E17 · OneDoc Next writing with Pi Agent

## Outcome

A writer gives a brief, reviews a structured report, then asks for a change to a table and the related conclusion. Pi chooses the sequence of document operations. OneDoc shows exactly what changed and applies the reviewed set in one undoable step. The accepted document remains editable and uses the existing Word delivery pipeline.

Read the [architecture proposal](../../../onedoc-next/WRITING_AGENT.md), [decision record](../../../docs/adr/0021-onedoc-next-pi-agent.md) and [existing assistant contract](../../../onedoc-next/README.md#reviewed-writing-with-a-model). Build on the [independent MVP](../../archive/2026-12-E16-onedoc-next-mvp/EPIC.md). Preserve its document and template versions.

## Delivery order

| Milestone | Requires | Demonstration |
| --- | --- | --- |
| [E17-T01](./T01-spike-pi-provider.md) | `E16` | Validate a real Pi tool round trip |
| [E17-T02](./T02-feat-pi-sidecar.md) | `E17-T01` | Port the isolated Pi runtime and provider |
| [E17-T03](./T03-feat-scoped-reads.md) | `E17-T02` | Let the agent inspect an authorized draft |
| [E17-T04](./T04-feat-reviewed-writing.md) | `E17-T03` | Stage writing and review one atomic change |
| [E17-T05](./T05-feat-table-and-delete.md) | `E17-T04` | Edit table structure and remove reviewed content |
| [E17-T06](./T06-test-agent-delivery.md) | `E17-T05` | Verify the complete writing and delivery journey |

T01 is a provider decision point. Only a recorded Go releases the specified implementation path. On No-Go, revise the dependent scope and board gates before claiming implementation. A missing credential or unavailable test infrastructure leaves the experiment unresolved.

## Shared constraints

- Use Pi's own Agent, provider transport, native tool calls and turn lifecycle. Migrate the tested runtime, host bridge, Rust process controls and matching regressions as described in the [reuse map](../../../onedoc-next/WRITING_AGENT.md#reuse-map). Keep a source-to-test inventory in the implementation review. No duplicate agent loop or dependency on the legacy installation.
- Keep the existing app untouched. Keep the original three Next assistant actions and manual/offline work available. A failed Pi run cannot switch transport, provider or scope. Use scoped semantic content only. Formatting, numbering, saving and delivery remain with the writer.
- Isolate session data and credentials. Check access in the host, stage changes in memory, discard on failed or stale runs and require one explicit review. No tool may mutate a live document, file, template or credential. No raw external diagnostics in UI, logs or evidence.
- Keep operator details under the ignored local resources directory. Use synthetic content in test fixtures. Model-based exercises are separate from deterministic automated tests.

## Verification and exit

Follow the [charter](../../../AGENTS.md), [development guide](../../../docs/guides/DEVELOPMENT_AND_TESTING.md) and [extension checks](../../../docs/guides/EXTENDING_ONEDOC.md) for affected boundaries. Use `npm run verify:changed` at the root while developing and inspect coverage. Run the appropriate focused Next tests separately. Run fresh `npm run verify` on the clean commit at the root and under `onedoc-next/` for implementation and final review. The Next gate must include its own sidecar after T02. Check an independent build without the original app's sources, dependencies or processes.

Each feature includes relevant tests, changes to live documentation, independent review and Tier 1 acceptance in Next via `npm run tauri dev` with targeted WebView2 checks, lossless PNGs and interaction frames. Tier 0 applies to the spike and test-only changes. Before archive require T06, Tier 2, the original 12-step desktop checklist on the original application, a separate full Next walkthrough and Word/WPS checks. Store local evidence under `.agent-acceptance/<YYYY-MM-DD>-<ID>/`. Keep only sanitized text outcomes in the ledger. Present the final recording and key images for review. Preserve user Office processes and remove only disposable build outputs from dedicated acceptance copies.

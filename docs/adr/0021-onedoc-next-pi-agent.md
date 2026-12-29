# ADR-0021: Run Pi Agent against a reviewable OneDoc Next document

- **Status:** Accepted
- **Date:** 2026-12
- **Related Specifications:** [Writing agent design](../../onedoc-next/WRITING_AGENT.md), [MVP scope](../../onedoc-next/MVP.md), [standalone desktop boundary](./0020-onedoc-next-isolation.md)

## Context

OneDoc Next can review a single insertion or replacement. Updating a table and a separate conclusion requires the model to inspect the current document, use observations in later actions and propose a consistent set of edits. The existing JSON completion endpoint rejects native tool calls. The original OneDoc application already runs Pi with sequential host tools, process supervision and request correlation. Its document model, credentials and session files belong to a different product.

## Decision

Use Pi Agent directly for the new workflow in a Next-owned Node sidecar. Port the original runtime, isolated custom provider, tool bridge and process supervision with their regression tests. Keep the original application independent. Retain the existing one-shot writing modes under their current contract.

Pi owns model turns. The Next host owns authority over a scoped, in-memory copy of the document. It validates typed operations over semantic blocks and produces one review of the final differences. A successful run can offer a proposal. Only the writer can apply it in a single undoable change.

A live compatibility exercise with Pi 1.6.0 completed both a two-turn insertion and a three-turn read and revision with native tool results. A repeated write using a stale table reference failed the whole offline candidate. Use the operator-approved versioned base exactly, with the credential bound outside the WebView. A successful HTTP status cannot establish a complete response. Require the validated stream, matching terminal event and an error-free tool history.

## Consequences

This preserves Pi's tool protocol and the existing formatting and delivery pipeline. It avoids a second agent loop and direct mutation of serialized documents. The Next distribution needs its own sidecar entry point, tested dependency set and documented runtime requirements. The two applications can evolve independently, so fixes to the ported process and transport logic need explicit review in both. Provider compatibility requires a real tool round trip. Offline contract tests remain independent of credentials and model availability.

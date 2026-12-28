# ADR-0020: Independent OneDoc Next desktop and versioned snapshots

- **Status:** Accepted
- **Date:** 2026-12
- **Related Specifications:** [OneDoc Next](../../onedoc-next/README.md) and [product requirements](../../onedoc-next/MVP.md)

## Context

Writers need to apply reusable styles to new content and deliver editable Word documents. The current desktop also owns source-preserving imports, shared templates and recovery data. A second application must be usable from its own source directory and safe to run alongside the current one.

## Decision

Keep OneDoc Next in a standalone directory with separate lockfiles, desktop identity, ports, WebView profile, storage and verification commands. Leave the existing launch commands and formats intact.

Use explicit, versioned JSON records for a semantic document and a separate style template. A document owns its images and embeds a copy of its effective template. Captions belong to their objects. Calculated labels stay outside authored text. Check format, version, structure and resource bounds before accepting input.

## Consequences

A document can retain its appearance even when a library entry changes. Inline base64 increases file size, so readers enforce byte and image limits. Native and frontend contracts require paired tests. Each app has to build and run independently, with separate desktop checks for storage isolation.

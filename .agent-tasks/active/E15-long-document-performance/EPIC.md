# E15 · Long-document performance investigation

## Decision scope

Use the former E14-T22 measurements to decide whether to integrate the long-document candidate now. Keep the original five-page academic report and 75-page tender separate from the four-document MVP. The deliverable is a decision and reproducible handoff. The performance implementation is deferred until there is a concrete need.

| Task | Depends on | Deliverable |
| --- | --- | --- |
| [E15-T01](./T01-spike-long-documents.md) | `E14` | `[spike]` Assess the existing measurements, preserve the candidate and record the integration decision |

## Exit criteria

Verify the candidate identity and its backup, distinguish reference navigation from editing, and record the decision and remaining gaps. Check the unchanged application against the [desktop acceptance protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md). Archiving this investigation confers no performance guarantee.

## Conditions for future implementation

Revisit this work only on demand. Start from current main and assess the retained changes against the intervening authoring work. Require supported editing of both intact inputs before measuring them. Apply the recorded budgets, selection correctness, privacy and fidelity checks. Verify the integrated candidate independently and repeat the desktop checks on the actual edits before considering release.

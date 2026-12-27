# E14-T23 · [test] Cover the MVP workflow and permission boundaries

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T36` · `task/E14-T23-workflow-regression`

## Outcome and scope

Use the smallest existing integration and contract suites that reproduce the four MVP jobs and the interactions found in T35 and T36. Use deterministic synthetic inputs. Keep private documents, live provider access, production fixes and desktop binaries outside this test change.

## Acceptance

- Cover unmarked save, one writing region, two regions around a fixed instruction, text and cell fills, keep or clear examples, and multiple documents from a reopened master. Preserve existing readers, established fixtures and ordinary E12 writing.
- Test manual and Agent changes against the same permissions, including rejected mixed writes, stale selections and proposals, undo, recovery, cancellation and interrupted publication. Assert that source, master and sibling instances remain unchanged.
- Assert safe refusal of embedded payloads, unresolved external dependencies and tampered snapshots. Check sample isolation, preserved shared resources, reflow and fixed-content ordering. Keep existing automated checks green without adding new long-document benchmarks.

Tier 0. Run targeted checks and a fresh `npm run verify`. Follow up any product defect in a focused change. Live desktop acceptance belongs to T24.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Translate the failure-prone steps from the two user exercises into minimal deterministic fixtures.
- **Decisions** — No performance candidate, 75-page fixture or live provider is required to run these automated tests.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T23.
- `2026-12-27` — Applied the hybrid authoring decision. Retained the existing acceptance evidence and original-file gates.
- `2026-12-27` — Applied the T32 offline inventory to the acceptance cases.
- `2026-12-27` — Replaced the six-original and performance prerequisites with regression checks for MVP use, protection and reuse.

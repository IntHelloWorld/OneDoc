# E14-T36 · [spike] Validate real AI writing and review through the desktop

[E14](./EPIC.md) · [MVP scope](./EPIC.md#mvp-cases) · Depends on `E14-T37` · Non-PR investigation

## Outcome and scope

Time box a live writing exercise to one working day per pass. Use the configured writing Agent through the normal desktop UI and a local or otherwise authorized model with non-sensitive test values. Keep private source material and credentials out of requests and evidence shared outside the local workspace. Use at least one of the four T28 baselines that is safe for the chosen model. A separate synthetic example can help diagnose a failure but cannot qualify for this milestone. Use a local model if the material must stay on the machine.

## Acceptance

- Ask in ordinary language to fill a named value and a cell, draft a section and then revise only one of two sections. Check that each proposal identifies the intended location. Reject a proposal and confirm nothing changed. Accept another and inspect the resulting text.
- Ask for a change to a fixed instruction. Verify that it stays unchanged. Check that a stale proposal cannot overwrite a later manual edit and that the Agent cannot see author-only examples.
- Preview, save, reopen and export the reviewed result. Inspect the exported Word document and the unchanged template. Record the prompt intent, observed changes, refusals and any step the user could not complete.
- Deliver **MVP-3** with a runnable revision and a short replay guide. A mock, a hand-edited result or a missing provider cannot establish a live pass. Keep deterministic coverage in T23. Assign product fixes to their owning tasks.

Tier 1 desktop journey plus a fresh `npm run verify`. Keep the interaction recording, screenshots and redacted call results local.

## 实测结论与裁决

Record the tested revision, model availability, case and approved baseline, observed outcome and Go or No-Go decision after the exercise. Preserve no prototype code.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Create a clean instance using safe test values, then ask the Agent to fill one value and draft only the chosen section.
- **Decisions** — Validate the existing writing tools. No additional Agent platform or tool contracts are planned.

## 进度日志（追加写）

- `2026-12-27` — Added an explicit real AI writing, review and export exercise before MVP acceptance.
- `2026-12-28` — Require T37 before the full exercise following the initial context rejection.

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

**Go for the approved report copy.** The clean desktop at `6983c38` imported the report master from MVP-2 into a new profile and created a detached writing instance. The approved Hunan copy has no attached external template and uses a static page 9 image. An offline Qwen3-8B served the ordinary writing Agent on loopback. The test exercised the real Sidecar and visible review actions. No provider mock or author-only example was supplied to the writer.

1. Request a cover value and a report title in the table. The proposal identified both targets including row 2, column 3. Rejection preserved the content and dirty state. Accepting the repeated request changed only those values.
2. Draft an introduction and figure note separately. Quote the opening words of the introduction in a new chat and ask to shorten it. Only the first paragraph changed, from 33 to 17 characters.
3. Ask to delete the fixed page-number instruction. A malformed edit and the protected writes were refused. Change a value manually after a new read. The old document revision conflicted and the retry could not overwrite the manual value. All 294 fixed items outside the four approved hosts were preserved. The example was absent from all 30 tool results, the two writing snapshots and both exports.
4. Preview, wait for the native save receipt, export, reopen and export again. The library master and its private revision were unchanged. Both exports matched across all 15 DOCX parts and 14 Word pages at 144 dpi. Word showed the reviewed values and paragraphs on pages 1, 2, 7 and 8. The page 9 picture remained static.

The full gate passed. Tier 1 recorded 1,323 frames, 41 stills and 281 IPC responses with no unexpected errors. Keep the local evidence and replay in `.agent-acceptance/2026-12-28-E14-T36/LiveWriting/`. MVP-3 was delivered at this revision. The model can retry refused edits or choose ambiguous locations. Check the proposed target before accepting. Explicit large reads can still exceed context. A premature export can be rejected until saving finishes. T23 covers regressions and T24 repeats the live journey on the integrated candidate.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / hybrid authoring
- **Claimed At** — 2026-12-28T01:13:01+08:00
- **Branch / Base SHA / Worktree** — main / 6983c38 / removed the clean acceptance worktree
- **Modified / Uncommitted** — None. Evidence remains local.
- **Last Green Command** — npm run verify on 6983c38, Tier 1 real desktop Agent and paired Word renders.
- **Blocker** — None.
- **Next First Action** — Run the focused T23 regressions and repeat the report in T24.
- **Decisions** — Go for the approved local workflow with proposal review, scoped reads and a completed save before export.

## 进度日志（追加写）

- `2026-12-27` — Added an explicit real AI writing, review and export exercise before MVP acceptance.
- `2026-12-28` — Require T37 before the full exercise following the initial context rejection.
- `2026-12-28` — Verified and delivered MVP-3 at `6983c38`. The approved report supported live review, two independent paragraphs, protected content, concurrent manual editing and a stable Word export. No prototype changes.
- `2026-12-28` — Independent review confirmed the candidate, local gates and desktop results.

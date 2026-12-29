# E17-T01 · [spike] Validate a real Pi tool round trip

[E17](./EPIC.md) · [Design](../../../onedoc-next/WRITING_AGENT.md) · Depends on `E16`

## Question

Can the requested provider use the original Pi runtime to inspect a document, act on the returned data and finish a valid multi-step edit? The earlier 18 XML/JSON requests exercised single completions. No working agent loop or provider compatibility can be inferred from them.

## Exercise

Timebox the initial investigation to one focused session. Use a disposable local harness with the original pinned Pi packages, custom routing code and host bridge. No product implementation, UI change or committed harness. Stub only the document host with synthetic in-memory blocks. Use Pi's real `Agent` and native calls. Keep the unmodified legacy application isolated.

- Read `.agent-test-resources/E17/pi-provider.md` on the operator machine for the exact approved base and `deepseek-v4.1-flash` profile. If absent, obtain the operator binding before any external request. Use `OPENAI_API_KEY` only for that destination. Do not display or save the value. Skip network access when it is missing. Never probe alternatives or append `/v1` by guesswork.
- Inspect request construction with a local fake and dummy key first. Check the path, model, tool schemas, streamed call fragments, result correlation and no credential echo. Enforce the [provider boundary](../../../onedoc-next/WRITING_AGENT.md#provider-and-data-boundary) before a live call.
- Run two small live cases. First request headings, a paragraph and a table from supplied facts using `insert_blocks`. Then give a report with a second identical count and a separate conclusion. Give the target payment pass count of `43` explicitly. Withhold old counts, denominators, rates, coordinates and handles so the agent must use tool observations. Require a read, a subsequent tool call using the observation, a single `set_cells` operation for the pass count and rate, and an updated conclusion. Compare the staged result with the expected report in the [writing session](../../../onedoc-next/WRITING_AGENT.md#a-writing-session).
- Run a deterministic failure case in which two calls in the same model response use the same table reference. The second call must reject the revision consumed by the first. Confirm the harness discards all staged changes even if Pi subsequently emits success. No model request is needed for that failure case.

## Decision rule

Go requires both live cases to complete with Pi native calls, a successful terminal event, exact target values, unchanged controls and no scope violation or manual repair. Confirm that the client can bound requests and handle cancellation. Record the exact package versions, adapter, route suffix, tool order, turns, timing, available input and output token counts and any failed attempts. Mark missing usage as unavailable. Keep raw secrets and request bodies out of evidence.

Record No-Go for an observed protocol incompatibility or unreliable tool execution against those conditions. Identify the failing boundary and revise downstream tasks before proceeding. An unavailable key, missing operator binding or unreachable service is an unresolved dependency, never evidence that the model lacks tools.

## 实测结论与裁决

**Go for the operator-confirmed profile.** On Windows with Node `24.15.0`, the original `custom-endpoint` router, `HostToolBridge` and sequential Pi Agent ran the two synthetic cases. The locked versions were `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai` and `@earendil-works/pi-schema` at `1.6.0` and `openai` at `7.59.0`. The `openai-completions` adapter appended `/chat/completions` to an explicitly confirmed base ending in `/v1`. All five accepted HTTP responses were event streams identifying `deepseek-v4.1-flash`. Both runs ended once with `stop`, every host result matched its call, and no manual edit was needed.

| Live case | Turns and tool order | Elapsed | Reported input / output tokens |
| --- | --- | --- | --- |
| Generate | 1. `insert_blocks` 2. stop | 6,323 ms | 1,743 / 192 |
| Revise | 1. `read_blocks` 2. `edit_table` then `edit_text` 3. stop | 10,210 ms | 3,310 / 377 |

The first case inserted the specified headings, prose and rectangular table. The second received only the requested new count. It observed fresh references, changed payment row 3 from `40` to `43` and `80%` to `86%` in one `set_cells` call, and revised the separate conclusion. The denominator stayed `50`. The other row, an unrelated `40`, the intervening image, its caption and the template were unchanged. The original document never changed.

The first unversioned attempt at each case returned HTTP 200 in 1,433 ms and 800 ms respectively. Both stopped in the local media or missing-body check before Pi parsed an event. One request each, zero tools, usage unavailable. Those attempts do not establish what the response body contained. The operator then confirmed the versioned base. A corrected check let the native parser inspect bounded bytes without relying on the media label. No destination was inferred or retried automatically.

The offline exercise passed 28 Pi scenarios, 12 pre-send rejection cases and five host tests. Two `edit_table` calls sharing one reference in the same response staged one edit, rejected the second with `STALE_REF` and discarded the candidate even after Pi emitted `stop`. Cancellation during fetch and host execution, late cancellation, interrupted responses, argument coercion, split credential echoes and repeated IDs all failed closed. Keep the proposed 8-turn, 16-call, 180-second run and 60-second host limits. The spike additionally capped each serialized request at 64 KiB, each streamed response at 1 MiB and requested at most 2,048 output tokens per turn. These small cases do not establish a provider context-window maximum.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E17 provider exercise
- **Claimed At** — `2026-12-29T22:15:26+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a0710ae` / `E:/Projects/OneDoc`
- **Modified / Uncommitted** — Task records only. No prototype code lands.
- **Last Green Command** — `npm run verify` in both projects and two measured live exercises.
- **Blocker** — None.
- **Next First Action** — Port the isolated runtime in E17-T02 and verify the shipped resource layout.
- **Decisions** — Go for the confirmed base and model with native Pi calls and host-side rollback.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T01. Planning only.
- `2026-12-29` — Go on `a0710ae`. Two live cases, the deterministic rollback exercise and independent review passed. Updated T02 and T03. Both `npm run verify` gates passed. The first root run hit a temporary-file error in the existing concurrent credential test, which passed three isolated repeats and the full rerun.

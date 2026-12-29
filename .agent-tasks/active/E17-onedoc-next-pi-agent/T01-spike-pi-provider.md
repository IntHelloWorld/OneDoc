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

Reserved for the measured result and Go or No-Go decision after the exercise. No live compatibility claim is made during planning.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Read the local provider note and confirm that the operator can supply the requested secret to the intended process without exposing it.
- **Decisions** — Pi owns the tool loop. A scripted JSON decision loop cannot establish compatibility.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T01. Planning only.

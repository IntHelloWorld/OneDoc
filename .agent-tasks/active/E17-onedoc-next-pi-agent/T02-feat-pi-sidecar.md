# E17-T02 · [feat] Port the isolated Pi runtime and provider

[E17](./EPIC.md) · [Design](../../../onedoc-next/WRITING_AGENT.md) · Depends on `E17-T01`

## Deliverable

Port a working subset of the original Sidecar and Rust supervisor into Next. From the Next settings panel, the writer can explicitly check the configured Pi connection with a synthetic message and cancel it. Expose document tools only as their host implementations land. Carry the T01 decision into the design and resolve the proposed ADR during implementation review.

## Validated binding

Use the [measured profile and limits](./T01-spike-pi-provider.md). The operator supplies the complete versioned base outside the WebView. Preserve that base path exactly and append only the adapter suffix. Never try alternative paths. Check actual event framing, declared model identity when present, and the final stop reason. A 200 status alone does not complete a check. Do not export the operator's hostname or credential to tracked fixtures, browser storage or diagnostics.

## Scope

- Bring across `server.ts`, the relevant `runtime.ts` and `runtimeConfig.ts` paths, JSONL transport, provider isolation and the matching tests. Pin the validated Pi versions. Port `pi_sidecar` start, stop, exit and instance checks. Use Next-owned commands and an independent package, lockfile, protocol and artifact path. Include the sidecar build, type checks, runtime tests and RPC smoke test in the Next verification and release instructions.
- Preserve acknowledgement correlation, configuration revision fencing, immutable model binding and abort. Extend the terminal event with an explicit validated stop reason and cumulative tool error flag. Limit frame sizes, reject malformed envelopes and settle in-flight requests on process exit. Use the original `runtime`, `protocol`, `transport`, routing, configure-race, acknowledgement and Rust process tests as migration sources.
- Implement the operator-bound provider, secret isolation and safe diagnostics from the [provider design](../../../onedoc-next/WRITING_AGENT.md#provider-and-data-boundary). Isolate the empty credential store. Remove the legacy dummy-key behavior from this path. Ensure redirects, arbitrary endpoint overrides, global credential stores and unrelated environment settings cannot redirect requests or credentials.

## Acceptance

- In an isolated Next copy, exercise a connection check and cancel in the real app. Test development and release launches, paths with spaces, repeated starts, child exit, restart and shutdown. Run alongside the original app and prove different child paths, instance identities and data roots.
- Local doubles cover unavailable credentials, changed host, invalid TLS route settings, credential echoes across chunks, oversize replies, bad acknowledgements and late replies. No real key in automated tests. Missing Node or entry files leave manual writing, saved documents and the existing assistant usable.
- Verify the actual resource layout and document how a standalone copy supplies the Next sidecar. Do not depend on a parent directory, old process override or built output from the original app.

Follow the [shared verification and exit criteria](./EPIC.md#verification-and-exit).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Review the compatibility verdict and inventory the original runtime, route and supervision tests before porting the smallest working subset.
- **Decisions** — Reuse the original Pi and process paths with Next-owned entry resolution and an explicitly bound custom provider.

## 进度日志（追加写）

- `2026-12-29` — Defined scope and acceptance for E17-T02. Planning only.

# ADR-0006: Agent Backend Selection, Pi Agent Sidecar & Three-Channel Authentication

- **Status:** Accepted (Amended — 2026-11)
- **Legacy ID:** Originally `docs/DESIGN_DECISIONS.md` ADR-006

---

## Context

In early prototypes, OneDoc relied on a lightweight frontend `agentEngine.ts` paired with Rust `llm_proxy.rs`, which only supported OpenAI-compatible HTTP endpoints and lacked long-document context compaction and mid-run steering.

Evaluating `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai` revealed a critical bundling constraint: `pi-ai` depends heavily on Node-native HTTP and cloud SDK packages (`undici`, `http-proxy-agent`, `@aws-sdk/client-bedrock-runtime`, etc.), while `pi-coding-agent` bundles terminal-oriented native packages (`pi-tui`, `quickjs-wasi`, `@silvia-odwyer/photon-node`). Therefore:
1. Full `pi-ai` cannot be bundled into the Vite WebView frontend bundle.
2. Document-focused OneDoc has no need for terminal Bash/TUI dependencies and is best served by composing only the core agent and AI layers.

## Decision

Adopt **Option A (Tauri Sidecar + JSON-Line RPC)** built on `@earendil-works/pi-agent-core@1.6.0` and `@earendil-works/pi-ai@1.6.0` (`builtinModels` catalog + `CredentialStore` subscription login):

- **Isolated Pi Sidecar Service ([agent-sidecar/](../../agent-sidecar/)):**
  - [credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts) implements Pi's `CredentialStore`, persisting OAuth tokens, refresh tokens, and API keys to `$PI_CODING_AGENT_DIR/auth.json` (default `~/.pi/agent/auth.json`; `%USERPROFILE%\.pi\agent\auth.json` on Windows) via per-provider async mutex serialization and atomic temp-rename writes—sharing login state seamlessly with native `pi` CLI.
  - [authManager.ts](../../agent-sidecar/src/authManager.ts) drives `models.login(providerId, authType, interaction, { agentName: "OneDoc" })`, translating `auth_url`, `device_code`, progress events, and `select` / `manual_code` / `text` / `secret` prompts over JSONL RPC while racing `prompt.signal` (emitting `auth_prompt_cancelled` when a localhost callback completes ahead of manual input).
  - [streamRouter.ts](../../agent-sidecar/src/streamRouter.ts) mounts all **43 built-in providers** via `builtinModels({ credentials: credentialStore })` (including **9 OAuth subscription providers:** `anthropic`, `openai`, `openai-codex`, `github-copilot`, `kimi-coding`, `xai`, `openrouter`, `meta`, `radius`, plus 34 API Key / Token Plan providers such as `deepseek`, `google`, and `qwen-token-plan-cn`) and isolates custom/Ollama endpoints in `"custom-endpoint"` via `syncCustomProvider()`. Built-in calls omit overriding `options.apiKey` (and `Agent` omits `getApiKey`) so `pi-ai`'s internal `applyAuth()` handles OAuth token refresh automatically.
  - [server.ts](../../agent-sidecar/src/server.ts) runs `@earendil-works/pi-agent-core@1.6.0`'s `Agent` state machine with `steer()`, `followUp()`, `abort()`, and `transformContext` automatic context compaction.
  - [tools.ts](../../agent-sidecar/src/tools.ts) initially exposed 9 semantic document tools bridged via `HostToolBridge` (`tool_call_request` / `tool_call_result`), avoiding duplication of Zustand state or the Rust OOXML compiler inside Node.
  - [sessionStore.ts](../../agent-sidecar/src/sessionStore.ts) appends multi-turn session history as JSONL files under `<workspace>/.onedoc/sessions/`.
- **Rust Process Supervision & Safe Browser Launch ([pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) / [lib.rs](../../src-tauri/src/lib.rs)):** Launches `node agent-sidecar/dist/server.js` silently (`CREATE_NO_WINDOW` on Windows), bridges `stdin`/`stdout` JSONL frames with clean exit teardown, and launches OAuth login URLs via `open_external_url` (`http://`/`https://` whitelist passed through an environment variable to hidden PowerShell `Start-Process` to prevent command injection or `&`/`=` truncation).
- **Frontend Config Compatibility & Auto-Adoption ([useAppStore.ts](../../src/store/useAppStore.ts) / [agent/index.ts](../../src/lib/agent/index.ts)):** Routes desktop traffic via `providers_catalog` and `mode: "builtin" | "custom"`, automatically adopting an already signed-in subscription from `~/.pi/agent/auth.json` when no legacy selection exists, while retaining a `fetch` SSE path in browser preview mode for offline UI testing.

## Consequences

- **Benefits:** Reuses existing Claude Pro/Max, ChatGPT Plus/Pro & Codex, GitHub Copilot, and Kimi Code subscriptions or local `pi` CLI credentials with zero extra login while preserving streamed reasoning, mid-run `steer()`, context compaction, JSONL session persistence, and deterministic Rust OOXML compilation.
- **Costs & Future Packaging:** Runtime currently relies on host `node`; a future packaging milestone can bundle a self-contained runtime via Node SEA / `pkg` / embedded Node binary as a Tauri external binary to remove the host Node prerequisite.

---

## Amendments

- **2026-11 (Live Architecture — Single-Source Protocol, Three-Channel Auth & Cross-Process Locking):**
  1. **Single-source protocol & 15 Agent tools:** RPC types and all **15 Agent tool contracts** moved to [agent-sidecar/src/protocol/](../../agent-sidecar/src/protocol/index.ts) (`@onedoc/agent-protocol`), shared unidirectionally by Sidecar and frontend with explicit boolean `isError` propagation; Sidecar orchestration moved out of `server.ts` into testable [runtime.ts](../../agent-sidecar/src/runtime.ts).
  2. **Three-channel isolation & immutable contexts:** Routing upgraded from `builtin | custom` to strict three-channel `oauth | apikey | custom` (with legacy `"builtin"` migrated on first catalog arrival). `streamRouter.ts` retired shared mutable `syncCustomProvider()` in favor of isolated `createChannelRegistries`, per-request frozen `CustomRequestContext`, and `WeakMap<Model, BoundExecutionChannel>`.
  3. **Cross-process locks & distributed consistency:** Credential persistence moved into `agent-sidecar/src/credentials/` using Pi-CLI-compatible `proper-lockfile` directory locks (3s heartbeat, `ino`/`mtime` ownership checks, `ELOCKSTALE` safety against blind `rmdir`, and Windows private-DACL atomic replacement). RPC added `requestId` ACKs + bounded reconciliation, `expectedInstanceId` process fencing, and monotonic `configRevision` / `maxSeenConfigRevision` epochs (see [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) and [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)).
  4. **Unbundled host `node` baseline:** Host `node` dependency remains documented as an Out-of-Scope Known Limitation in [ADR-0010](./0010-security-boundaries-and-image-policy.md).

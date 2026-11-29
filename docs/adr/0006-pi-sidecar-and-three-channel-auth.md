# ADR-0006：Agent 后端选型与 Pi Agent Sidecar 落地架构（已实施：方案 A）

- **Status**: Accepted（Amended — 2026-11）
- **历史编号**：原 `docs/DESIGN_DECISIONS.md` ADR-006

---

### 演进背景
在原型初期，OneDoc 曾采用前端 `agentEngine.ts` + Rust `llm_proxy.rs` 的轻量直连方案，仅支持 OpenAI 兼容协议且缺乏长文档会话压缩与途中纠偏机制。

### 关键兼容性约束：为什么不直接在 WebView 中打包 `pi-coding-agent`？
经核验 npm 包依赖树，`pi-ai` 底层重度依赖 Node 生态的 HTTP 与云 SDK（如 `undici`、`http-proxy-agent`、`@aws-sdk/client-bedrock-runtime` 等），而 `pi-coding-agent` 还捆绑了面向编程终端的 `pi-tui`、`quickjs-wasi`、`@silvia-odwyer/photon-node` 等本地重依赖。因此：
1. 不能将 `pi-ai` 全量打入 Vite WebView 前端包；
2. 对于专注文档编辑的 OneDoc 而言，也无需把编程终端的 Bash/TUI 工具引入桌面应用，直接基于核心层组合最为精简。

### 最终决策：基于 `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai` 的独立 Sidecar + 双向 JSONL RPC + 原生 OAuth 订阅凭据体系
OneDoc 最终采纳 **方案 A（Tauri Sidecar + JSON-Line RPC）**，并原生接入 `@earendil-works/pi-ai@1.6.0` 的 `builtinModels` 目录与 `CredentialStore` 订阅登录体系，工程结构如下：
- **独立的 Pi Sidecar 服务（[agent-sidecar/](../../agent-sidecar/)）**：
  - [credentials/fileCredentialStore.ts](../../agent-sidecar/src/credentials/fileCredentialStore.ts) 实现 Pi 的 `CredentialStore` 接口，将 OAuth Token、Refresh Token 与 API Key 原子持久化到 `$PI_CODING_AGENT_DIR/auth.json`（默认 `~/.pi/agent/auth.json`，Windows 下为 `%USERPROFILE%\.pi\agent\auth.json`），使用按服务商粒度串行化的异步互斥锁与临时文件原子替换（temp-rename），天然与原生 `pi` CLI 共享订阅登录态。
  - [authManager.ts](../../agent-sidecar/src/authManager.ts) 驱动 `models.login(providerId, authType, interaction, { agentName: "OneDoc" })`，将 OAuth 授权链接（`auth_url`）、设备码（`device_code`）、进度事件以及 `select` / `manual_code` / `text` / `secret` 等交互式提问映射为 JSONL RPC 事件，并竞态监听 `prompt.signal`（当本地 localhost 回调先行完成时自动向前端发出 `auth_prompt_cancelled` 退出手动输入等待）。
  - [streamRouter.ts](../../agent-sidecar/src/streamRouter.ts) 基于 `builtinModels({ credentials: credentialStore })` 挂载全部 **43 家内置服务商**（含 **9 家 OAuth 订阅登录**：`anthropic` / Claude Pro/Max、`openai` / ChatGPT 订阅、`openai-codex` / ChatGPT Plus/Pro、`github-copilot`、`kimi-coding`、`xai` / SuperGrok/X、`openrouter`、`meta`、`radius`，以及 `deepseek`、`google`、`qwen-token-plan-cn` 等 34 家 API Key / Coding Token Plan 服务商），并通过 `syncCustomProvider()` 将用户自定义接口与本地 Ollama 隔离在 `"custom-endpoint"`；调用 `piModels.streamSimple()` 时对内置服务商刻意**不传入**覆盖性的 `options.apiKey`（`Agent` 构造也不传 `getApiKey`），确保 `pi-ai` 内部的 `applyAuth()` 能正确使用并自动续期 OAuth 凭据。
  - [server.ts](../../agent-sidecar/src/server.ts) 基于 `@earendil-works/pi-agent-core@1.6.0` 的 `Agent` 状态机，接入 `steer()`、`followUp()`、`abort()` 与 `transformContext` 自动上下文压缩。
  - [tools.ts](../../agent-sidecar/src/tools.ts) 注册 9 个文档语义工具，通过 `HostToolBridge` 发出 `tool_call_request` 并等待宿主返回 `tool_call_result`，从而无需把 Zustand 状态树和 Rust OOXML 编译器复制到 Node 进程中。
  - [sessionStore.ts](../../agent-sidecar/src/sessionStore.ts) 将多轮记录以 JSONL 追加落盘至 `<workspace>/.onedoc/sessions/`。
- **Rust 进程监管与安全外链唤起（[pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) / [lib.rs](../../src-tauri/src/lib.rs)）**：在 Windows 下以 `CREATE_NO_WINDOW` 静默拉起 `node agent-sidecar/dist/server.js`，负责 `stdin/stdout` JSONL 双向转发与退出零残留清理；同时通过 `open_external_url`（仅放行 `http://` / `https://` 并经环境变量传参给隐藏 PowerShell `Start-Process`）安全唤起系统浏览器完成 OAuth 授权，避免 `&` / `=` 等查询参数引发命令行注入或截断。
- **前端配置兼容与自动继承（[useAppStore.ts](../../src/store/useAppStore.ts) / [agent/index.ts](../../src/lib/agent/index.ts)）**：桌面端优先根据 `providers_catalog` 与 `mode: "builtin" | "custom"` 路由；当本地尚无旧版配置而 `~/.pi/agent/auth.json` 已存在已登录订阅服务商时，OneDoc 会在启动收到服务商目录后自动继承选用该服务商，无需重复登录；纯浏览器预览模式下保留 `fetch` SSE 回退路径以便离线 UI 调试。

### 权衡与后续演进
- **收益**：用户可直接复用 Claude Pro/Max、ChatGPT Plus/Pro & Codex、GitHub Copilot、Kimi Code 等既有订阅额度，或零配置共享本机 `pi` CLI 的登录凭据，同时完整保有 Thinking 推理流展示、途中 `steer()` 引导纠偏、长文档上下文压缩、JSONL 会话持久化与本地 Rust OOXML 编译确定性。
- **代价与 Phase 2 优化**：开发/运行期当前依赖宿主环境中的 `node` 命令；Phase 2 可进一步通过 Node SEA / pkg / 内嵌精简版 Node 二进制将其打包为 Tauri 外部二进制 Sidecar，彻底消除用户机器的 Node 安装门槛。

---

## 修订记录（Amendment）

- **2026-11（Phase 2 协议单源化、三通道鉴权与跨进程并发加固）**：
  1. **协议与 15 工具单源收口**：Phase 2 将 RPC 类型与全量 **15 个 Agent 工具契约**抽出至 [agent-sidecar/src/protocol/](../../agent-sidecar/src/protocol/index.ts)（`@onedoc/agent-protocol`），由 Sidecar 与前端共同消费，并实现真实布尔 `isError` 透传；同时将 Sidecar 主逻辑从 `server.ts` 拆出至可注入测试的 [runtime.ts](../../agent-sidecar/src/runtime.ts)。
  2. **三通道鉴权隔离与无共享自定义上下文**：接入模式由早期二元 `builtin | custom` 升级为严格三通道 `oauth | apikey | custom`（历史 `"builtin"` 仅在首次目录到达后迁移）；`streamRouter.ts` 废弃共享可变 `syncCustomProvider()`，改用按通道隔离的 `createChannelRegistries`、每次请求独立冻结的 `CustomRequestContext` 及 `WeakMap<Model, BoundExecutionChannel>` 不可变绑定。
  3. **跨进程文件锁与分布式一致性**：凭据存储已模块化为 `agent-sidecar/src/credentials/`（`fileCredentialStore` / `lockManager` / `atomicReplace*` / `pathAndSchema`）并升级为 Pi CLI 兼容 `proper-lockfile` 跨进程目录锁（心跳续租 3s、所有权 `ino`/`mtime` 校验、拒绝不安全过期锁自动 `rmdir`、Windows 私有 DACL 原子替换）；RPC 层全面引入 `requestId` ACK + 未知提交核对、`expectedInstanceId` 防误写/防自动重启栅栏，以及 `configRevision` / `maxSeenConfigRevision` 单调代次锁（详见 [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) 与 [AGENT_TOOLS_AND_LINTER.md](../specs/AGENT_TOOLS_AND_LINTER.md)）。
  4. **未打包宿主 `node` 基线**：Sidecar 仍依赖宿主 `node` 运行且尚未打入桌面安装包，已作为范围外已知基线正式登记于 [ADR-0010](./0010-security-boundaries-and-image-policy.md)。

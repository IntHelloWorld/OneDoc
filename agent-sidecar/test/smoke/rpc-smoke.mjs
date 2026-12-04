import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { validateToolArguments } from "@earendil-works/pi-ai";
import {
  appendSessionMessages,
  deleteSession,
  listSessions,
  loadSession,
  saveSessionMeta,
} from "../../dist/sessionStore.js";
import { createOneDocTools, HostToolBridge } from "../../dist/tools.js";

const EXPECTED_TOOLS = [
  "od_tree",
  "od_read",
  "od_search",
  "od_edit",
  "od_write",
  "inspect_style_profile",
  "list_workspace_files",
  "read_workspace_file",
  "search_workspace",
  "update_style_profile",
  "lint_document",
  "inspect_docx_structure",
  "patch_existing_docx",
  "export_docx",
  "export_pdf",
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, "..", "..", "dist", "server.js");

// Use an isolated temporary auth directory and temp workspace so tests never mutate user files
const tmpPiDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-pi-auth-"));
const tmpWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-pi-ws-"));

const child = spawn(process.execPath, [serverEntry], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    PI_CODING_AGENT_DIR: tmpPiDir,
    ANTHROPIC_AUTH_TOKEN: "sk-smoke-env-token",
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    DEEPSEEK_API_KEY: "",
    GEMINI_API_KEY: "",
  },
});

let stderrBuf = "";
child.stderr.on("data", (d) => {
  stderrBuf += d.toString();
});

const rl = readline.createInterface({ input: child.stdout });
const events = [];
const waiters = [];

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const ev = JSON.parse(trimmed);
  events.push(ev);
  while (waiters.length > 0) {
    const idx = waiters.findIndex((w) => w.pred(ev));
    if (idx === -1) break;
    const [w] = waiters.splice(idx, 1);
    w.resolve(ev);
  }
});

function waitForEvent(pred, label, timeoutMs = 8000) {
  const existing = events.find(pred);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for ${label}. stderr=${stderrBuf}`));
    }, timeoutMs);
    waiters.push({
      pred,
      resolve: (ev) => {
        clearTimeout(timer);
        resolve(ev);
      },
    });
  });
}

function send(cmd) {
  child.stdin.write(`${JSON.stringify(cmd)}\n`);
}

try {
  // Verify all 15 tool definitions compile cleanly against pi-schema and exclude Excel/CSV & legacy JSON tools
  const builtTools = createOneDocTools(new HostToolBridge());
  assert.equal(builtTools.length, 15);
  assert.deepEqual(
    builtTools.map((t) => t.name),
    EXPECTED_TOOLS
  );
  for (const t of builtTools) {
    assert.ok(!/excel|xlsx|csv/i.test(t.name));
    assert.ok(!/excel|xlsx|csv/i.test(t.description));
  }
  const searchTool = builtTools.find((t) => t.name === "od_search");
  validateToolArguments(searchTool, {
    type: "toolCall",
    id: "tc-val-search",
    name: "od_search",
    arguments: { query: "总体目标", regex: false, caseSensitive: false, maxResults: 10 },
  });
  const editTool = builtTools.find((t) => t.name === "od_edit");
  validateToolArguments(editTool, {
    type: "toolCall",
    id: "tc-val-edit",
    name: "od_edit",
    arguments: {
      summary: "批量更新两处段落",
      sectionId: "s1",
      expectedRevision: "rev_0123456789ab",
      edits: [
        { oldText: "<p>旧文</p>", newText: "<p>新文</p>" },
        { startLine: 12, endLine: 13, newText: "<p>行号替换</p>" },
      ],
    },
  });
  const patchTool = builtTools.find((t) => t.name === "patch_existing_docx");
  validateToolArguments(patchTool, {
    type: "toolCall",
    id: "tc-val-1",
    name: "patch_existing_docx",
    arguments: {
      sourcePath: "a.docx",
      operations: [{ op: "replace_paragraph", paragraphIndex: 0, newText: "hi" }],
    },
  });

  const ready = await waitForEvent((e) => e.type === "ready", "ready");
  assert.equal(ready.version, "1.6.0");
  assert.equal(ready.tools.length, 15);
  assert.deepEqual(ready.tools, EXPECTED_TOOLS);

  // Initial providers catalog
  const catalog = await waitForEvent(
    (e) => e.type === "providers_catalog",
    "providers_catalog"
  );
  assert.ok(catalog.providers.length >= 40, "Expected >= 40 built-in providers");
  assert.ok(catalog.authFilePath.startsWith(tmpPiDir));
  const oauthIds = catalog.providers.filter((p) => p.hasOAuth).map((p) => p.id);
  for (const expected of [
    "anthropic",
    "openai",
    "openai-codex",
    "github-copilot",
    "kimi-coding",
  ]) {
    assert.ok(oauthIds.includes(expected), `Missing OAuth provider: ${expected}`);
  }

  // Env var detection must stay strictly isolated from OAuth login state
  const anth = catalog.providers.find((p) => p.id === "anthropic");
  assert.equal(anth.oauthAuthenticated, false);
  assert.equal(anth.hasStoredApiKey, false);
  assert.equal(anth.envApiKeySource, "ANTHROPIC_AUTH_TOKEN");
  assert.equal(anth.ambientAuthSource, undefined);
  assert.equal(anth.apiKeyAuthenticated, true);
  assert.equal("apiKeySource" in anth, false);
  assert.ok(Array.isArray(anth.oauthModels) && anth.oauthModels.length > 0);
  assert.ok(Array.isArray(anth.apiKeyModels) && anth.apiKeyModels.length > 0);

  events.length = 0;
  send({
    type: "test_connection",
    requestId: "smoke-oauth-iso",
    mode: "oauth",
    provider: "anthropic",
    api: "anthropic-messages",
    baseUrl: "",
    apiKey: "",
    model: "claude-sonnet-4-5",
  });
  const oauthIsoRes = await waitForEvent(
    (e) =>
      e.type === "test_connection_result" &&
      e.requestId === "smoke-oauth-iso",
    "oauth isolation test"
  );
  assert.equal(oauthIsoRes.ok, false);
  assert.match(oauthIsoRes.message, /OAuth|订阅账号/);

  // Test set_api_key with requestId ACK -> persists to auth.json and flips apiKeyAuthenticated=true
  events.length = 0;
  send({
    type: "set_api_key",
    requestId: "req-set-key-ds",
    providerId: "deepseek",
    apiKey: "sk-smoke-123",
  });
  const [setKeyAck, afterKey] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-set-key-ds",
      "ack set_api_key"
    ),
    waitForEvent(
      (e) => e.type === "providers_catalog",
      "catalog after set_api_key"
    ),
  ]);
  assert.equal(setKeyAck.ok, true);
  assert.equal(setKeyAck.command, "set_api_key");
  assert.equal(setKeyAck.data.committed, true);
  assert.equal(setKeyAck.data.catalogRefreshed, true);
  const ds = afterKey.providers.find((p) => p.id === "deepseek");
  assert.equal(ds.hasStoredApiKey, true);
  assert.equal(ds.hasStoredConfig, false);
  assert.equal(ds.apiKeyAuthenticated, true);
  assert.equal(ds.oauthAuthenticated, false);
  for (const deadField of [
    "authenticated",
    "authType",
    "authSource",
    "oauthLabel",
    "isSubscription",
    "apiKeySource",
  ]) {
    assert.equal(deadField in ds, false, `Unexpected dead field ${deadField}`);
  }
  assert.ok(fs.existsSync(path.join(tmpPiDir, "auth.json")));

  // set_api_key on OAuth-only provider must return error ACK (ok: false)
  events.length = 0;
  send({
    type: "set_api_key",
    requestId: "req-set-key-codex-err",
    providerId: "openai-codex",
    apiKey: "sk-invalid",
  });
  const badKeyAck = await waitForEvent(
    (e) =>
      e.type === "command_result" && e.requestId === "req-set-key-codex-err",
    "ack invalid set_api_key"
  );
  assert.equal(badKeyAck.ok, false);
  assert.match(badKeyAck.error, /API Key/);

  // Scoped logout with mismatched authType must leave stored API key untouched and report type_mismatch in ACK
  events.length = 0;
  send({
    type: "logout",
    requestId: "req-logout-mismatch",
    providerId: "deepseek",
    authType: "oauth",
  });
  const [mismatchAck, afterWrongScopeLogout] = await Promise.all([
    waitForEvent(
      (e) =>
        e.type === "command_result" && e.requestId === "req-logout-mismatch",
      "ack mismatched logout"
    ),
    waitForEvent(
      (e) => e.type === "providers_catalog",
      "catalog after mismatched authType logout"
    ),
  ]);
  assert.equal(mismatchAck.ok, true);
  assert.deepEqual(mismatchAck.data, {
    removed: false,
    reason: "type_mismatch",
    committed: true,
    catalogRefreshed: true,
  });
  const dsStillHasKey = afterWrongScopeLogout.providers.find(
    (p) => p.id === "deepseek"
  );
  assert.equal(dsStillHasKey.hasStoredApiKey, true);
  assert.equal(dsStillHasKey.apiKeyAuthenticated, true);

  // Scoped logout with matching authType clears credential and returns deleted ACK
  events.length = 0;
  send({
    type: "logout",
    requestId: "req-logout-match",
    providerId: "deepseek",
    authType: "api_key",
  });
  const [matchAck, afterLogout] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-logout-match",
      "ack matching logout"
    ),
    waitForEvent(
      (e) => e.type === "providers_catalog",
      "catalog after logout"
    ),
  ]);
  assert.equal(matchAck.ok, true);
  assert.deepEqual(matchAck.data, {
    removed: true,
    reason: "deleted",
    committed: true,
    catalogRefreshed: true,
  });
  const dsAfter = afterLogout.providers.find((p) => p.id === "deepseek");
  assert.equal(dsAfter.hasStoredApiKey, false);
  assert.equal(dsAfter.apiKeyAuthenticated, false);
  assert.equal(dsAfter.oauthAuthenticated, false);

  // M06: non-object JSON payloads must emit error (never crash or ok:true)
  for (const rawNonObj of ["null", "123", '"string-payload"', "[]"]) {
    events.length = 0;
    child.stdin.write(`${rawNonObj}\n`);
    const errEv = await waitForEvent(
      (e) => e.type === "error",
      `non-object error: ${rawNonObj}`
    );
    assert.match(errEv.error, /JSON 对象/);
  }

  // M06: unknown command with requestId MUST return command_result ok: false (NEVER ok: true!)
  events.length = 0;
  send({ type: "nonexistent_rpc_command", requestId: "req-unknown-cmd" });
  const unknownCmdAck = await waitForEvent(
    (e) => e.type === "command_result" && e.requestId === "req-unknown-cmd",
    "unknown command ack"
  );
  assert.equal(unknownCmdAck.ok, false);
  assert.equal(unknownCmdAck.command, "nonexistent_rpc_command");
  assert.match(unknownCmdAck.error, /未知或无效/);

  // M06: malformed known command (invalid field types) with requestId MUST return ok: false
  events.length = 0;
  send({ type: "delete_session", requestId: "req-bad-del-shape", sessionId: 42 });
  const badDelShapeAck = await waitForEvent(
    (e) => e.type === "command_result" && e.requestId === "req-bad-del-shape",
    "malformed delete_session ack"
  );
  assert.equal(badDelShapeAck.ok, false);
  assert.equal(badDelShapeAck.command, "delete_session");

  // Test configure oauth, apikey, custom, and legacy builtin modes with requestId ACK
  const codexProvider = catalog.providers.find((p) => p.id === "openai-codex");
  assert.ok(codexProvider && codexProvider.oauthModels.length > 0);
  const codexFirstModel = codexProvider.oauthModels[0];

  for (const [idx, cfg] of [
    {
      mode: "oauth",
      provider: "openai-codex",
      api: codexFirstModel.api,
      baseUrl: "",
      apiKey: "",
      model: codexFirstModel.id,
    },
    {
      mode: "apikey",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "builtin",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "google-generative-ai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "test-key",
      model: "gemini-2.5-pro",
    },
  ].entries()) {
    events.length = 0;
    const reqId = `req-cfg-${idx}`;
    send({
      type: "configure",
      requestId: reqId,
      ...cfg,
      temperature: 0.3,
      thinkingLevel: "medium",
    });
    const [cfgAck, st] = await Promise.all([
      waitForEvent(
        (e) => e.type === "command_result" && e.requestId === reqId,
        `ack:${cfg.provider}`
      ),
      waitForEvent((e) => e.type === "state", `state:${cfg.provider}`),
    ]);
    assert.equal(cfgAck.ok, true);
    assert.equal(st.config.mode, cfg.mode);
    assert.equal(st.tools.length, 15);
    assert.deepEqual(st.tools, EXPECTED_TOOLS);
  }

  // Invalid configure combinations MUST be rejected at configure time with ok: false
  for (const [idx, badCfg] of [
    {
      mode: "oauth",
      provider: "deepseek",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      model: "deepseek-flash",
    },
    {
      mode: "apikey",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "",
      apiKey: "",
      model: codexFirstModel.id,
    },
    {
      mode: "oauth",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "nonexistent-model-404",
    },
    {
      mode: "bogus-mode",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "sk-1",
      model: "deepseek-chat",
    },
  ].entries()) {
    events.length = 0;
    const reqId = `req-bad-cfg-${idx}`;
    send({
      type: "configure",
      requestId: reqId,
      ...badCfg,
      temperature: 0.3,
      thinkingLevel: "off",
    });
    const badAck = await waitForEvent(
      (e) => e.type === "command_result" && e.requestId === reqId,
      `bad-cfg:${idx}`
    );
    assert.equal(badAck.ok, false);
    assert.ok(badAck.error && badAck.error.length > 0);
  }

  // Verify previous valid state remained intact after rejected configure calls
  events.length = 0;
  send({ type: "get_state" });
  const intactState = await waitForEvent((e) => e.type === "state", "intact state");
  assert.equal(intactState.config.mode, "custom");
  assert.equal(intactState.config.model, "gemini-2.5-pro");

  // Test configure with workspacePath (must NOT overwrite session identity / docKey)
  events.length = 0;
  send({
    type: "configure",
    requestId: "req-cfg-ws-only",
    mode: "custom",
    provider: "custom",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "test-key",
    model: "deepseek-chat",
    temperature: 0.3,
    thinkingLevel: "off",
    workspacePath: tmpWsDir,
    docKey: "should-not-overwrite-session-docKey.od",
  });
  const [cfgWsAck, cfgState] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-cfg-ws-only",
      "configure ws ack"
    ),
    waitForEvent(
      (e) => e.type === "state" && e.config.workspacePath === tmpWsDir,
      "configure workspacePath state"
    ),
  ]);
  assert.equal(cfgWsAck.ok, true);
  assert.equal(cfgState.config.workspacePath, tmpWsDir);
  assert.equal(
    cfgState.config.docKey,
    null,
    "configure must NOT write back session docKey"
  );

  // R4-P0-04: prompt with mismatched expectedConfigRevision must be rejected cleanly
  events.length = 0;
  send({
    type: "prompt",
    requestId: "req-prompt-stale-rev",
    message: "should be rejected",
    systemPrompt: "sys",
    expectedConfigRevision: cfgWsAck.data.configRevision + 99,
  });
  const stalePromptAck = await waitForEvent(
    (e) => e.type === "command_result" && e.requestId === "req-prompt-stale-rev",
    "stale prompt revision ack"
  );
  assert.equal(stalePromptAck.ok, false);
  assert.match(stalePromptAck.error, /CONFIG_REVISION_MISMATCH/);

  // Seed sessions in tmpWsDir: two with meta.json + one legacy .jsonl without meta.json
  appendSessionMessages(tmpWsDir, "sess-alpha", [
    {
      role: "user",
      content: [{ type: "text", text: "请起草年度工作总结报告，包含关键数据与下一阶段规划。" }],
      timestamp: 1700000001000,
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先检查当前样式规范与文档大纲。" },
        {
          type: "toolCall",
          id: "call-1",
          name: "inspect_style_profile",
          arguments: {},
        },
      ],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 1700000002000,
    },
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "inspect_style_profile",
      content: [{ type: "text", text: "{\"activeStyle\":{}}" }],
      isError: false,
      timestamp: 1700000003000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已完成年度工作总结报告初稿。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 1700000004000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-alpha",
    docKey: "doc-alpha.od",
    title: "请起草年度工作总结报告，包含关键数据与下一阶段规划。",
    updatedAt: "2026-11-26T10:00:00.000Z",
    messageCount: 2,
    preview: "已完成年度工作总结报告初稿。",
  });

  appendSessionMessages(tmpWsDir, "sess-beta", [
    {
      role: "user",
      content: "帮我审阅投标文件技术方案。",
      timestamp: 1700000010000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已审阅投标文件并提出 3 点修改建议。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 1700000011000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-beta",
    docKey: "doc-beta.od",
    title: "帮我审阅投标文件技术方案。",
    updatedAt: "2026-11-26T12:00:00.000Z",
    messageCount: 2,
    preview: "已审阅投标文件并提出 3 点修改建议。",
  });

  // Seed a second session for doc-alpha so delete_session with docKey verifies filter preservation
  appendSessionMessages(tmpWsDir, "sess-alpha-2", [
    {
      role: "user",
      content: "继续补充年度报告第三章",
      timestamp: 1700000008000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已补充第三章内容。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: {
        input: 5,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 1700000009000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-alpha-2",
    docKey: "doc-alpha.od",
    title: "继续补充年度报告第三章",
    updatedAt: "2026-11-26T11:00:00.000Z",
    messageCount: 2,
    preview: "已补充第三章内容。",
  });

  // Legacy .jsonl file without companion .meta.json
  appendSessionMessages(tmpWsDir, "sess-legacy", [
    {
      role: "user",
      content: "旧版历史会话测试",
      timestamp: 1700000000000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "旧版回复内容" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: {
        input: 5,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 1700000000500,
    },
  ]);

  // Direct sessionStore sanity checks
  assert.equal(listSessions(tmpWsDir).length, 4);
  assert.equal(listSessions(tmpWsDir, "doc-alpha.od").length, 2);
  const directLegacy = loadSession(tmpWsDir, "sess-legacy");
  assert.ok(directLegacy);
  assert.equal(directLegacy.meta, undefined);
  assert.equal(directLegacy.uiMessages.length, 2);

  // RPC list_sessions (all)
  events.length = 0;
  send({ type: "list_sessions", workspacePath: tmpWsDir });
  const allList = await waitForEvent(
    (e) => e.type === "sessions_list",
    "sessions_list all"
  );
  assert.equal(allList.sessions.length, 4);
  assert.equal(allList.sessions[0].sessionId, "sess-beta");
  assert.equal(allList.sessions[1].sessionId, "sess-alpha-2");
  assert.equal(allList.sessions[2].sessionId, "sess-alpha");
  assert.equal(allList.sessions[3].sessionId, "sess-legacy");

  // RPC list_sessions (filtered by docKey)
  events.length = 0;
  send({
    type: "list_sessions",
    workspacePath: tmpWsDir,
    docKey: "doc-alpha.od",
  });
  const filteredList = await waitForEvent(
    (e) => e.type === "sessions_list",
    "sessions_list filtered"
  );
  assert.equal(filteredList.sessions.length, 2);
  assert.equal(filteredList.sessions[0].sessionId, "sess-alpha-2");
  assert.equal(filteredList.sessions[1].sessionId, "sess-alpha");

  // RPC load_session (with meta & thinking)
  events.length = 0;
  send({ type: "load_session", workspacePath: tmpWsDir, sessionId: "sess-alpha" });
  const [loadedEv, loadedState] = await Promise.all([
    waitForEvent((e) => e.type === "session_loaded", "session_loaded:alpha"),
    waitForEvent(
      (e) => e.type === "state" && e.sessionId === "sess-alpha",
      "state:sess-alpha"
    ),
  ]);
  assert.equal(loadedEv.sessionId, "sess-alpha");
  assert.equal(loadedEv.docKey, "doc-alpha.od");
  assert.equal(loadedEv.messages.length, 2);
  assert.equal(loadedEv.messages[0].role, "user");
  assert.match(loadedEv.messages[0].content, /年度工作总结报告/);
  assert.equal(loadedEv.messages[1].role, "assistant");
  assert.equal(loadedEv.messages[1].content, "已完成年度工作总结报告初稿。");
  assert.equal(loadedEv.messages[1].thinking, "先检查当前样式规范与文档大纲。");
  assert.equal(loadedState.config.docKey, "doc-alpha.od");
  assert.equal(loadedState.messageCount, 5); // 1 system + 4 AgentMessages

  // RPC load_session (legacy without meta.json)
  events.length = 0;
  send({ type: "load_session", workspacePath: tmpWsDir, sessionId: "sess-legacy" });
  const legacyLoaded = await waitForEvent(
    (e) => e.type === "session_loaded" && e.sessionId === "sess-legacy",
    "session_loaded:legacy"
  );
  assert.equal(legacyLoaded.docKey, null);
  assert.equal(legacyLoaded.messages.length, 2);

  // RPC delete_session with requestId ACK + docKey preserves docKey filter in returned sessions_list
  events.length = 0;
  send({
    type: "delete_session",
    requestId: "req-del-alpha",
    workspacePath: tmpWsDir,
    sessionId: "sess-alpha",
    docKey: "doc-alpha.od",
  });
  const [delAlphaAck, afterFilteredDeleteList] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-del-alpha",
      "ack delete sess-alpha"
    ),
    waitForEvent(
      (e) => e.type === "sessions_list",
      "sessions_list after filtered delete"
    ),
  ]);
  assert.equal(delAlphaAck.ok, true);
  assert.equal(delAlphaAck.data.sessionId, "sess-alpha");
  assert.equal(delAlphaAck.data.deleted, true);
  assert.equal(delAlphaAck.data.deletedSessionId, "sess-alpha");
  assert.equal(delAlphaAck.data.nextActiveSessionId, null);
  assert.equal(delAlphaAck.data.sessions.length, 1);
  assert.equal(delAlphaAck.data.sessions[0].sessionId, "sess-alpha-2");
  assert.equal(afterFilteredDeleteList.sessions.length, 1);
  assert.equal(afterFilteredDeleteList.sessions[0].sessionId, "sess-alpha-2");
  assert.equal(deleteSession(tmpWsDir, "sess-alpha"), false);

  // Deleting a non-existent session MUST return command_result ok: false
  events.length = 0;
  send({
    type: "delete_session",
    requestId: "req-del-missing",
    workspacePath: tmpWsDir,
    sessionId: "sess-does-not-exist",
  });
  const delMissingAck = await waitForEvent(
    (e) => e.type === "command_result" && e.requestId === "req-del-missing",
    "ack delete missing session"
  );
  assert.equal(delMissingAck.ok, false);
  assert.match(delMissingAck.error, /未找到/);

  // RPC delete_session without docKey returns all remaining sessions
  events.length = 0;
  send({
    type: "delete_session",
    requestId: "req-del-alpha-2",
    workspacePath: tmpWsDir,
    sessionId: "sess-alpha-2",
  });
  const [delAlpha2Ack, afterDeleteList] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-del-alpha-2",
      "ack delete sess-alpha-2"
    ),
    waitForEvent(
      (e) => e.type === "sessions_list",
      "sessions_list after unfiltered delete"
    ),
  ]);
  assert.equal(delAlpha2Ack.ok, true);
  assert.equal(afterDeleteList.sessions.length, 2);
  assert.ok(!afterDeleteList.sessions.some((s) => s.sessionId === "sess-alpha-2"));

  // P1-11: single-lock clear_api_key RPC preserves stored env config
  const authPath = path.join(tmpPiDir, "auth.json");
  const currentAuth = fs.existsSync(authPath)
    ? JSON.parse(fs.readFileSync(authPath, "utf-8"))
    : {};
  currentAuth["google-vertex"] = {
    type: "api_key",
    key: "sk-vertex-override",
    env: { GOOGLE_CLOUD_PROJECT: "smoke-proj", GOOGLE_CLOUD_LOCATION: "us-central1" },
  };
  fs.writeFileSync(authPath, JSON.stringify(currentAuth, null, 2), "utf-8");

  events.length = 0;
  send({
    type: "clear_api_key",
    requestId: "req-clear-vertex-key",
    providerId: "google-vertex",
  });
  const clearVertexAck = await waitForEvent(
    (e) =>
      e.type === "command_result" && e.requestId === "req-clear-vertex-key",
    "ack clear_api_key"
  );
  assert.equal(clearVertexAck.ok, true);
  assert.equal(clearVertexAck.data.providerId, "google-vertex");
  assert.equal(clearVertexAck.data.removed, true);
  assert.equal(clearVertexAck.data.preservedEnv, true);
  assert.equal(clearVertexAck.data.reason, "key_cleared_env_preserved");
  assert.equal(clearVertexAck.data.committed, true);
  const afterClearAuth = JSON.parse(fs.readFileSync(authPath, "utf-8"));
  assert.equal(afterClearAuth["google-vertex"].key, undefined);
  assert.deepEqual(afterClearAuth["google-vertex"].env, {
    GOOGLE_CLOUD_PROJECT: "smoke-proj",
    GOOGLE_CLOUD_LOCATION: "us-central1",
  });

  // P1-09: malformed test_connection with valid requestId MUST return correlated test_connection_result (NEVER global error)
  events.length = 0;
  send({
    type: "test_connection",
    requestId: "conn-malformed-1",
    mode: "invalid-channel-mode",
    provider: 42,
    api: "openai-completions",
    baseUrl: "",
    apiKey: "",
    model: "m1",
  });
  const malformedConnRes = await waitForEvent(
    (e) =>
      e.type === "test_connection_result" && e.requestId === "conn-malformed-1",
    "malformed test_connection_result"
  );
  assert.equal(malformedConnRes.ok, false);
  assert.match(malformedConnRes.message, /无效 test_connection/);
  assert.equal(
    events.some((e) => e.type === "error"),
    false,
    "Malformed test_connection with requestId must NOT emit global error"
  );

  // P1-09: reset with requestId emits command_result ACK with { sessionId, docKey }
  events.length = 0;
  send({ type: "abort" });
  send({
    type: "reset",
    requestId: "req-smoke-reset",
    sessionId: "smoke-reset",
    docKey: "doc-gamma.od",
  });
  const [resetAck, resetState] = await Promise.all([
    waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-smoke-reset",
      "reset ack"
    ),
    waitForEvent(
      (e) => e.type === "state" && e.sessionId === "smoke-reset",
      "reset state"
    ),
  ]);
  assert.equal(resetAck.ok, true);
  assert.deepEqual(resetAck.data, {
    sessionId: "smoke-reset",
    docKey: "doc-gamma.od",
  });
  assert.equal(resetState.isStreaming, false);
  assert.equal(resetState.config.docKey, "doc-gamma.od");

  child.stdin.end();
  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(exitCode, 0);
  console.log(
    `Pi Agent sidecar RPC smoke test PASSED (${catalog.providers.length} built-in providers, 15 tools, session CRUD, OAuth/API-key store, all protocols).`
  );
} catch (err) {
  child.kill();
  console.error("Smoke test failed:", err);
  process.exit(1);
} finally {
  fs.rmSync(tmpPiDir, { recursive: true, force: true });
  fs.rmSync(tmpWsDir, { recursive: true, force: true });
}

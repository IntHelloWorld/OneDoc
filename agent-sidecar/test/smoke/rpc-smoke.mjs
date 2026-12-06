import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import {
  deleteSession,
  listSessions,
  loadSession,
} from "../../dist/sessionStore.js";
import { createOneDocTools, HostToolBridge } from "../../dist/tools.js";
import {
  buildConfigureMatrix,
  createRpcSmokeHarness,
  EXPECTED_TOOLS,
  seedSmokeSessions,
} from "../helpers/rpcSmokeHarness.mjs";

const harness = createRpcSmokeHarness();
const { tmpPiDir, tmpWsDir, events } = harness;

try {
  // Verify all 13 tool definitions compile cleanly against pi-schema and exclude Excel/CSV & legacy JSON tools
  const builtTools = createOneDocTools(new HostToolBridge());
  assert.equal(builtTools.length, 13);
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

  const ready = await harness.waitForEvent((e) => e.type === "ready", "ready");
  assert.equal(ready.version, "1.6.0");
  assert.equal(ready.tools.length, 13);
  assert.deepEqual(ready.tools, EXPECTED_TOOLS);

  // Initial providers catalog
  const catalog = await harness.waitForEvent(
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

  harness.clearEvents();
  harness.send({
    type: "test_connection",
    requestId: "smoke-oauth-iso",
    mode: "oauth",
    provider: "anthropic",
    api: "anthropic-messages",
    baseUrl: "",
    apiKey: "",
    model: "claude-sonnet-4-5",
  });
  const oauthIsoRes = await harness.waitForEvent(
    (e) =>
      e.type === "test_connection_result" &&
      e.requestId === "smoke-oauth-iso",
    "oauth isolation test"
  );
  assert.equal(oauthIsoRes.ok, false);
  assert.match(oauthIsoRes.message, /OAuth|订阅账号/);

  // Test set_api_key with requestId ACK -> persists to auth.json and flips apiKeyAuthenticated=true
  const [setKeyAck, afterKey] = await harness.sendAndWaitAckWith(
    {
      type: "set_api_key",
      requestId: "req-set-key-ds",
      providerId: "deepseek",
      apiKey: "sk-smoke-123",
    },
    (e) => e.type === "providers_catalog",
    "ack set_api_key",
    "catalog after set_api_key"
  );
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
  const badKeyAck = await harness.sendAndWaitAck(
    {
      type: "set_api_key",
      requestId: "req-set-key-codex-err",
      providerId: "openai-codex",
      apiKey: "sk-invalid",
    },
    "ack invalid set_api_key"
  );
  assert.equal(badKeyAck.ok, false);
  assert.match(badKeyAck.error, /API Key/);

  // Scoped logout with mismatched authType must leave stored API key untouched and report type_mismatch in ACK
  const [mismatchAck, afterWrongScopeLogout] = await harness.sendAndWaitAckWith(
    {
      type: "logout",
      requestId: "req-logout-mismatch",
      providerId: "deepseek",
      authType: "oauth",
    },
    (e) => e.type === "providers_catalog",
    "ack mismatched logout",
    "catalog after mismatched authType logout"
  );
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
  const [matchAck, afterLogout] = await harness.sendAndWaitAckWith(
    {
      type: "logout",
      requestId: "req-logout-match",
      providerId: "deepseek",
      authType: "api_key",
    },
    (e) => e.type === "providers_catalog",
    "ack matching logout",
    "catalog after logout"
  );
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
    harness.clearEvents();
    harness.sendRawLine(rawNonObj);
    const errEv = await harness.waitForEvent(
      (e) => e.type === "error",
      `non-object error: ${rawNonObj}`
    );
    assert.match(errEv.error, /JSON 对象/);
  }

  // M06: unknown command with requestId MUST return command_result ok: false (NEVER ok: true!)
  const unknownCmdAck = await harness.sendAndWaitAck(
    { type: "nonexistent_rpc_command", requestId: "req-unknown-cmd" },
    "unknown command ack"
  );
  assert.equal(unknownCmdAck.ok, false);
  assert.equal(unknownCmdAck.command, "nonexistent_rpc_command");
  assert.match(unknownCmdAck.error, /未知或无效/);

  // M06: malformed known command (invalid field types) with requestId MUST return ok: false
  const badDelShapeAck = await harness.sendAndWaitAck(
    { type: "delete_session", requestId: "req-bad-del-shape", sessionId: 42 },
    "malformed delete_session ack"
  );
  assert.equal(badDelShapeAck.ok, false);
  assert.equal(badDelShapeAck.command, "delete_session");

  // Test configure oauth, apikey, custom, and legacy builtin modes with requestId ACK
  const codexProvider = catalog.providers.find((p) => p.id === "openai-codex");
  assert.ok(codexProvider && codexProvider.oauthModels.length > 0);
  const codexFirstModel = codexProvider.oauthModels[0];
  const { validConfigs, invalidConfigs } = buildConfigureMatrix(codexFirstModel);

  for (const [idx, cfg] of validConfigs.entries()) {
    const [cfgAck, st] = await harness.sendAndWaitAckWith(
      {
        type: "configure",
        requestId: `req-cfg-${idx}`,
        ...cfg,
        temperature: 0.3,
        thinkingLevel: "medium",
      },
      (e) => e.type === "state",
      `ack:${cfg.provider}`,
      `state:${cfg.provider}`
    );
    assert.equal(cfgAck.ok, true);
    assert.equal(st.config.mode, cfg.mode);
    assert.equal(st.tools.length, 13);
    assert.deepEqual(st.tools, EXPECTED_TOOLS);
  }

  // Invalid configure combinations MUST be rejected at configure time with ok: false
  for (const [idx, badCfg] of invalidConfigs.entries()) {
    const badAck = await harness.sendAndWaitAck(
      {
        type: "configure",
        requestId: `req-bad-cfg-${idx}`,
        ...badCfg,
        temperature: 0.3,
        thinkingLevel: "off",
      },
      `bad-cfg:${idx}`
    );
    assert.equal(badAck.ok, false);
    assert.ok(badAck.error && badAck.error.length > 0);
  }

  // Verify previous valid state remained intact after rejected configure calls
  harness.clearEvents();
  harness.send({ type: "get_state" });
  const intactState = await harness.waitForEvent(
    (e) => e.type === "state",
    "intact state"
  );
  assert.equal(intactState.config.mode, "custom");
  assert.equal(intactState.config.model, "gemini-2.5-pro");

  // Test configure with workspacePath (must NOT overwrite session identity / docKey)
  const [cfgWsAck, cfgState] = await harness.sendAndWaitAckWith(
    {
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
    },
    (e) => e.type === "state" && e.config.workspacePath === tmpWsDir,
    "configure ws ack",
    "configure workspacePath state"
  );
  assert.equal(cfgWsAck.ok, true);
  assert.equal(cfgState.config.workspacePath, tmpWsDir);
  assert.equal(
    cfgState.config.docKey,
    null,
    "configure must NOT write back session docKey"
  );

  // R4-P0-04: prompt with mismatched expectedConfigRevision must be rejected cleanly
  const stalePromptAck = await harness.sendAndWaitAck(
    {
      type: "prompt",
      requestId: "req-prompt-stale-rev",
      message: "should be rejected",
      systemPrompt: "sys",
      expectedConfigRevision: cfgWsAck.data.configRevision + 99,
    },
    "stale prompt revision ack"
  );
  assert.equal(stalePromptAck.ok, false);
  assert.match(stalePromptAck.error, /CONFIG_REVISION_MISMATCH/);

  // Seed sessions in tmpWsDir: two with meta.json + one legacy .jsonl without meta.json
  seedSmokeSessions(tmpWsDir);

  // Direct sessionStore sanity checks
  assert.equal(listSessions(tmpWsDir).length, 4);
  assert.equal(listSessions(tmpWsDir, "doc-alpha.od").length, 2);
  const directLegacy = loadSession(tmpWsDir, "sess-legacy");
  assert.ok(directLegacy);
  assert.equal(directLegacy.meta, undefined);
  assert.equal(directLegacy.uiMessages.length, 2);

  // RPC list_sessions (all)
  harness.clearEvents();
  harness.send({ type: "list_sessions", workspacePath: tmpWsDir });
  const allList = await harness.waitForEvent(
    (e) => e.type === "sessions_list",
    "sessions_list all"
  );
  assert.equal(allList.sessions.length, 4);
  assert.equal(allList.sessions[0].sessionId, "sess-beta");
  assert.equal(allList.sessions[1].sessionId, "sess-alpha-2");
  assert.equal(allList.sessions[2].sessionId, "sess-alpha");
  assert.equal(allList.sessions[3].sessionId, "sess-legacy");

  // RPC list_sessions (filtered by docKey)
  harness.clearEvents();
  harness.send({
    type: "list_sessions",
    workspacePath: tmpWsDir,
    docKey: "doc-alpha.od",
  });
  const filteredList = await harness.waitForEvent(
    (e) => e.type === "sessions_list",
    "sessions_list filtered"
  );
  assert.equal(filteredList.sessions.length, 2);
  assert.equal(filteredList.sessions[0].sessionId, "sess-alpha-2");
  assert.equal(filteredList.sessions[1].sessionId, "sess-alpha");

  // RPC load_session (with meta & thinking)
  harness.clearEvents();
  harness.send({
    type: "load_session",
    workspacePath: tmpWsDir,
    sessionId: "sess-alpha",
  });
  const [loadedEv, loadedState] = await Promise.all([
    harness.waitForEvent(
      (e) => e.type === "session_loaded",
      "session_loaded:alpha"
    ),
    harness.waitForEvent(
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
  harness.clearEvents();
  harness.send({
    type: "load_session",
    workspacePath: tmpWsDir,
    sessionId: "sess-legacy",
  });
  const legacyLoaded = await harness.waitForEvent(
    (e) => e.type === "session_loaded" && e.sessionId === "sess-legacy",
    "session_loaded:legacy"
  );
  assert.equal(legacyLoaded.docKey, null);
  assert.equal(legacyLoaded.messages.length, 2);

  // RPC delete_session with requestId ACK + docKey preserves docKey filter in returned sessions_list
  const [delAlphaAck, afterFilteredDeleteList] = await harness.sendAndWaitAckWith(
    {
      type: "delete_session",
      requestId: "req-del-alpha",
      workspacePath: tmpWsDir,
      sessionId: "sess-alpha",
      docKey: "doc-alpha.od",
    },
    (e) => e.type === "sessions_list",
    "ack delete sess-alpha",
    "sessions_list after filtered delete"
  );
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
  const delMissingAck = await harness.sendAndWaitAck(
    {
      type: "delete_session",
      requestId: "req-del-missing",
      workspacePath: tmpWsDir,
      sessionId: "sess-does-not-exist",
    },
    "ack delete missing session"
  );
  assert.equal(delMissingAck.ok, false);
  assert.match(delMissingAck.error, /未找到/);

  // RPC delete_session without docKey returns all remaining sessions
  const [delAlpha2Ack, afterDeleteList] = await harness.sendAndWaitAckWith(
    {
      type: "delete_session",
      requestId: "req-del-alpha-2",
      workspacePath: tmpWsDir,
      sessionId: "sess-alpha-2",
    },
    (e) => e.type === "sessions_list",
    "ack delete sess-alpha-2",
    "sessions_list after unfiltered delete"
  );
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

  const clearVertexAck = await harness.sendAndWaitAck(
    {
      type: "clear_api_key",
      requestId: "req-clear-vertex-key",
      providerId: "google-vertex",
    },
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
  harness.clearEvents();
  harness.send({
    type: "test_connection",
    requestId: "conn-malformed-1",
    mode: "invalid-channel-mode",
    provider: 42,
    api: "openai-completions",
    baseUrl: "",
    apiKey: "",
    model: "m1",
  });
  const malformedConnRes = await harness.waitForEvent(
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
  harness.clearEvents();
  harness.send({ type: "abort" });
  harness.send({
    type: "reset",
    requestId: "req-smoke-reset",
    sessionId: "smoke-reset",
    docKey: "doc-gamma.od",
  });
  const [resetAck, resetState] = await Promise.all([
    harness.waitForEvent(
      (e) => e.type === "command_result" && e.requestId === "req-smoke-reset",
      "reset ack"
    ),
    harness.waitForEvent(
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

  const exitCode = await harness.closeAndWait();
  assert.equal(exitCode, 0);
  console.log(
    `Pi Agent sidecar RPC smoke test PASSED (${catalog.providers.length} built-in providers, 13 tools, session CRUD, OAuth/API-key store, all protocols).`
  );
} catch (err) {
  harness.kill();
  console.error("Smoke test failed:", err);
  process.exit(1);
} finally {
  harness.cleanup();
}

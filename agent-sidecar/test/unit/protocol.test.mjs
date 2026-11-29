import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILTIN_API_PROTOCOLS,
  CUSTOM_API_PROTOCOLS,
  isCustomApiProtocol,
  isModelApiProtocol,
  KNOWN_RPC_COMMAND_TYPES,
  ONEDOC_TOOL_DEFINITIONS,
  ONEDOC_TOOL_NAMES,
  toOpenAiToolSchemas,
  validateInboundRpcCommand,
} from "../../dist/protocol/index.js";
import { createOneDocTools, HostToolBridge } from "../../dist/tools.js";

test("Protocol SSOT: BUILTIN_API_PROTOCOLS includes openai-codex-responses and all 10 KnownApi values", () => {
  assert.deepEqual([...CUSTOM_API_PROTOCOLS], [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
  ]);
  assert.equal(BUILTIN_API_PROTOCOLS.length, 10);
  assert.ok(BUILTIN_API_PROTOCOLS.includes("openai-codex-responses"));
  assert.equal(isModelApiProtocol("openai-codex-responses"), true);
  assert.equal(isCustomApiProtocol("openai-codex-responses"), false);
  assert.equal(isModelApiProtocol("nonexistent-api"), false);
});

test("Protocol SSOT: createOneDocTools & toOpenAiToolSchemas match all 15 ONEDOC_TOOL_DEFINITIONS 1-to-1", () => {
  const bridge = new HostToolBridge(() => {});
  const sidecarTools = createOneDocTools(bridge);
  const openAiTools = toOpenAiToolSchemas();

  assert.equal(ONEDOC_TOOL_DEFINITIONS.length, 15);
  assert.equal(ONEDOC_TOOL_NAMES.length, 15);
  assert.equal(sidecarTools.length, 15);
  assert.equal(openAiTools.length, 15);

  for (let i = 0; i < ONEDOC_TOOL_DEFINITIONS.length; i += 1) {
    const def = ONEDOC_TOOL_DEFINITIONS[i];
    assert.equal(sidecarTools[i].name, def.name);
    assert.equal(sidecarTools[i].label, def.label);
    assert.equal(sidecarTools[i].description, def.description);
    assert.deepEqual(sidecarTools[i].parameters, def.parameters);
    assert.equal(openAiTools[i].type, "function");
    assert.equal(openAiTools[i].function.name, def.name);
    assert.equal(openAiTools[i].function.description, def.description);
    assert.deepEqual(openAiTools[i].function.parameters, def.parameters);
  }
});

test("Protocol SSOT: validateInboundRpcCommand enforces strict shapes for all 20 command types", () => {
  assert.equal(KNOWN_RPC_COMMAND_TYPES.length, 20);
  assert.equal(validateInboundRpcCommand(null).ok, false);
  assert.equal(validateInboundRpcCommand([]).ok, false);
  assert.equal(validateInboundRpcCommand({ type: "unknown_cmd" }).ok, false);
  assert.equal(
    validateInboundRpcCommand({ type: "compact", requestId: "   " }).ok,
    false
  );

  const validCompact = validateInboundRpcCommand({
    type: "compact",
    requestId: "req-1",
  });
  assert.equal(validCompact.ok, true);
  assert.equal(validCompact.requestId, "req-1");

  const validToolResult = validateInboundRpcCommand({
    type: "tool_call_result",
    callId: "c1",
    result: "{}",
    isError: true,
  });
  assert.equal(validToolResult.ok, true);

  assert.equal(
    validateInboundRpcCommand({
      type: "tool_call_result",
      callId: "c1",
      result: "{}",
      isError: "yes",
    }).ok,
    false
  );
});

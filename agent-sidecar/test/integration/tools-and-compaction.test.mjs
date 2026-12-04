import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSidecarRuntime } from "../../dist/server.js";
import {
  appendSessionMessages,
  loadSession,
  replaceSessionMessages,
  saveSessionMeta,
} from "../../dist/sessionStore.js";
import { createOneDocTools, HostToolBridge } from "../../dist/tools.js";

function makeFakeSummaryStreamFn(summaryText) {
  return () => ({
    async result() {
      return {
        stopReason: "stop",
        content: [{ type: "text", text: summaryText }],
      };
    },
    async *[Symbol.asyncIterator]() {
      yield {
        type: "text_delta",
        delta: summaryText,
      };
    },
  });
}

test("B2 HostToolBridge + createOneDocTools: propagates real boolean isError without '\"error\"' string guessing", async () => {
  const emitted = [];
  const bridge = new HostToolBridge((ev) => emitted.push(ev));
  const tools = createOneDocTools(bridge);
  const searchTool = tools.find((t) => t.name === "od_search");
  assert.ok(searchTool, "od_search tool must be registered");

  // 1. Successful tool result whose document text contains literal `"error"` -> isError MUST be false
  const okPromise = searchTool.execute("call-ok-literal-error", { query: "error" });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].type, "tool_call_request");
  assert.equal(emitted[0].callId, "call-ok-literal-error");

  const okPayload = JSON.stringify({
    query: "error",
    totalHits: 1,
    hits: [{ line: 3, snippet: '日志说明：出现 "error" 时请重试' }],
  });
  bridge.resolveHostResult("call-ok-literal-error", okPayload, false);

  const okRes = await okPromise;
  assert.equal(okRes.isError, false);
  assert.equal(okRes.content[0].text, okPayload);

  // 2. Host failure with isError: true -> isError MUST be true and exact host JSON preserved (no double wrapping)
  const errPromise = searchTool.execute("call-host-err", { query: "" });
  const errPayload = JSON.stringify({ error: "搜索关键词 query 不能为空" });
  bridge.resolveHostResult("call-host-err", errPayload, true);

  const errRes = await errPromise;
  assert.equal(errRes.isError, true);
  assert.equal(errRes.content[0].text, errPayload);

  // 3. Host failure whose JSON does NOT contain `"error"` substring -> isError MUST still be true
  const customErrPromise = searchTool.execute("call-custom-err", { query: "x" });
  const customErrPayload = JSON.stringify({ ok: false, reason: "permission_denied" });
  bridge.resolveHostResult("call-custom-err", customErrPayload, true);

  const customErrRes = await customErrPromise;
  assert.equal(customErrRes.isError, true);
  assert.equal(customErrRes.content[0].text, customErrPayload);

  // 4. Aborted AbortSignal -> rejects cleanly and sets isError: true
  const abortController = new AbortController();
  const abortedPromise = searchTool.execute(
    "call-aborted",
    { query: "abc" },
    abortController.signal
  );
  abortController.abort();
  const abortedRes = await abortedPromise;
  assert.equal(abortedRes.isError, true);
  assert.match(abortedRes.content[0].text, /中断|取消/);
});

test("B7 compact RPC: atomically persists compacted transcript to .jsonl and updates .meta.json so reload never resurrects old messages", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-b7-compact-"));
  try {
    const sessionId = "session-b7-persist";
    const docKey = "proposal.od";
    const baseTs = Date.UTC(2026, 4, 1, 10, 0, 0);

    // Seed 10 non-system messages (5 user/assistant pairs) on disk
    const initialMessages = [];
    for (let i = 1; i <= 5; i++) {
      initialMessages.push({
        role: "user",
        content: [{ type: "text", text: `第 ${i} 轮用户需求：早期标记 OLD_TURN_${i}` }],
        timestamp: baseTs + i * 2000,
      });
      initialMessages.push({
        role: "assistant",
        content: [{ type: "text", text: `第 ${i} 轮助手回复：已完成 OLD_REPLY_${i}` }],
        timestamp: baseTs + i * 2000 + 1000,
      });
    }

    appendSessionMessages(wsDir, sessionId, initialMessages);
    saveSessionMeta(wsDir, {
      sessionId,
      docKey,
      title: "核心投标方案会话",
      updatedAt: new Date(baseTs + 12000).toISOString(),
      messageCount: 10,
      preview: "第 5 轮助手回复",
    });

    const events = [];
    const runtime = createSidecarRuntime({
      emit: (ev) => events.push(ev),
      streamFnFactory: () =>
        makeFakeSummaryStreamFn("压缩摘要：前两轮已完成大纲与背景设定。"),
    });

    // Load the persisted session
    await runtime.dispatchRaw({
      type: "load_session",
      requestId: "req-load-1",
      sessionId,
      workspacePath: wsDir,
    });
    const loadAck = events.find(
      (e) => e.type === "command_result" && e.requestId === "req-load-1"
    );
    assert.equal(loadAck?.ok, true);

    // Compact the session (keepRecent = 6 -> removes 4 old messages, inserts 1 summary)
    await runtime.dispatchRaw({
      type: "compact",
      requestId: "req-compact-1",
    });
    const compactAck = events.find(
      (e) => e.type === "command_result" && e.requestId === "req-compact-1"
    );
    assert.equal(compactAck?.ok, true);
    assert.equal(compactAck?.data?.removedCount, 4);

    // Verify no leftover temp files exist in .onedoc/sessions
    const sessionsDir = path.join(wsDir, ".onedoc", "sessions");
    const files = fs.readdirSync(sessionsDir);
    assert.equal(
      files.some((f) => f.includes(".tmp.")),
      false,
      "atomic write must leave zero .tmp.* files"
    );

    // Reload from disk directly via loadSession AND via a fresh runtime
    const reloaded = loadSession(wsDir, sessionId);
    assert.ok(reloaded, "session must still exist after compaction");
    // 1 summary + 6 kept recent messages = 7 persisted non-system messages
    assert.equal(reloaded.agentMessages.length, 7);
    const jsonlRaw = fs.readFileSync(
      path.join(sessionsDir, `${sessionId}.jsonl`),
      "utf-8"
    );
    assert.ok(
      jsonlRaw.includes("[历史会话压缩摘要]"),
      "compacted summary must be persisted to .jsonl"
    );
    assert.ok(
      jsonlRaw.includes("压缩摘要：前两轮已完成大纲与背景设定。"),
      "summary text must be persisted to .jsonl"
    );
    assert.equal(
      jsonlRaw.includes("OLD_TURN_1"),
      false,
      "compacted early turn 1 must NOT resurrect on disk"
    );
    assert.equal(
      jsonlRaw.includes("OLD_REPLY_2"),
      false,
      "compacted early turn 2 must NOT resurrect on disk"
    );
    assert.ok(
      jsonlRaw.includes("OLD_TURN_5"),
      "recent kept messages must remain persisted"
    );
    assert.equal(
      reloaded.meta?.title,
      "核心投标方案会话",
      "meta.json must preserve original session title across compaction"
    );
    assert.equal(
      reloaded.meta?.messageCount,
      reloaded.uiMessages.length,
      "meta.json messageCount must match compacted uiMessages length"
    );

    // Fresh runtime loading the compacted session must see ONLY the compacted messages
    const freshEvents = [];
    const freshRuntime = createSidecarRuntime({
      emit: (ev) => freshEvents.push(ev),
    });
    await freshRuntime.dispatchRaw({
      type: "load_session",
      requestId: "req-load-2",
      sessionId,
      workspacePath: wsDir,
    });
    const sessionLoadedEv = freshEvents.find((e) => e.type === "session_loaded");
    assert.ok(sessionLoadedEv, "fresh runtime must emit session_loaded");
    const restoredText = sessionLoadedEv.messages.map((m) => m.content).join("\n");
    assert.equal(restoredText.includes("OLD_TURN_1"), false);
    assert.ok(restoredText.includes("[历史会话压缩摘要]"));
    assert.ok(restoredText.includes("OLD_TURN_5"));
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test("B7 replaceSessionMessages filters out system messages and overwrites atomically", () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-b7-replace-"));
  try {
    const sid = "sess-atomic-1";
    replaceSessionMessages(wsDir, sid, [
      { role: "system", content: "system prompt", timestamp: 1 },
      { role: "user", content: [{ type: "text", text: "hello" }], timestamp: 2 },
    ]);
    const loaded = loadSession(wsDir, sid);
    assert.ok(loaded);
    assert.equal(loaded.agentMessages.length, 1);
    assert.equal(loaded.agentMessages[0].role, "user");
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
